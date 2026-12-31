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
const {webkit, chromium, devices} = require('playwright');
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

for (const engine of [webkit, chromium]) {
  test(`${engine.name()} inspects and exports the rotated MP4 from both mobile pickers on isolated MT`,
    {timeout: 150000}, async t => checkIsolated(t, engine));
}

async function serveIsolated(t) {
  const html = readFileSync(path.join(root, 'dist/index.mt.html'));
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
  return `http://127.0.0.1:${server.address().port}/`;
}

test('mobile MT offers a fresh encode alongside the previous download after a late interruption', async t => {
  const url = await serveIsolated(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: {width: 320, height: 568}, hasTouch: true, locale: 'ja-JP', reducedMotion: 'reduce'
  });
  await page.clock.install();
  await page.goto(url);
  const action = page.locator('#mobileCompressButton');
  const retry = page.locator('#mobileRetryButton');
  await page.locator('#fileInput').setInputFiles(source);
  await page.waitForFunction(() => /kbps/.test(document.getElementById('fileBitrate').textContent));
  await action.tap();
  await page.locator('#resultCard').waitFor();
  assert(await retry.isHidden());

  // Intercept just the next encode. Both successful outputs use the real core.
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function({id}) {
      Worker.prototype.postMessage = post;
      window.interrupt = () => this.dispatchEvent(new MessageEvent('message', {
        data: {id, ok: false, recoverable: true, error: 'simulated late interruption'}
      }));
    };
  });
  await page.locator('#compressButton').tap();
  await page.waitForFunction(() => typeof window.interrupt === 'function');
  await page.clock.fastForward(11000);
  await page.evaluate(() => window.interrupt());
  await retry.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'retryAfterError');
  for (const [retryLabel, saveLabel] of [['もう一度圧縮', '前回を保存'], ['Retry compression', 'Save previous']]) {
    assert.equal(await retry.textContent(), retryLabel);
    assert.equal(await action.textContent(), saveLabel);
    const buttons = await page.locator('#mobileBar button:visible').evaluateAll(items =>
      items.map(item => item.getBoundingClientRect().toJSON()));
    assert.equal(buttons.length, 5);
    assert(buttons.every(b => b.top === buttons[0].top && b.width >= 44 && b.height >= 44 && b.right <= 320));
    await page.locator('#languageButton').tap();
  }
  const [previous] = await Promise.all([page.waitForEvent('download'), action.tap()]);
  assert(readFileSync(await previous.path()).includes(Buffer.from('mp4a')));
  await page.locator('#mobileSettingsButton').tap();
  await page.locator('#removeAudio').check();
  await retry.tap();
  await page.locator('#progressCard').waitFor({state: 'hidden'});
  assert(await retry.isHidden());
  const [current] = await Promise.all([page.waitForEvent('download'), action.tap()]);
  const bytes = readFileSync(await current.path());
  assert.equal(readMp4(bytes).video.sampleCount, 48);
  assert(!bytes.includes(Buffer.from('mp4a')), 'the manual retry uses the updated audio setting');
});

async function checkIsolated(t, engine) {
  const url = await serveIsolated(t);
  const browser = await engine.launch();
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
    page.on('crash', () => { mark('page crashed'); failures.push('page crashed'); });
    page.on('pageerror', error => failures.push(error.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && request.url() !== url) failures.push(request.url());
    });
    await page.goto(url);
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    assert.equal(await page.locator('[data-bk-info]').getAttribute('data-variant'), 'multi-thread');
    const compatibility = engine === webkit && ['win32', 'linux'].includes(process.platform);
    assert.equal(await page.locator('#runtimeAdvice').isVisible(), compatibility);
    assert.equal(await page.locator('#portableLink').isVisible(), false);
    if (compatibility) {
      const notice = page.locator('#runtimeNotice');
      assert.match(await notice.innerText(), /標準モード/);
      await page.locator('#languageButton').tap();
      assert.match(await notice.innerText(), /single-threaded/i);
      await page.locator('#languageButton').tap();
    }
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
    const previewUrl = await page.locator('#resultPreview').getAttribute('src');
    const [download] = await Promise.all([page.waitForEvent('download'), action.tap()]);
    mark('downloaded');
    assert.notEqual(download.url(), previewUrl, 'preview cleanup cannot revoke the download URL');
    const output = readFileSync(await download.path());
    const video = readMp4(output).video;
    assert.equal(video.durations.length, 48);
    assert.ok(video.durations.every(duration => duration > 0));
    assert.equal(video.duration / video.timescale, 2);
    assert.ok(output.includes(Buffer.from('mp4a')), 'AAC audio track');
    const [repeat] = await Promise.all([page.waitForEvent('download'), action.tap()]);
    assert.notEqual(repeat.url(), download.url(), 'a new request gets its own URL');
    assert.equal(repeat.suggestedFilename(), download.suggestedFilename());
    assert.deepEqual(readFileSync(await repeat.path()), output, 'Save again uses the same result');
    mark('saved again');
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
    if (input === 'fileFallbackInput') await page.locator('#languageButton').tap();
    await page.setViewportSize({width: 320, height: 640});
    const wrap = await page.locator('.file-info-grid').first().evaluate(grid => {
      const cells = Array.from(grid.children);
      const columns = () => new Set(cells.map(el => el.getBoundingClientRect().left)).size;
      const normal = columns();
      const sizes = [grid, ...grid.querySelectorAll('*')].map(el => [el, parseFloat(getComputedStyle(el).fontSize)]);
      for (const [el, px] of sizes) el.style.fontSize = (px * 2) + 'px';
      return {
        normal, enlarged: columns(),
        fits: cells.every(el => el.scrollWidth <= el.clientWidth + 1)
      };
    });
    assert.equal(wrap.normal, 3, 'keep the compact three-column layout at the default text size');
    assert.ok(wrap.enlarged < 3 && wrap.fits, 'file labels and values reflow at double text size');
    assert.deepEqual(failures, []);
    mark('replacement ready');
    await page.close();
  }
}

test('offline WebKit reads each replacement and releases its last inspector', {timeout: 90000}, async t => {
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({...devices['iPhone 15'], locale: 'ja-JP', reducedMotion: 'reduce'});
  const problems = [], active = new Set();
  page.on('pageerror', error => problems.push(error.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) problems.push(req.url()); });
  page.on('worker', worker => {
    active.add(worker);
    worker.on('close', () => active.delete(worker));
  });
  await page.goto(require('node:url').pathToFileURL(path.join(root, 'dist/index.html')).href);
  const files = [
    [source, '96×160', '0:02'],
    [path.join(root, 'scripts/timing-fixtures/timing-cfr.mp4'), '64×48', '0:03']
  ];
  for (let index = 0; index < 8; index++) {
    const [file, size, duration] = files[index % files.length];
    await page.locator('#fileInput').setInputFiles(file);
    await page.waitForFunction(([name, size, duration]) => {
      const text = id => document.getElementById(id).textContent;
      return text('fileName') === name && text('fileDuration') === duration &&
        text('fileResolution').replace(/\s/g, '') === size && text('fileFps') === '24.0 fps' &&
        /\d+ kbps/.test(text('fileBitrate')) && !document.getElementById('compressButton').disabled;
    }, [path.basename(file), size, duration]);
  }
  await Promise.all([...active].map(worker => worker.waitForEvent('close', {timeout: 5000})));
  assert.equal(active.size, 0);
  assert.deepEqual(problems, []);
});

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
