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

test('WebKit inspects and exports the rotated MP4 from both mobile pickers on isolated MT', {timeout: 150000}, async t => {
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
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await webkit.launch();
  t.after(() => browser.close());

  for (const [button, input] of [['#dropZone', 'fileInput'], ['#fileFallbackButton', 'fileFallbackInput']]) {
    const page = await browser.newPage({
      ...devices['iPhone 15'], viewport: {width: 390, height: 844},
      locale: 'ja-JP', reducedMotion: 'reduce', deviceScaleFactor: 1
    });
    const failures = [];
    page.on('crash', () => failures.push('page crashed'));
    page.on('pageerror', error => failures.push(error.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && request.url() !== url) failures.push(request.url());
    });
    await page.goto(url);
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    assert.equal(await page.locator('[data-bk-info]').getAttribute('data-variant'), 'multi-thread');
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator(button).tap()]);
    assert.equal(await picker.element().getAttribute('id'), input);
    await picker.setFiles(source);
    // Wait for packet inspection, not just the earlier metadata or enabled button.
    await page.waitForFunction(() => {
      const get = id => document.getElementById(id);
      return get('fileDuration').textContent === '0:02' &&
        get('fileResolution').textContent.replace(/\s/g, '') === '96×160' &&
        get('fileFps').textContent === '24.0 fps' &&
        /\d+ kbps/.test(get('fileBitrate').textContent) && !get('compressButton').disabled;
    });
    const [download] = await Promise.all([
      page.waitForEvent('download', {timeout: 45000}),
      (async () => {
        await page.locator('#mobileCompressButton').tap();
        await page.waitForFunction(() => document.body.classList.contains('has-output'));
        await page.locator('#mobileCompressButton').tap();
      })()
    ]);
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
    await page.close();
  }
});
