'use strict';

// Exercise the real thread pool, file picker and download on the built page.
// The Windows WebKit port may lack native H.264 playback. Inspect the saved
// MP4 directly so success never depends on a working <video> decoder.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createServer} = require('node:http');
const {once} = require('node:events');
const path = require('node:path');
const {webkit, devices} = require('playwright');
const {readMp4} = require('../scripts/test-support/timing-readers.js');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'scripts/timing-fixtures/timing-audio-rotated.mp4');

test('MT includes the verified ST inspection core and keeps its own threaded encoder', () => {
  const readBuild = suffix => {
    const html = readFileSync(path.join(root, `dist/index${suffix}.html`), 'utf8');
    const deps = JSON.parse(html.match(/const EMBEDDED_ASSET_BUNDLE=(.+);/)[1]).dependencies;
    const manifest = JSON.parse(html.match(/const BUILD_MANIFEST=(.+);/)[1]).dependencies;
    return {deps, manifest};
  };
  const st = readBuild(''), mt = readBuild('.mt');
  const id = 'ffmpeg-wasm-builder', probe = 'ffmpeg-wasm-inspector';
  assert.equal(st.deps[probe], undefined);
  assert.ok(mt.deps[probe], 'missing embedded packet inspector');
  const standalone = st.manifest.find(dep => dep.id === id);
  const inspector = mt.manifest.find(dep => dep.id === probe);
  const encoder = mt.manifest.find(dep => dep.id === id);
  assert.deepEqual(inspector, {...standalone, id: probe});
  assert.equal(encoder.sourceSha256, inspector.sourceSha256);
  assert.notEqual(encoder.archiveSha256, inspector.archiveSha256);
  for (const key of ['core-js', 'core-wasm']) {
    const item = mt.deps[probe].assets[key];
    assert.equal(item.base64 === st.deps[id].assets[key].base64, true, key);
    assert.equal(item.base64 === mt.deps[id].assets[key].base64, false, key);
  }
});

test('WebKit inspects and exports the rotated MP4 from both mobile pickers on isolated MT', {timeout: 150000}, async t => {
  await checkIsolated(t, readFileSync(path.join(root, 'dist/index.mt.html')));
});

async function checkIsolated(t, html, edition = 'multi-thread') {
  const server = createServer((req, res) => {
    if (req.url !== '/') return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    });
    res.end(html);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await webkit.launch();
  t.after(() => browser.close());

  for (const [button, input] of [['#dropZone', 'fileInput'], ['#fileFallbackButton', 'fileFallbackInput']]) {
    const page = await browser.newPage({
      ...devices['iPhone 15'], viewport: {width: 390, height: 844},
      locale: 'ja-JP', reducedMotion: 'reduce', deviceScaleFactor: 1
    });
    const failures = [];
    const start = Date.now();
    const mark = s => t.diagnostic(`${input} +${Date.now() - start}ms  ${s}`);
    let index = 0;
    page.on('worker', worker => {
      const id = ++index;
      mark(`started worker ${id}`);
      worker.on('close', () => mark(`closed worker ${id}`));
    });
    page.on('console', m => { if (m.text().startsWith('STAGE')) mark(m.text()); });
    page.on('crash', () => { mark('page crashed'); failures.push('page crashed'); });
    page.on('pageerror', error => failures.push(error.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && request.url() !== url) failures.push(request.url());
    });
    await page.goto(url);
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    assert.equal(await page.locator('[data-bk-info]').getAttribute('data-variant'), edition);
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator(button).tap()]);
    assert.equal(await picker.element().getAttribute('id'), input);
    mark('picked file');
    await picker.setFiles(source);
    // Wait for packet inspection, not just the earlier metadata or enabled button.
    await page.waitForFunction(() => {
      const get = id => document.getElementById(id);
      return get('fileDuration').textContent === '0:02' &&
        get('fileResolution').textContent.replace(/\s/g, '') === '96×160' &&
        get('fileFps').textContent === '24.0 fps' &&
        /\d+ kbps/.test(get('fileBitrate').textContent) && !get('compressButton').disabled;
    });
    mark('metadata ready');
    const action = page.locator('#mobileCompressButton');
    await action.tap();
    mark('compression requested');
    await page.waitForFunction(() => document.body.classList.contains('has-output') ||
      document.getElementById('progressCard').classList.contains('has-error'), null, {timeout: 45000});
    assert(!await page.locator('#progressCard').evaluate(el => el.classList.contains('has-error')),
      await page.locator('#logBox').textContent());
    mark('output ready');
    const [download] = await Promise.all([page.waitForEvent('download'), action.tap()]);
    mark('downloaded');
    const output = readFileSync(await download.path());
    const video = readMp4(output).video;
    assert.equal(video.durations.length, 48);
    assert.ok(video.durations.every(duration => duration > 0));
    assert.equal(video.duration / video.timescale, 2);
    assert.ok(output.includes(Buffer.from('mp4a')), 'AAC audio track');
    // Start another inspection in the same tab after the previous Worker exits.
    await page.locator('#sourceToggle').tap();
    const [replacement] = await Promise.all([
      page.waitForEvent('filechooser'), page.locator('#changeFileButton').tap()
    ]);
    await replacement.setFiles(path.join(root, 'scripts/timing-fixtures/timing-cfr.mp4'));
    await page.waitForFunction(() => {
      const get = id => document.getElementById(id);
      return get('fileName').textContent === 'timing-cfr.mp4' &&
        get('fileDuration').textContent === '0:03' &&
        get('fileResolution').textContent.replace(/\s/g, '') === '64×48' &&
        get('fileFps').textContent === '24.0 fps' &&
        /\d+ kbps/.test(get('fileBitrate').textContent) && !get('compressButton').disabled;
    });
    assert.equal(await page.locator('#resultToggle').isDisabled(), true);
    assert.deepEqual(failures, []);
    mark('replacement ready');
    await page.close();
  }
}

test('offline WebKit can inspect and export an MP4 larger than the small-file snapshot', {timeout: 90000}, async t => {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bk-mp4-'));
  const video = path.join(dir, 'larger.mp4');
  t.after(() => {
    if (fs.existsSync(video)) fs.unlinkSync(video);
    fs.rmdirSync(dir);
  });
  // A valid ISO BMFF free box exercises the large-file path without a large fixture.
  const padding = 33 * 1024 * 1024;
  const free = Buffer.alloc(8);
  free.writeUInt32BE(padding);
  free.write('free', 4, 'ascii');
  fs.copyFileSync(source, video);
  fs.appendFileSync(video, free);
  fs.truncateSync(video, fs.statSync(source).size + padding);
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({
      ...devices['iPhone 15'], viewport: {width: 390, height: 844},
      locale: 'en-US', reducedMotion: 'reduce', deviceScaleFactor: 1
    });
    const problems = [];
    page.on('pageerror', e => problems.push(e.message));
    page.on('request', req => { if (/^https?:/.test(req.url())) problems.push(req.url()); });
    await page.goto(require('node:url').pathToFileURL(path.join(root, 'dist/index.html')).href);
    assert.equal(await page.locator('[data-bk-info]').getAttribute('data-variant'), 'single-thread');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#fileFallbackButton').tap()]);
    await chooser.setFiles(video);
    await page.waitForFunction(() => {
      const text = id => document.getElementById(id).textContent;
      return text('fileResolution').replace(/\s/g, '') === '96×160' && text('fileDuration') === '0:02' &&
        text('fileFps') === '24.0 fps' && /\d+ kbps/.test(text('fileBitrate'));
    });
    assert.equal(await page.locator('#toastRegion .toast').count(), 0, 'no stale preview error after successful inspection');
    const button = page.locator('#mobileCompressButton');
    await button.tap();
    await page.waitForFunction(() => document.body.classList.contains('has-output'));
    const [saved] = await Promise.all([page.waitForEvent('download'), button.tap()]);
    const output = readFileSync(await saved.path());
    assert.equal(readMp4(output).video.durations.length, 48);
    assert.ok(output.includes(Buffer.from('mp4a')));
    assert.deepEqual(problems, []);
  } finally { await browser.close(); }
});

// Diagnostic comparisons for Windows WebKit. The original artifact always runs first.
test('Isolated loopback, single-threaded control', {timeout: 150000}, async t => {
  await checkIsolated(t, readFileSync(path.join(root, 'dist/index.html')), 'single-thread');
});
function variantBody(body,variant){
 if(!variant||variant==='none')return body
 let data=body.toString()
 const sub=(a,b)=>{
   if(data.split(a).length!==2)throw new Error(a)
   data=data.replace(a,()=>b)
 }
 const pre=(a,b)=>sub(a,b+'\n'+a)
 const mark=(find,flag)=>pre(find,"self.postMessage({event:'mark',stage:'"+flag+"'});")
 if(variant.includes('trace')){
  mark("const factory=typeof createFFmpegCore",'factory')
  mark("const ffmpeg=await factory",'compiled')
  mark("const instance=new WebAssembly.Instance(module,imports);",'instantiating')
  mark("phase='input';",'mounted')
  mark("let exitCode=0;",'main')
  mark("phase='output';",'encoded')
  pre("if(msg.event==='log')","if(msg.event==='mark')console.log('STAGE '+msg.stage);if(msg.id)console.log('STAGE '+msg.ok);")
  pre("if(worker)worker.terminate();","console.log('STAGE dispose');")
 }
 if(variant.includes('retain')){
   // Diagnostic only, the whole page is closed at the end of each trial.
   sub('if(worker)worker.terminate();','if(worker && !outputName.endsWith(".mp4"))worker.terminate();')
 }
 if(variant.includes('cache')){
   pre('const coreWasmPromises=new Map();','let compiledEncoder;')
   pre('const wasm=master.slice(),source=',`const compiled = threading==='multi-thread' ? await (compiledEncoder ??= WebAssembly.compile(master)) : null;
        if(disposed || !isCurrentOperation(operation)) throw new Error('Operation cancelled.');`)
   sub('id,payload:{wasmBuffer:wasm.buffer,','id,payload:{compiled,wasmBuffer:wasm.buffer,')
   sub('threaded ? await WebAssembly.compile(wasmView)','threaded ? payload.compiled')
 }
 if(variant.includes('relax')){
   pre("phase='input';", "if (threaded) await new Promise(resolve => setTimeout(resolve, 500));")
 }
 return Buffer.from(data)
}

for (const option of ['trace', 'trace-retain', 'trace-cache', 'trace-relax']) {
  test('Trace the Windows worker lifetime: ' + option, {timeout: 150000}, async t => {
    await checkIsolated(t, variantBody(readFileSync(path.join(root, 'dist/index.mt.html')), option));
  });
}
