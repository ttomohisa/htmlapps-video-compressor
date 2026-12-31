'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { File } = require('node:buffer');
const sourcePath = process.argv[2] || path.join(__dirname, '../src/index.template.html');
const html = fs.readFileSync(sourcePath, 'utf8');

// Execute the real inline application; only DOM/media events, Worker transport,
// timers and asset preparation are doubles. The table reader uses local sample
// files. No video is decoded and no FFmpeg WASM is executed.
function deferred() {
  let resolve, reject;
  const promise = new Promise((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}
async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
function environment(options = {}) {
  class Element {
    constructor(id = '') {
      Object.assign(this, { id, value: '', textContent: '', disabled: false, hidden: false,
        checked: false, dataset: {}, style: {}, children: [], events: new Map(), attributes: new Map() });
      const classes = new Set();
      this.classList = {
        add: (...x) => x.forEach(v => classes.add(v)),
        remove: (...x) => x.forEach(v => classes.delete(v)),
        contains: x => classes.has(x),
        toggle: (x, on) => { const yes = on === undefined ? !classes.has(x) : on; yes ? classes.add(x) : classes.delete(x); return yes; }
      };
    }
    addEventListener(type, fn, options = {}) {
      if (!this.events.has(type)) this.events.set(type, []);
      this.events.get(type).push({ fn, once: options.once });
    }
    removeEventListener(type, fn) { this.events.set(type, (this.events.get(type) || []).filter(x => x.fn !== fn)); }
    dispatch(type, extra = {}) {
      for (const event of [...(this.events.get(type) || [])]) {
        if (event.once) this.removeEventListener(type, event.fn);
        event.fn({ target: this, preventDefault() {}, ...extra });
      }
    }
    setAttribute(k, v) { this.attributes.set(k, v); }
    getAttribute(k) { return this.attributes.get(k); }
    removeAttribute(k) { this.attributes.delete(k); if (k === 'src') this.src = ''; }
    append(...x) { this.children.push(...x); }
    replaceChildren(...x) { this.children = x; }
    remove() { this.removed = true; } load() {}
    pause() { this.pauses = (this.pauses || 0) + 1; }
    play() { return Promise.resolve(); }
    scrollIntoView() {} getBoundingClientRect() { return { height: 40, top: 0 }; }
    showModal() { this.open = true; } close() { this.open = false; this.dispatch('close'); }
    focus() { this.focused = true; } select() { this.selected = true; }
    click() { this.dispatch('click'); }
  }
  const elements = new Map();
  const el = id => { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); };
  for (const [id, value] of Object.entries({ resolutionSelect: '1920', codecSelect: 'h264',
    bitrateInput: '3200', bitrateRange: '3200', fpsSelect: 'original', speedSelect: 'fast', audioBitrateSelect: '96' })) el(id).value = value;
  const workers = [], timers = new Map(), urls = new Map();
  let timerId = 0, urlId = 0;
  class WorkerDouble {
    constructor(url) { this.url = url; this.terminated = false; workers.push(this); }
    postMessage(message) { this.message = message; }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage({ data: { id: this.message.id, ok: true, data } }); }
    fail(error) { this.onmessage({ data: { id: this.message.id, ok: false, error } }); }
  }
  const document = {
    getElementById: el, createElement: tag => new Element(tag),
    documentElement: new Element('html'), body: new Element('body'), querySelector: () => new Element('header'),
    querySelectorAll: selector => selector === 'input,select,button.recommend-btn'
      ? [...elements.values()].filter(e => /Input$|Select$|Range$|removeAudio|recommendButton/.test(e.id)) : []
  };
  const sandbox = {
    document, navigator: { language: 'en', platform: options.platform }, localStorage: { getItem() { return null; }, setItem() {} },
    console: { error() {}, warn() {} }, Blob, File, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Map, Set,
    Promise, Date, Math, Number, String, Error, performance: { now: () => 1000 },
    atob: x => Buffer.from(x, 'base64').toString('binary'),
    URL: { createObjectURL: x => { const url = 'blob:test/' + ++urlId; urls.set(url, x); return url; }, revokeObjectURL: x => urls.delete(x) },
    Worker: WorkerDouble, crossOriginIsolated: options.isolated !== false, SharedArrayBuffer: options.shared === false ? undefined : SharedArrayBuffer,
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id), setInterval: () => ++timerId, clearInterval() {}
  };
  sandbox.window = { location: { pathname: options.pathname || '/' }, addEventListener() {}, scrollTo() {}, scrollY: 0 };
  if (options.webkit) sandbox.window.WebKitPoint = function WebKitPoint() {};
  const context = vm.createContext(sandbox);
  let script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1]
    .replace('__APP_CONFIG_JSON__', '{}').replace('__BUILD_MANIFEST_JSON__', '{}').replace('__EMBEDDED_ASSET_BUNDLE_JSON__', '{}');
  if (options.threading) script = script.replace(/const RUNTIME_VARIANT=[^;]+;/, `const RUNTIME_VARIANT=${JSON.stringify(options.threading)};`);
  script = script.replace(/\}\)\(\);\s*$/, 'globalThis.api={state,els,selectFile,clearFile,compress,cancel,buildArgs,targetDimensions,download,share,t,runtimeAllowed:typeof runtimeAllowed==="function"?runtimeAllowed:()=>true};})();');
  vm.runInContext(script, context, { filename: sourcePath });
  const core = deferred();
  sandbox.window.StandaloneAssets = { text: () => '', bytesAsync: () => core.promise };
  const api = sandbox.api;
  const fixture = (name = 'alpha.mp4', size = 100000) => ({ name, size, type: 'video/mp4' });
  const metadata = (duration = 10, width = 1280, height = 720) => {
    Object.assign(el('sourcePreview'), { duration, videoWidth: width, videoHeight: height });
    el('sourcePreview').dispatch('loadedmetadata');
  };
  const inspection = (fps = 30, duration = 10, width = 1280, height = 720) =>
    new TextEncoder().encode(JSON.stringify({ duration, video: { displayWidth: width, displayHeight: height, bitRateKbps: 1800, fps } })).buffer;
  async function ready(name = 'alpha.mp4') {
    core.resolve(new Uint8Array([0]));
    const loading = api.selectFile(fixture(name)); metadata(); await flush();
    workers.at(-1).reply(inspection()); await loading;
  }
  return { api, el, workers, timers, urls, core, fixture, metadata, inspection, ready, context };
}
function frameFallback(e) {
  const callbacks = new Map(); let next = 0;
  e.el('sourcePreview').requestVideoFrameCallback = callback => { callbacks.set(++next, callback); return next; };
  e.el('sourcePreview').cancelVideoFrameCallback = id => callbacks.delete(id);
  return callbacks;
}
async function failedInspection(e) {
  e.core.resolve(new Uint8Array([0]));
  const loading = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  e.workers.at(-1).fail('synthetic inspection error'); await flush();
  return { loading };
}
function noWorkerResources(e) {
  assert.equal(e.api.state.worker, null);
  assert.equal(e.api.state.pending.size, 0);
  assert(e.workers.every(worker => worker.terminated));
  assert(![...e.urls.values()].some(value => value.type === 'text/javascript'));
}

for (const [threading, inspection] of [
  ['multi-thread', false], ['multi-thread', true],
  ['single-thread', false], ['single-thread', true]
]) {
  test(`${threading} ${inspection ? 'inspector' : 'encoder'} awaits compilation and forwards the module`, async () => {
    const e = environment({ threading });
    const bytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0); // Valid, empty WASM module.
    e.core.resolve(bytes);
    if (!inspection) await e.ready();
    const loading = inspection ? e.api.selectFile(e.fixture()) : e.api.compress();
    if (inspection) e.metadata();
    await flush();
    const worker = e.workers.at(-1);
    assert.equal(worker.message.payload.threading, inspection ? 'single-thread' : threading);
    const source = await e.urls.get(worker.url).text();
    const pending = deferred(), events = [], replies = [];
    const module = await WebAssembly.compile(bytes);
    const self = { postMessage: msg => replies.push(msg) };
    vm.runInNewContext(source, {
      self, Blob, crossOriginIsolated: true, SharedArrayBuffer,
      WebAssembly: {
        Module: WebAssembly.Module, Instance: WebAssembly.Instance,
        compile(input) {
          assert.deepEqual(Array.from(input), Array.from(bytes));
          events.push('compile');
          return pending.promise;
        }
      },
      createFFmpegCore(options) {
        events.push('factory');
        options.instantiateWasm({}, (instance, compiled) => {
          assert(instance instanceof WebAssembly.Instance);
          assert.equal(compiled, module);
          events.push('instantiated');
        });
        return {
          FS: { mkdirTree() {}, writeFile() {}, readFile: () => new Uint8Array(e.inspection()) },
          callMain: () => 0
        };
      }
    });
    const request = { ...worker.message, payload: { ...worker.message.payload, inputBytes: new ArrayBuffer(8) } };
    const started = self.onmessage({ data: request });
    await flush();
    assert.deepEqual(events, ['compile'], 'no core initialization before compilation settles');
    pending.resolve(module);
    await started;
    assert.deepEqual(events, ['compile', 'factory', 'instantiated']);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].ok, true, replies[0].error);
    worker.reply(replies[0].data);
    await loading;
    noWorkerResources(e);
  });
}

test('clear resets VP9 codec and its derived extension together', async () => {
  const e = environment(); await e.ready(); e.el('codecSelect').value = 'vp9'; e.el('codecSelect').dispatch('change');
  assert.equal(e.el('outputExtension').textContent, '.webm'); e.api.clearFile();
  assert.equal(e.el('codecSelect').value, 'h264'); assert.equal(e.el('outputExtension').textContent, '.mp4');
  assert.equal(e.api.state.file, null); assert.equal(e.el('compressButton').disabled, true);
  assert.equal(e.el('mobileCompressButton').disabled, true); noWorkerResources(e);
});
test('clear during core preparation cannot create an obsolete worker', async () => {
  const e = environment(); const loading = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  e.api.clearFile(); e.core.resolve(new Uint8Array([0])); await flush();
  assert.equal(e.workers.length, 0); await loading; noWorkerResources(e); assert.equal(e.api.state.inspecting, false);
});
test('replacement during shared core preparation creates only the current worker', async () => {
  const e = environment(); const a = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  const b = e.api.selectFile(e.fixture('beta.mp4')); e.metadata(20, 1920, 1080); await flush();
  e.core.resolve(new Uint8Array([0])); await flush(); assert.equal(e.workers.length, 1);
  assert.equal(e.workers[0].message.payload.inputFile.name, 'beta.mp4');
  e.workers[0].reply(e.inspection(60, 20, 1920, 1080)); await Promise.all([a, b]);
  assert.equal(e.api.state.source.fps, 60); noWorkerResources(e);
});
test('superseded fallback callbacks cannot reset current bitrate or preview', async () => {
  const e = environment(), frames = frameFallback(e); const { loading: a } = await failedInspection(e);
  const lateFrame = [...frames.values()][0], lateTimeout = [...e.timers.values()].find(x => x.ms === 2600).fn;
  const b = e.api.selectFile(e.fixture('beta.mp4')); e.metadata(20, 1920, 1080); await flush();
  e.workers.at(-1).reply(e.inspection(60, 20, 1920, 1080)); await b;
  e.el('bitrateInput').value = '444'; e.el('bitrateInput').dispatch('change'); e.el('sourcePreview').currentTime = 4;
  const pauses = e.el('sourcePreview').pauses; lateTimeout(); lateFrame(0, { mediaTime: 1 }); await a;
  assert.equal(e.el('bitrateInput').value, 444); assert.equal(e.api.state.source.fps, 60);
  assert.equal(e.el('sourcePreview').currentTime, 4); assert.equal(e.el('sourcePreview').pauses, pauses);
  assert.equal(frames.size, 0); assert(![...e.timers.values()].some(x => x.ms === 2600)); noWorkerResources(e);
});
test('clearing fallback cancels frame request and timer without touching reset state', async () => {
  const e = environment(), frames = frameFallback(e); const { loading } = await failedInspection(e);
  const lateFrame = [...frames.values()][0], lateTimeout = [...e.timers.values()].find(x => x.ms === 2600).fn;
  e.api.clearFile(); await flush(); assert.equal(frames.size, 0); assert(![...e.timers.values()].some(x => x.ms === 2600));
  const bitrate = e.el('bitrateInput').value; lateFrame(0, { mediaTime: 1 }); lateTimeout(); await loading;
  assert.equal(e.api.state.file, null); assert.equal(e.el('bitrateInput').value, bitrate); noWorkerResources(e);
});
test('retired metadata handlers cannot mutate the next source or publish errors', async () => {
  const e = environment(); const a = e.api.selectFile(e.fixture());
  const oldMetadata = e.el('sourcePreview').events.get('loadedmetadata')[0].fn;
  const oldError = e.el('sourcePreview').events.get('error')[0].fn;
  const b = e.api.selectFile(e.fixture('beta.mp4'));
  Object.assign(e.el('sourcePreview'), { duration: 99, videoWidth: 22, videoHeight: 44 }); oldMetadata(); oldError();
  assert(Number.isNaN(e.api.state.source.duration)); assert.equal(e.el('toastRegion').children.length, 0);
  e.metadata(20, 1920, 1080); e.core.resolve(new Uint8Array([0])); await flush();
  e.workers.at(-1).reply(e.inspection(60, 20, 1920, 1080)); await Promise.all([a, b]); noWorkerResources(e);
});
test('clear detaches metadata events and settles the old selection', async () => {
  const e = environment(); const loading = e.api.selectFile(e.fixture()); e.api.clearFile();
  assert.equal(e.el('sourcePreview').events.get('loadedmetadata').length, 0);
  assert.equal(e.el('sourcePreview').events.get('error').length, 0);
  assert(![...e.timers.values()].some(x => x.ms === 5000)); await loading; noWorkerResources(e);
});
test('late worker messages and errors cannot affect replacement inspection', async () => {
  const e = environment(); e.core.resolve(new Uint8Array([0])); const a = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  const old = e.workers[0]; const b = e.api.selectFile(e.fixture('beta.mp4')); e.metadata(); await flush(); const current = e.workers[1];
  old.onmessage({ data: { event: 'log', message: 'obsolete' } }); old.onmessage({ data: { event: 'progress', ratio: 1 } });
  old.onerror({ message: 'obsolete worker failure' }); old.reply(e.inspection(120));
  assert.equal(e.el('logBox').textContent, ''); assert.equal(current.terminated, false);
  current.reply(e.inspection(60)); await Promise.all([a, b]); assert.equal(e.api.state.source.fps, 60); noWorkerResources(e);
});
test('failed inspection fallback preserves a user-chosen bitrate and cleans resources', async () => {
  const e = environment(), frames = frameFallback(e); const { loading } = await failedInspection(e);
  e.el('bitrateInput').value = '444'; e.el('bitrateInput').dispatch('change');
  for (let i = 0; i < 14; i++) { const [id, callback] = [...frames][0]; frames.delete(id); callback(0, { mediaTime: i / 30 }); }
  await loading; assert.equal(e.el('bitrateInput').value, 444); assert(Math.abs(e.api.state.source.fps - 30) < 0.01);
  assert.equal(e.api.state.source.bitrateMeasured, false); assert.equal(e.api.state.inspecting, false);
  assert.equal(e.el('sourcePreview').currentTime, 0); assert.equal(frames.size, 0); noWorkerResources(e);
});
test('worker errors clean resources and compression can retry', async () => {
  const e = environment(); await e.ready(); const failing = e.api.compress(); await flush();
  e.workers.at(-1).onerror({ message: 'synthetic failure' }); await failing;
  assert.equal(e.api.state.outputFile, null); assert.equal(e.api.state.processing, false); noWorkerResources(e);
  const retry = e.api.compress(); await flush(); e.workers.at(-1).reply(new Uint8Array([1, 2, 3]).buffer); await retry;
  assert.equal(e.api.state.outputFile.size, 3); noWorkerResources(e);
});
test('cancel then immediate retry cannot be disposed by the retired compression', async () => {
  const e = environment(); await e.ready(); const first = e.api.compress(); await flush(); const old = e.workers.at(-1);
  e.api.cancel(); const retry = e.api.compress(); await flush(); const current = e.workers.at(-1);
  assert.notEqual(old, current); assert.equal(current.terminated, false); assert.equal(e.api.state.processing, true);
  old.onmessage({ data: { event: 'log', message: 'obsolete' } }); old.onmessage({ data: { event: 'progress', ratio: 1 } });
  old.onerror({ message: 'obsolete failure' }); old.reply(new Uint8Array([9]).buffer);
  assert.equal(e.api.state.outputFile, null); assert.equal(e.el('logBox').textContent, '');
  current.reply(new Uint8Array([1, 2, 3]).buffer); await Promise.all([first, retry]);
  assert.equal(e.api.state.outputFile.size, 3); assert.equal(e.api.state.processing, false); noWorkerResources(e);
});
test('cancel during cached-core microtask prevents worker creation and output publication', async () => {
  const e = environment(); await e.ready(); const count = e.workers.length;
  const compression = e.api.compress(); e.api.cancel(); await flush();
  assert.equal(e.workers.length, count); await compression;
  assert.equal(e.api.state.outputFile, null); assert.equal(e.api.state.processing, false); noWorkerResources(e);
});
for (const codec of ['h264', 'vp9']) test('normal ' + codec + ' names, arguments, dimensions, estimate and result remain intact', async () => {
  const e = environment(); await e.ready(); assert.equal(e.el('bitrateInput').value, 1600); assert.equal(e.el('estimateSize').textContent, '2.19 MB');
  assert.deepEqual(JSON.parse(JSON.stringify(e.api.targetDimensions())), { width: 1280, height: 720 });
  e.el('codecSelect').value = codec; e.el('codecSelect').dispatch('change'); e.el('removeAudio').checked = codec === 'vp9'; e.el('removeAudio').dispatch('change');
  const ext = codec === 'vp9' ? 'webm' : 'mp4'; e.el('outputNameInput').value = '  日本語 <clip>.' + ext + ' ';
  const p = e.api.compress(); await flush(); const worker = e.workers.at(-1), args = Array.from(worker.message.payload.args);
  assert.deepEqual(args, ['--input', '/workerfs/input.mp4', '--output', '/output.' + ext, '--codec', codec, '--speed', 'fast', '--max-width', '1280', '--max-height', '1280', '--fps', '0', '--video-bitrate', codec === 'vp9' ? '1250' : '1600', '--audio-bitrate', '96', ...(codec === 'vp9' ? ['--no-audio'] : [])]);
  worker.reply(new Uint8Array([4, 5, 6]).buffer); await p;
  assert.equal(e.api.state.outputFile.name, '日本語 -clip-.' + ext); assert.equal(e.api.state.outputFile.type, 'video/' + ext);
  assert.deepEqual(Array.from(new Uint8Array(await e.api.state.outputFile.arrayBuffer())), [4, 5, 6]); noWorkerResources(e);
});
test('clearing active inspection terminates its worker and ignores its late result', async () => {
  const e = environment(); e.core.resolve(new Uint8Array([0])); const loading = e.api.selectFile(e.fixture()); e.metadata(); await flush(); const worker = e.workers.at(-1);
  e.api.clearFile(); await loading; worker.reply(e.inspection(60)); worker.onerror({ message: 'late error' });
  assert.equal(e.api.state.file, null); assert.equal(e.el('compressButton').disabled, true); noWorkerResources(e);
});
test('invalid replacement leaves the current source and custom name unchanged', async () => {
  const e = environment(); await e.ready(); e.el('outputNameInput').value = 'custom'; const file = e.api.state.file;
  await e.api.selectFile({ name: 'notes.txt', type: 'text/plain', size: 3 }); assert.equal(e.api.state.file, file); assert.equal(e.el('outputNameInput').value, 'custom');
  await e.api.selectFile({ name: 'huge.mp4', type: 'video/mp4', size: 2 * 1024 ** 3 }); assert.equal(e.api.state.file, file); assert.equal(e.el('outputNameInput').value, 'custom'); noWorkerResources(e);
});
test('active compression keeps its source until cancellation permits new selection', async () => {
  const e = environment(); await e.ready(); const file = e.api.state.file, compression = e.api.compress(); await flush(); const worker = e.workers.at(-1);
  const ignored = e.api.selectFile(e.fixture('beta.mp4')); await flush(); assert.equal(e.api.state.file, file); assert.equal(worker.terminated, false); await ignored;
  e.api.cancel(); const loading = e.api.selectFile(e.fixture('beta.mp4')); e.metadata(); await flush(); e.workers.at(-1).reply(e.inspection(60)); await Promise.all([compression, loading]);
  assert.equal(e.api.state.file.name, 'beta.mp4'); assert.equal(e.api.state.source.fps, 60); assert.equal(e.el('mobileCompressButton').disabled, false); noWorkerResources(e);
});
test('worker constructor and transport errors release URLs and allow retry', async () => {
  for (const boundary of ['constructor', 'postMessage']) {
    const e = environment(); await e.ready(); const Worker = e.context.Worker;
    if (boundary === 'constructor') e.context.Worker = class { constructor() { throw new Error('synthetic constructor failure'); } };
    else Worker.prototype.postMessage = function () { throw new Error('synthetic transport failure'); };
    await e.api.compress(); assert.equal(e.api.state.processing, false); assert.equal(e.api.state.outputFile, null); noWorkerResources(e);
    e.context.Worker = Worker; Worker.prototype.postMessage = function (message) { this.message = message; };
    const retry = e.api.compress(); await flush(); e.workers.at(-1).reply(new Uint8Array([1, 2, 3]).buffer); await retry;
    assert.equal(e.api.state.outputFile.size, 3); noWorkerResources(e);
  }
});


test('cleared preparation settles before shared core does', async () => {
  const e = environment(); const p = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  let settled = false; p.then(() => settled = true); e.api.clearFile(); await flush();
  assert.equal(settled, true); assert.equal(e.workers.length, 0); noWorkerResources(e);
  e.core.reject(new Error('retired preparation failure')); await flush();
  assert.equal(e.el('toastRegion').children.length, 0); noWorkerResources(e);
});
test('resolved worker result followed by immediate cancel does not publish', async () => {
  const e = environment(); await e.ready(); const first = e.api.compress(); await flush();
  const old = e.workers.at(-1); old.reply(new Uint8Array([9]).buffer); e.api.cancel();
  const retry = e.api.compress(); await flush(); const current = e.workers.at(-1);
  assert.notEqual(current, old); assert.equal(e.api.state.processing, true); assert.equal(e.api.state.outputFile, null);
  current.reply(new Uint8Array([1, 2]).buffer); await Promise.all([first, retry]);
  assert.equal(e.api.state.outputFile.size, 2); noWorkerResources(e);
});
test('core microtask cancel immediate retry creates only retry worker', async () => {
  const e = environment(); await e.ready(); const count = e.workers.length;
  const first = e.api.compress(); e.api.cancel(); const retry = e.api.compress(); await flush();
  assert.equal(e.workers.length, count + 1); assert.equal(e.api.state.processing, true);
  e.workers.at(-1).reply(new Uint8Array([1]).buffer); await Promise.all([first, retry]);
  assert.equal(e.api.state.outputFile.size, 1); noWorkerResources(e);
});
test('repeated same File identity still retires earlier inspection', async () => {
  const e = environment(); e.core.resolve(new Uint8Array([0])); const file = e.fixture();
  const a = e.api.selectFile(file); e.metadata(); await flush(); const old = e.workers.at(-1);
  const b = e.api.selectFile(file); e.metadata(); await flush(); const current = e.workers.at(-1);
  old.reply(e.inspection(120)); old.onerror({ message: 'retired error' }); current.reply(e.inspection(24));
  await Promise.all([a, b]); assert.equal(e.api.state.source.fps, 24); noWorkerResources(e);
});
test('rejected fallback play clears its frame callback and timer', async () => {
  const e = environment(), frames = frameFallback(e);
  e.el('sourcePreview').play = () => Promise.reject(new Error('autoplay denied'));
  const { loading } = await failedInspection(e); await loading;
  assert.equal(frames.size, 0); assert(![...e.timers.values()].some(x => x.ms === 2600));
  assert.equal(e.api.state.inspecting, false); assert.equal(e.el('mobileCompressButton').disabled, false); noWorkerResources(e);
});
test('current worker ignores wrong reply ID but accepts own ID', async () => {
  const e = environment(); await e.ready(); const p = e.api.compress(); await flush(); const worker = e.workers.at(-1);
  worker.onmessage({ data: { id: worker.message.id + 99, ok: true, data: new Uint8Array([9]).buffer } }); await flush();
  assert.equal(e.api.state.outputFile, null); assert.equal(e.api.state.pending.size, 1);
  worker.reply(new Uint8Array([1,2]).buffer); await p; assert.equal(e.api.state.outputFile.size, 2); noWorkerResources(e);
});
test('retirement handles later rejected play promise without preview mutation', async () => {
  const e = environment(), frames = frameFallback(e), playback = deferred(); e.el('sourcePreview').play = () => playback.promise;
  const { loading: a } = await failedInspection(e); const b = e.api.selectFile(e.fixture('beta.mp4')); e.metadata(); await flush();
  e.workers.at(-1).reply(e.inspection(60)); await b; e.el('sourcePreview').currentTime = 3;
  const pauses = e.el('sourcePreview').pauses; playback.reject(new Error('retired source abort')); await a;
  assert.equal(e.el('sourcePreview').currentTime, 3); assert.equal(e.el('sourcePreview').pauses, pauses);
  assert.equal(frames.size, 0); assert.equal(e.api.state.source.fps, 60); noWorkerResources(e);
});


// Completed-output actions operate on synthetic encoded bytes, never real media.
async function finishOutput(e, codec = 'h264') {
  await e.ready();
  e.el('codecSelect').value = codec; e.el('codecSelect').dispatch('change');
  e.el('outputNameInput').value = 'before';
  const compression = e.api.compress(); await flush();
  e.workers.at(-1).reply(new Uint8Array([1, 2, 3, 254]).buffer); await compression;
}
function resultSnapshot(e) {
  return { file: e.api.state.outputFile, blob: e.api.state.outputBlob, url: e.api.state.outputUrl,
    preview: e.el('resultPreview').src, workers: e.workers.length, urls: [...e.urls.keys()],
    reduction: e.api.state.outputReduction,
    stats: ['resultOriginalSize', 'resultOutputSize', 'resultSavings', 'resultElapsed'].map(id => e.el(id).textContent) };
}
function assertOutputUnchanged(e, before, sameFile = true) {
  const after = resultSnapshot(e);
  if (sameFile) assert.equal(after.file, before.file);
  for (const key of ['blob', 'url', 'preview', 'workers', 'reduction']) assert.equal(after[key], before[key], key);
  assert.deepEqual(after.urls, before.urls); assert.deepEqual(after.stats, before.stats);
}
function submitRename(e, value) {
  e.el('renameInput').value = value; e.el('renameForm').dispatch('submit');
}

test('rename controls have an accessible form and a non-editable actual extension', () => {
  assert.match(html, /<button[^>]*id="renameButton"[^>]*type="button"/);
  assert.match(html, /<dialog[^>]*id="renameDialog"[^>]*aria-labelledby="renameTitle"/);
  assert.match(html, /<form[^>]*id="renameForm"/);
  assert.match(html, /<label[^>]*for="renameInput"/);
  assert.match(html, /<input[^>]*id="renameInput"[^>]*maxlength="180"[^>]*aria-describedby="renameHint"/);
  assert.match(html, /<span[^>]*id="renameExtension"/);
  assert.match(html, /<button[^>]*id="renameApplyButton"[^>]*type="submit"/);
});
for (const codec of ['h264', 'vp9']) for (const language of ['en', 'ja']) {
  test(`completed ${codec} rename preserves encoded output and updates Save and Share: ${language}`, async () => {
    const e = environment(); await finishOutput(e, codec); e.api.state.language = language;
    const before = resultSnapshot(e), ext = codec === 'vp9' ? '.webm' : '.mp4';
    e.el('codecSelect').value = codec === 'vp9' ? 'h264' : 'vp9'; e.el('codecSelect').dispatch('change');
    e.el('outputNameInput').value = 'next-run';
    e.el('renameButton').click();
    assert.equal(e.el('renameDialog').open, true);
    assert.equal(e.el('renameInput').value, 'before'); assert.equal(e.el('renameExtension').textContent, ext);
    assert.equal(e.el('renameInput').focused, true); assert.equal(e.el('renameInput').selected, true);
    const name = language === 'ja' ? '共有用動画' : 'shared-video';
    submitRename(e, name + (codec === 'vp9' ? '.MP4' : '.WEBM'));
    const file = e.api.state.outputFile;
    assert.equal(e.el('renameDialog').open, false); assert.notEqual(file, before.file);
    assert.equal(file.name, name + ext); assert.equal(e.el('resultName').textContent, file.name);
    assert.equal(file.type, before.file.type); assert.equal(file.size, before.file.size);
    assert.equal(file.lastModified, before.file.lastModified);
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [1, 2, 3, 254]);
    assert.equal(e.el('outputNameInput').value, 'next-run'); assertOutputUnchanged(e, before, false);
    assert.equal(e.el('toastRegion').children.at(-1).textContent,
      language === 'ja' ? '圧縮結果のファイル名を変更しました。' : 'Result file renamed.');
    e.el('downloadButton').click(); assert.equal(e.context.document.body.children.at(-1).download, name + ext);
    const downloaded = resultSnapshot(e);
    advanceTime(e, 31000);
    let shared; e.context.navigator.canShare = () => true; e.context.navigator.share = async data => { shared = data; };
    await e.api.share(); assert.equal(shared.files[0], file); assert.equal(shared.title, name + ext);
    e.el('renameButton').click(); assert.equal(e.el('renameInput').value, name);
    submitRename(e, 'again'); assert.equal(e.api.state.outputFile.name, 'again' + ext);
    assertOutputUnchanged(e, downloaded, false);
  });
}
for (const action of ['cancel', 'close', 'escape', 'backdrop']) {
  test(`rename ${action} discards the draft and preserves the result`, async () => {
    const e = environment(); await finishOutput(e); const before = resultSnapshot(e);
    const toasts = e.el('toastRegion').children.length;
    e.el('renameButton').click(); e.el('renameInput').value = 'discard';
    if (action === 'cancel') e.el('renameCancelButton').click();
    if (action === 'close') e.el('renameCloseButton').click();
    if (action === 'escape') e.el('renameDialog').dispatch('cancel');
    if (action === 'backdrop') e.el('renameDialog').click();
    assert.equal(e.el('renameDialog').open, false); assertOutputUnchanged(e, before);
    submitRename(e, 'late-submit'); assertOutputUnchanged(e, before);
    assert.equal(e.el('toastRegion').children.length, toasts);
    e.el('renameButton').click(); assert.equal(e.el('renameInput').value, 'before');
  });
}
for (const value of ['', '   ', '.MP4', '... ', 'before', 'before.webm']) {
  test(`empty or unchanged normalized rename retains the original File: ${JSON.stringify(value)}`, async () => {
    const e = environment(); await finishOutput(e); const before = resultSnapshot(e);
    const toasts = e.el('toastRegion').children.length;
    e.el('renameButton').click(); submitRename(e, value);
    assertOutputUnchanged(e, before); assert.equal(e.el('renameDialog').open, false);
    assert.equal(e.el('toastRegion').children.length, toasts);
  });
}
test('filename normalization is shared with next-run naming and remains plain text', async () => {
  const e = environment(); await finishOutput(e);
  for (const [input, expected] of [
    ['  folder/name:*?"<>|clip.WEBM  ', 'folder-name-clip'],
    ['<b>hello</b>... ', '-b-hello-b-'], ['日本語の動画.MP4', '日本語の動画'],
    ['x'.repeat(190), 'x'.repeat(180)], ['x'.repeat(179) + '. rest', 'x'.repeat(179)]
  ]) {
    e.el('renameButton').click(); submitRename(e, input);
    assert.equal(e.api.state.outputFile.name, expected + '.mp4');
    assert.equal(e.el('resultName').textContent, expected + '.mp4');
    e.el('outputNameInput').value = input; e.el('outputNameInput').dispatch('blur');
    assert.equal(e.el('outputNameInput').value, expected);
  }
});
test('rename guards an absent output and an active compression', async () => {
  const e = environment(); e.el('renameButton').click(); assert.notEqual(e.el('renameDialog').open, true);
  await finishOutput(e); const before = resultSnapshot(e);
  e.api.state.processing = true; e.el('renameButton').click(); assert.notEqual(e.el('renameDialog').open, true);
  assertOutputUnchanged(e, before); e.api.state.processing = false;
});
test('rename identity guard rejects a different result even when the name matches', async () => {
  const e = environment(); await finishOutput(e); e.el('renameButton').click();
  const old = e.api.state.outputFile;
  e.api.state.outputFile = new File([old], old.name, { type: old.type, lastModified: old.lastModified });
  const before = resultSnapshot(e); submitRename(e, 'stale');
  assertOutputUnchanged(e, before); assert.equal(e.el('renameDialog').open, false);
});
for (const action of ['clear', 'replace', 'recompress']) {
  test(`output ${action} closes rename and prevents stale submission`, async () => {
    const e = environment(); await finishOutput(e); e.el('renameButton').click();
    let pending;
    if (action === 'clear') e.api.clearFile();
    if (action === 'replace') {
      pending = e.api.selectFile(e.fixture('replacement.mp4')); e.metadata(); await flush();
      e.workers.at(-1).reply(e.inspection()); await pending;
    }
    if (action === 'recompress') {
      pending = e.api.compress(); await flush();
      e.workers.at(-1).reply(new Uint8Array([9, 8]).buffer); await pending;
    }
    assert.equal(e.el('renameDialog').open, false);
    const before = resultSnapshot(e); submitRename(e, 'stale'); assertOutputUnchanged(e, before);
  });
}
function advanceTime(e, ms) {
  const now = e.context.performance.now() + ms;
  e.context.performance.now = () => now;
  for (const [id, timer] of [...e.timers]) {
    if (timer.ms > ms) { timer.ms -= ms; continue; }
    e.timers.delete(id);
    timer.fn();
  }
}
for (const language of ['en', 'ja']) test(`Save requests one download and explains how to retry: ${language}`, async () => {
  const e = environment(); await finishOutput(e); e.api.state.language = language;
  assert.equal(e.el('toastRegion').children.length, 1);
  e.el('downloadButton').click();
  assert.equal(e.el('toastRegion').children.length, 1, 'replace the previous success message');
  assert.match(e.el('toastRegion').children.at(-1).textContent,
    language === 'ja' ? /依頼.*中断.*もう一度/ : /requested.*interrupted.*Save again/i);
  assert.equal(e.context.document.body.children.at(-1).download, 'before.mp4');
});
test('explicit silent download and unsupported Share preserve feedback behavior', async () => {
  const e = environment(); await finishOutput(e);
  const before = e.el('toastRegion').children.length;
  e.api.download(true); assert.equal(e.el('toastRegion').children.length, before);
  await e.api.share(); assert.equal(e.el('toastRegion').children.length, 1);
  assert.match(e.el('toastRegion').children.at(-1).textContent, /sharing is unavailable.*download requested/i);
});
for (const codec of ['h264','vp9']) test(codec + ' save is independent of preview cleanup and explicit retries have separate URLs', async () => {
  const e = environment(); await finishOutput(e, codec);
  const preview = e.api.state.outputUrl;
  const file = e.api.state.outputFile;
  e.el('mobileCompressButton').click();
  const first = e.context.document.body.children.at(-1);
  assert.notEqual(first.href, preview);
  assert.equal(e.urls.get(first.href), file);
  assert.equal(first.download, file.name);
  assert(first.hidden);
  e.el('renameButton').click();
  submitRename(e, 'retry');
  await e.api.share();
  const second = e.context.document.body.children.at(-1);
  assert.notEqual(second.href, first.href);
  assert.equal(e.urls.get(second.href), e.api.state.outputFile);
  assert.equal(second.download, codec === 'h264' ? 'retry.mp4' : 'retry.webm');
  assert.equal(e.context.document.body.children.length, 2);
  e.api.clearFile();
  assert(!e.urls.has(preview));
  assert.equal(e.urls.get(first.href), file);
  assert.deepEqual([...new Uint8Array(await e.urls.get(second.href).arrayBuffer())], [1,2,3,254]);
  advanceTime(e, 30000);
  assert(first.removed && second.removed);
  assert(!e.urls.has(first.href) && !e.urls.has(second.href));
  assert.equal(e.context.document.body.children.length, 2, 'never start a second save automatically');
  noWorkerResources(e);
});
test('the latest save outlives the handoff window and retires on the next save or result replacement', async () => {
  const e = environment(); await finishOutput(e);
  const links = e.context.document.body.children;
  const file = e.api.state.outputFile;
  e.el('downloadButton').click();
  const first = links.at(-1);
  advanceTime(e, 60000);
  assert(first.removed);
  assert.equal(e.urls.get(first.href), file);
  e.el('renameButton').click(); submitRename(e, 'renamed');
  assert.equal(e.urls.get(first.href), file, 'renaming keeps the original request alive');
  await e.api.share();
  const second = links.at(-1);
  assert(!e.urls.has(first.href));
  assert.equal(second.download, 'renamed.mp4');
  e.el('downloadButton').click();
  const third = links.at(-1);
  advanceTime(e, 30000);
  assert(!e.urls.has(second.href));
  assert.equal(e.urls.get(third.href), e.api.state.outputFile, 'old timers cannot revoke a newer save');
  const run = e.api.compress(); await flush();
  e.workers.at(-1).reply(Uint8Array.of(7).buffer); await run;
  assert(!e.urls.has(third.href));
  assert.equal(links.length, 3);
  e.api.clearFile();
  assert.equal(e.urls.size, 0);
});
for (const step of ['URL','click']) test('a rejected download ' + step + ' keeps the file and reports only the failure', async () => {
  const e = environment(); await finishOutput(e);
  e.el('downloadButton').click();
  const before = resultSnapshot(e);
  const reject = () => { throw new Error('synthetic refusal'); };
  const make = e.context.document.createElement;
  if (step === 'URL') e.context.URL.createObjectURL = reject;
  else e.context.document.createElement = tag => tag === 'a' ? Object.assign(make(tag), { click:reject }) : make(tag);
  if (step === 'URL') e.el('downloadButton').click();
  else await e.api.share();
  assert.equal(e.el('toastRegion').children.length, 1);
  assert.match(e.el('toastRegion').children.at(-1).textContent, /could not.*download.*Save again/i);
  if (step === 'click') assert(e.context.document.body.children.at(-1).removed);
  advanceTime(e, 60000);
  assertOutputUnchanged(e, before);
});
test('Save without output and aborted native Share have no side effects', async () => {
  const e = environment(); e.el('downloadButton').click();
  assert.equal(e.context.document.body.children.length, 0); assert.equal(e.el('toastRegion').children.length, 0);
  await finishOutput(e); const before = e.el('toastRegion').children.length;
  const children = e.context.document.body.children.length;
  e.context.navigator.share = async () => { const error = new Error('cancelled'); error.name = 'AbortError'; throw error; };
  await e.api.share(); assert.equal(e.el('toastRegion').children.length, before);
  assert.equal(e.context.document.body.children.length, children);
});
for (const value of ['clip.mp4.webm', 'clip.mp4.']) {
  test(`untouched Rename preserves a basename that still ends in a codec suffix: ${value}`, async () => {
    const e = environment(); await finishOutput(e);
    e.el('renameButton').click(); submitRename(e, value);
    assert.equal(e.api.state.outputFile.name, 'clip.mp4.mp4');
    const before = resultSnapshot(e), toasts = e.el('toastRegion').children.length;
    e.el('renameButton').click(); assert.equal(e.el('renameInput').value, 'clip.mp4');
    e.el('renameForm').dispatch('submit');
    assertOutputUnchanged(e, before); assert.equal(e.el('toastRegion').children.length, toasts);
  });
}

// Header regressions execute the app's actual language click handler.
test('header language action is localized and survives repeated round trips', () => {
  const e = environment();
  const before = { file: e.api.state.file, codec: e.el('codecSelect').value, bitrate: e.el('bitrateInput').value };
  for (const language of ['en', 'ja', 'en', 'ja', 'en']) {
    const ja = language === 'ja';
    assert.equal(e.api.state.language, language);
    assert.equal(e.el('languageLabel').textContent, ja ? 'EN' : 'JA');
    assert.equal(e.el('languageButton').getAttribute('aria-label'), ja ? '英語に切り替え' : 'Switch to Japanese');
    assert.equal(e.el('languageButton').title, ja ? '英語に切り替え' : 'Switch to Japanese');
    assert.equal(e.el('helpButton').getAttribute('aria-label'), ja ? '使い方と注意事項' : 'How to use & notes');
    assert.equal(e.el('helpButton').title, ja ? '使い方と注意事項' : 'How to use & notes');
    for (const id of ['helpCloseButton', 'settingInfoCloseButton', 'resetConfirmCloseButton']) {
      assert.equal(e.el(id).getAttribute('aria-label'), ja ? '閉じる' : 'Close', id);
    }
    assert.equal(e.el('renameCloseButton').getAttribute('aria-label'), ja ? 'キャンセル' : 'Cancel');
    assert.equal(e.el('mobileBar').getAttribute('aria-label'), ja ? 'モバイル操作' : 'Mobile actions');
    assert.equal(e.api.t('privacyShort'), ja ? '完全ローカル処理' : 'Fully local processing');
    assert.deepEqual({ file: e.api.state.file, codec: e.el('codecSelect').value, bitrate: e.el('bitrateInput').value }, before);
    e.el('languageButton').click();
  }
});
test('Japanese fallback header names its English target before initialization', () => {
  const button = html.match(/<button\b[^>]*id="languageButton"[^>]*>/)[0];
  assert.match(button, /aria-label="英語に切り替え"/);
  assert.match(button, /title="英語に切り替え"/);
});


test('MT refuses non-isolated input before allocating URLs or workers', async () => {
  const e = environment({threading:'multi-thread', isolated:false});
  e.api.selectFile(e.fixture());
  assert.equal(e.api.runtimeAllowed(), false);
  assert.equal(e.api.state.file, null);
  assert.equal(e.urls.size, 0);
  assert.equal(e.workers.length, 0);
});
test('MT refuses missing SharedArrayBuffer even when isolation is reported', async () => {
  const e = environment({threading:'multi-thread', shared:false});
  e.api.selectFile(e.fixture());
  assert.equal(e.api.runtimeAllowed(), false);
  assert.equal(e.workers.length, 0);
});
test('ST keeps input selection available without isolation or SharedArrayBuffer', async () => {
  const e = environment({threading:'single-thread', isolated:false, shared:false});
  assert.equal(e.api.runtimeAllowed(), true);
  const loading=e.api.selectFile(e.fixture());
  assert.ok(e.api.state.file);
  e.api.clearFile(); await loading;
});
for (const platform of ['Win32', 'Linux x86_64', 'Linux aarch64']) {
  test(platform+' WebKit selects the standard encoder before input and explains it in both languages', async () => {
    const e = environment({threading: 'multi-thread', platform, webkit: true});
    assert.equal(e.api.runtimeAllowed(), true);
    assert.equal(e.el('runtimeAdvice').hidden, false);
    assert.equal(e.el('portableLink').hidden, true);
    assert.match(e.el('runtimeNotice').textContent, /single-threaded/i);
    assert.equal(e.el('runtimeInfo').textContent, e.el('runtimeNotice').textContent);
    e.el('languageButton').click();
    assert.match(e.el('runtimeNotice').textContent, /標準モード/);
    assert.equal(e.el('runtimeInfo').textContent, e.el('runtimeNotice').textContent);
    const loaded = [];
    e.context.window.StandaloneAssets = {
      text: id => '// ' + id,
      bytesAsync: async id => { loaded.push(id); return Uint8Array.of(41); }
    };
    await e.ready();
    for (const codec of ['h264', 'vp9']) {
      e.el('codecSelect').value = codec;
      e.el('codecSelect').dispatch('change');
      const saving = e.api.compress(); await flush();
      const worker = e.workers.at(-1), payload = worker.message.payload;
      assert.equal(payload.edition, 'multi-thread');
      assert.equal(payload.threading, 'single-thread');
      assert.equal(payload.coreJsText, '');
      assert.equal(payload.outputName, codec === 'vp9' ? '/output.webm' : '/output.mp4');
      assert.ok((await e.urls.get(worker.url).text()).startsWith('// ffmpeg-wasm-inspector'));
      worker.reply(Uint8Array.of(1, 2, 3).buffer); await saving;
      noWorkerResources(e);
    }
    assert.deepEqual(loaded, ['ffmpeg-wasm-inspector']);
  });
  test(platform+' WebKit compatibility still requires isolation and shared memory on the MT page', async () => {
    for (const missing of [{isolated: false}, {shared: false}]) {
      const e = environment({threading: 'multi-thread', platform, webkit: true, ...missing});
      await e.api.selectFile(e.fixture());
      assert.equal(e.api.runtimeAllowed(), false);
      assert.equal(e.el('runtimeAdvice').hidden, false);
      assert.equal(e.el('portableLink').hidden, false);
      assert.equal(e.el('runtimeNotice').textContent, e.api.t('runtimeBlocked'));
      assert.equal(e.workers.length, 0);
      assert.equal(e.urls.size, 0);
    }
  });
}
for (const [platform, webkit] of [['Win32', false], ['iPhone', true], ['MacIntel', true], ['iPad', true], ['Linux x86_64', false], ['Linux aarch64', false]]) {
  test(`MT keeps the threaded encoder on ${platform} (WebKit: ${webkit})`, async () => {
    const e = environment({threading: 'multi-thread', platform, webkit});
    assert.equal(e.el('runtimeAdvice').hidden, true);
    await e.ready();
    const saving = e.api.compress(); await flush();
    const worker = e.workers.at(-1);
    assert.equal(worker.message.payload.threading, 'multi-thread');
    worker.reply(Uint8Array.of(1, 2, 3).buffer); await saving;
    noWorkerResources(e);
  });
}
test('Windows WebKit keeps the standalone ST edition portable without a compatibility notice', async () => {
  const e = environment({threading: 'single-thread', platform: 'Win32', webkit: true, shared: false, isolated: false});
  assert.equal(e.el('runtimeAdvice').hidden, true);
  await e.ready();
  const saving = e.api.compress(); await flush();
  const worker = e.workers.at(-1);
  assert.equal(worker.message.payload.threading, 'single-thread');
  worker.reply(Uint8Array.of(1, 2, 3).buffer); await saving;
  noWorkerResources(e);
});

test('MT inspects without shared memory and normally encodes with the threaded core', async () => {
  const e = environment({threading:'multi-thread'});
  const inspector = 'ffmpeg-wasm-inspector', encoder = 'ffmpeg-wasm-builder';
  const loaded = [];
  e.context.window.StandaloneAssets = {
    text: (id, key) => `// ${id}/${key}`,
    bytesAsync: async id => {
      loaded.push(id);
      return Uint8Array.of(id === inspector ? 11 : 22);
    }
  };
  for (const name of ['first.mp4', 'replacement.webm']) {
    const loading = e.api.selectFile(e.fixture(name)); e.metadata(); await flush();
    const job = e.workers.at(-1);
    assert.ok(job.message.payload.args.includes('--inspect-output'));
    assert.equal(job.message.payload.threading, 'single-thread');
    assert.equal(job.message.payload.coreJsText, '');
    assert.equal(new Uint8Array(job.message.payload.wasmBuffer)[0], 11);
    assert.ok((await e.urls.get(job.url).text()).startsWith('// ' + inspector + '/core-js'));
    job.reply(e.inspection()); await loading;
    noWorkerResources(e);
  }
  assert.deepEqual(loaded, [inspector], 'do not inflate the encoder just to read packets');
  const saving = e.api.compress(); await flush();
  const encoderWorker = e.workers.at(-1);
  assert.equal(encoderWorker.message.payload.threading, 'multi-thread');
  assert.equal(encoderWorker.message.payload.coreJsText, '// ' + encoder + '/core-js');
  assert.equal(new Uint8Array(encoderWorker.message.payload.wasmBuffer)[0], 22);
  assert.ok((await e.urls.get(encoderWorker.url).text()).startsWith('// ' + encoder + '/core-js'));
  assert.deepEqual(loaded, [inspector, encoder]);
  encoderWorker.reply(Uint8Array.of(1, 2, 3).buffer); await saving;
  noWorkerResources(e);
});

test('the MT inspection Worker still refuses an unisolated context before core setup', async () => {
  const e = environment({threading:'multi-thread'});
  e.core.resolve(Uint8Array.of(0));
  const opening = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  const job = e.workers.at(-1), replies = [];
  const self = { postMessage: msg => replies.push(msg) };
  vm.runInNewContext(await e.urls.get(job.url).text(), {
    self, crossOriginIsolated: false, createFFmpegCore: () => assert.fail('unexpected core execution')
  });
  await self.onmessage({data: job.message});
  assert.equal(replies.length, 1);
  assert.equal(replies[0].ok, false);
  assert.match(replies[0].error, /cross-origin isolation/);
  e.api.clearFile(); await opening;
  noWorkerResources(e);
});

test('starting an MT encode during ST inspection preparation never revives the retired inspector', async () => {
  const e = environment({threading:'multi-thread'});
  const preparing = deferred();
  e.context.window.StandaloneAssets.bytesAsync = id => id === 'ffmpeg-wasm-inspector'
    ? preparing.promise : Promise.resolve(Uint8Array.of(33));
  const opening = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  assert.equal(e.workers.length, 0);
  const saving = e.api.compress(); await flush();
  assert.equal(e.workers.length, 1);
  const job = e.workers[0];
  assert.equal(job.message.payload.threading, 'multi-thread');
  assert.equal(new Uint8Array(job.message.payload.wasmBuffer)[0], 33);
  preparing.resolve(Uint8Array.of(44)); await opening; await flush();
  assert.equal(e.workers.length, 1);
  assert.equal(job.terminated, false);
  job.reply(Uint8Array.of(1, 2, 3).buffer); await saving;
  noWorkerResources(e);
});

 
test('small input is copied once and reused for inspection and compression without FileReaderSync', async () => {
  const e = environment();
  let reads = 0;
  const file = { ...e.fixture('cloud-video.mp4'), size: 5 * 1024 * 1024,
    arrayBuffer: async () => { ++reads; return Uint8Array.from([10, 20, 30, 40]).buffer; } };
  e.core.resolve(new Uint8Array([0]));
  const loading = e.api.selectFile(file); e.metadata(); await flush();
  const inspected = e.workers.at(-1).message.payload;
  assert.equal(inspected.inputFile, null);
  assert.deepEqual([...new Uint8Array(inspected.inputBytes)], [10, 20, 30, 40]);
  e.workers.at(-1).reply(e.inspection()); await loading;
  const compression = e.api.compress(); await flush();
  const compressed = e.workers.at(-1).message.payload;
  assert.equal(compressed.inputFile, null);
  assert.deepEqual([...new Uint8Array(compressed.inputBytes)], [10, 20, 30, 40]);
  assert.notEqual(compressed.inputBytes, e.api.state.inputBytes);
  assert.equal(reads, 1, 'source File must not be reread when compression begins');
  e.workers.at(-1).reply(new Uint8Array([4, 5]).buffer); await compression;
  assert.equal(e.api.state.outputFile.size, 2); noWorkerResources(e);
});

// Select a real, memory-backed File through the application. Keep the worker
// response pending so a second selection can race the previous inspection.
async function inspectSmall(e, name, marker) {
  const file = new File([Uint8Array.of(marker)], name, {type: 'video/' + name.split('.').at(-1)});
  const loading = e.api.selectFile(file);
  e.metadata(); await flush();
  const worker = e.workers.at(-1);
  assert.equal(worker.message.payload.outputName, '/inspect.json');
  assert.deepEqual([...new Uint8Array(worker.message.payload.inputBytes)], [marker]);
  return {loading, worker, id: worker.message.id};
}
async function inspectedWebKit(threading = 'single-thread') {
  const e = environment({threading, platform: 'Win32', webkit: true});
  validCore(e);
  const first = await inspectSmall(e, 'start.mp4', 1);
  first.worker.reply(e.inspection(24)); await first.loading;
  return {e, first};
}
for (const threading of ['single-thread', 'multi-thread']) {
  test(threading + ' Windows WebKit avoids another Worker startup on rapid selection and ignores stale replies', async () => {
    const {e, first} = await inspectedWebKit(threading);
    const next = await inspectSmall(e, 'next.webm', 2);
    assert.equal(e.workers.length, 1);
    assert.notEqual(first.id, next.id);
    assert.equal(next.worker.terminated, false);
    next.worker.onmessage({data: {id: first.id, event: 'log', message: 'obsolete'}});
    next.worker.onmessage({data: {id: first.id, ok: true, data: e.inspection(60)}});
    await flush();
    assert.ok(e.api.state.inspecting);
    assert.doesNotMatch(e.el('logBox').textContent, /obsolete/);
    next.worker.reply(e.inspection(30, 2, 768, 432)); await next.loading;
    assert.equal(e.api.state.file.name, 'next.webm');
    assert.equal(e.api.state.source.fps, 30);
    assert.equal(e.api.state.source.width, 768);
    assert.equal(e.api.state.pending.size, 0);
    e.api.clearFile();
    noWorkerResources(e);
  });
}
test('idle inspectors release their script, expire promptly and cannot close a new job', async () => {
  const {e, first} = await inspectedWebKit();
  assert(!first.worker.terminated);
  assert(!e.urls.has(first.worker.url));
  const [expiry] = e.timers.values();
  assert(expiry && expiry.ms > 0 && expiry.ms <= 1000);
  const next = await inspectSmall(e, 'changed.webm', 3);
  expiry.fn();
  assert(!next.worker.terminated);
  next.worker.reply(e.inspection(30)); await next.loading;
  expiry.fn();
  assert(!next.worker.terminated);
  const [current] = e.timers.values();
  current.fn();
  noWorkerResources(e);
});
test('starting compression releases the idle WebKit inspector and keeps the new encoder independent', async () => {
  const {e, first} = await inspectedWebKit();
  assert(!first.worker.terminated);
  const saving = e.api.compress(); await flush();
  const encoder = e.workers.at(-1);
  assert.notEqual(first.worker, encoder);
  assert(first.worker.terminated);
  assert.equal(encoder.message.payload.outputName, '/output.mp4');
  encoder.reply(Uint8Array.of(1, 2, 3).buffer); await saving;
  assert.equal(e.api.state.outputFile.size, 3);
  noWorkerResources(e);
});
test('a failed reused inspection is retired before a fresh retry', async () => {
  const {e, first} = await inspectedWebKit();
  const next = await inspectSmall(e, 'retry.mp4', 4);
  assert.equal(next.worker, first.worker);
  next.worker.onmessage({data: {id: next.id, ok: false, recoverable: true, error: 'early inspection error'}});
  await flush();
  assert(first.worker.terminated);
  const retry = e.workers.at(-1);
  assert.notEqual(retry, first.worker);
  assert.deepEqual([...new Uint8Array(retry.message.payload.inputBytes)], [4]);
  retry.reply(e.inspection(25)); await next.loading;
  assert.equal(e.api.state.source.fps, 25);
  e.api.clearFile(); noWorkerResources(e);
});
test('a replacement during a reused inspection terminates its active Worker', async () => {
  const {e, first} = await inspectedWebKit();
  const middle = await inspectSmall(e, 'aborted.mp4', 5);
  assert.equal(middle.worker, first.worker);
  const last = await inspectSmall(e, 'last.webm', 6);
  assert(middle.worker.terminated);
  assert.notEqual(last.worker, middle.worker);
  middle.worker.reply(e.inspection(60)); last.worker.reply(e.inspection(25));
  await Promise.all([middle.loading, last.loading]);
  assert.equal(e.api.state.source.fps, 25);
  e.api.clearFile(); noWorkerResources(e);
});
test('large WORKERFS inputs never reuse or retain an idle inspector', async () => {
  const {e, first} = await inspectedWebKit();
  assert(!first.worker.terminated);
  const loading = e.api.selectFile(e.fixture('big.mp4', 48 * 1024 * 1024));
  e.metadata(); await flush();
  const worker = e.workers.at(-1);
  assert(first.worker.terminated);
  assert.notEqual(first.worker, worker);
  assert.equal(worker.message.payload.inputBytes, null);
  worker.reply(e.inspection()); await loading;
  noWorkerResources(e);
});

test('large files keep WORKERFS instead of copying their contents', async () => {
  const e = environment();
  const file = { ...e.fixture('large.mp4'), size: 33 * 1024 * 1024,
    arrayBuffer: () => { throw new Error('large input must not be copied'); } };
  e.core.resolve(new Uint8Array([0]));
  const loading = e.api.selectFile(file); e.metadata(); await flush();
  assert.equal(e.workers.at(-1).message.payload.inputFile, file);
  assert.equal(e.workers.at(-1).message.payload.inputBytes, null);
  e.workers.at(-1).reply(e.inspection()); await loading;
  const compress = e.api.compress(); await flush();
  assert.equal(e.workers.at(-1).message.payload.inputFile, file);
  e.workers.at(-1).reply(new Uint8Array([1]).buffer); await compress;
  noWorkerResources(e);
});

test('failed snapshot falls back to WORKERFS without blocking video selection', async () => {
  const e = environment();
  const file = { ...e.fixture('unavailable.mp4'), arrayBuffer: async () => { throw new Error('permission denied'); } };
  e.core.resolve(new Uint8Array([0]));
  const loading = e.api.selectFile(file); e.metadata(); await flush();
  assert.equal(e.api.state.inputBytes, null);
  assert.equal(e.workers.at(-1).message.payload.inputFile, file);
  e.workers.at(-1).reply(e.inspection()); await loading; noWorkerResources(e);
});

test('replacing or clearing a source retires its memory-backed snapshot', async () => {
  const e = environment();
  e.core.resolve(new Uint8Array([0]));
  const first = { ...e.fixture('first.mp4'), arrayBuffer: async () => Uint8Array.from([1]).buffer };
  let loading = e.api.selectFile(first); e.metadata(); await flush();
  e.workers.at(-1).reply(e.inspection()); await loading;
  assert.deepEqual([...new Uint8Array(e.api.state.inputBytes)], [1]);
  const second = { ...e.fixture('second.mp4'), arrayBuffer: async () => Uint8Array.from([2]).buffer };
  loading = e.api.selectFile(second); e.metadata(); await flush();
  assert.deepEqual([...new Uint8Array(e.workers.at(-1).message.payload.inputBytes)], [2]);
  e.workers.at(-1).reply(e.inspection()); await loading;
  e.api.clearFile();
  assert.equal(e.api.state.inputBytes, null); noWorkerResources(e);
});

test('NotReadableError shows a local-file retry hint without losing the technical log', async () => {
  const e = environment(); await e.ready(); e.api.state.language = 'ja';
  const compression = e.api.compress(); await flush();
  e.workers.at(-1).fail("NotReadableError: Failed to execute 'readAsArrayBuffer' on 'FileReaderSync'");
  await compression;
  assert.equal(e.el('progressDetail').textContent, e.api.t('sourceUnreadable'));
  assert(e.el('retryAfterError').hidden && e.el('mobileRetryButton').hidden);
  assert.equal(e.el('toastRegion').children.at(-1).textContent, e.api.t('sourceUnreadable'));
  assert.match(e.el('logBox').textContent, /NotReadableError/);
  assert.equal(e.api.state.processing, false); noWorkerResources(e);
});

test('MEMFS path is implemented in embedded worker without requiring FileReaderSync', () => {
  assert.match(html, /if\(payload\.inputBytes\)\{[\s\S]*?ffmpeg\.FS\.writeFile\(payload\.inputName,new Uint8Array\(payload\.inputBytes\),\{canOwn:true\}\)/);
});


test('compression starts before bitrate inspection finishes on both ST and MT', async () => {
  for (const threading of ['single-thread', 'multi-thread']) {
    const e = environment({ threading }); e.core.resolve(new Uint8Array([0]));
    const selection = e.api.selectFile(e.fixture()); e.metadata(); await flush();
    const inspectionWorker = e.workers.at(-1);
    assert.equal(e.api.state.inspecting, true);
    assert.equal(e.api.state.compressReady, true);
    assert.equal(e.el('bitrateNote').textContent, 'Analyzing…');
    assert.equal(e.el('compressButton').disabled, false, threading + ': estimate-card Compress');
    assert.equal(e.el('mobileCompressButton').disabled, false, threading + ': mobile Compress');

    e.el('bitrateInput').value = '555'; e.el('bitrateInput').dispatch('change');
    const compression = e.api.compress(); await flush();
    const encoder = e.workers.at(-1);
    assert.notEqual(encoder, inspectionWorker);
    assert.equal(inspectionWorker.terminated, true);
    assert.equal(e.api.state.inspecting, false);
    assert.equal(e.api.state.inspectionSkipped, true);
    assert.equal(e.el('bitrateNote').textContent, 'Not measured');
    assert.equal(e.el('compressButton').disabled, true);
    assert.equal(e.el('mobileCompressButton').disabled, true);
    const args = Array.from(encoder.message.payload.args);
    assert.equal(args[args.indexOf('--video-bitrate') + 1], '555');
    assert.equal(encoder.message.payload.threading, threading);

    // A late inspection reply must not overwrite the chosen encoding settings.
    inspectionWorker.reply(e.inspection(60, 20, 1920, 1080));
    inspectionWorker.onerror({message:'late inspection failure'});
    await flush();
    assert.equal(e.api.state.source.bitrateMeasured, false);
    assert.equal(e.el('bitrateInput').value, 555);
    assert.equal(e.api.state.processing, true);
    encoder.reply(new Uint8Array([1, 2, 3]).buffer);
    await Promise.all([selection, compression]);
    assert.equal(e.api.state.outputFile.size, 3);
    assert.equal(e.api.state.compressReady, true);
    assert.equal(e.el('compressButton').disabled, false);
    assert.equal(e.el('mobileCompressButton').disabled, false);
    noWorkerResources(e);
  }
});

test('compression is guarded until metadata and the small-file snapshot are ready', async () => {
  const e = environment(), snapshot = deferred();
  const file = { ...e.fixture(), arrayBuffer: () => snapshot.promise };
  e.core.resolve(new Uint8Array([0]));
  const selection = e.api.selectFile(file);
  assert.equal(e.el('compressButton').disabled, true);
  assert.equal(e.el('mobileCompressButton').disabled, true);
  await e.api.compress();
  assert.equal(e.workers.length, 0, 'must not encode before metadata is ready');
  e.metadata(); await flush();
  assert.equal(e.api.state.compressReady, false);
  await e.api.compress();
  assert.equal(e.workers.length, 0, 'must not encode before input snapshot settles');
  snapshot.resolve(Uint8Array.from([7, 8, 9]).buffer); await flush();
  const inspectionWorker = e.workers.at(-1);
  assert.equal(e.el('compressButton').disabled, false);
  assert.equal(e.el('mobileCompressButton').disabled, false);
  assert.deepEqual([...new Uint8Array(inspectionWorker.message.payload.inputBytes)], [7, 8, 9]);
  const compression = e.api.compress(); await flush();
  assert.equal(inspectionWorker.terminated, true);
  assert.deepEqual([...new Uint8Array(e.workers.at(-1).message.payload.inputBytes)], [7, 8, 9]);
  e.workers.at(-1).reply(new Uint8Array([4]).buffer);
  await Promise.all([selection, compression]);
  noWorkerResources(e);
});

test('Cancel after skipping inspection restores both Compress actions for retry', async () => {
  const e = environment(); e.core.resolve(new Uint8Array([0]));
  const selection = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  const inspectionWorker = e.workers.at(-1);
  const firstCompression = e.api.compress(); await flush();
  const cancelledEncoder = e.workers.at(-1);
  assert.equal(inspectionWorker.terminated, true);
  e.api.cancel(); await Promise.all([selection, firstCompression]);
  assert.equal(cancelledEncoder.terminated, true);
  assert.equal(e.api.state.processing, false);
  assert.equal(e.api.state.inspecting, false);
  assert.equal(e.el('compressButton').disabled, false);
  assert.equal(e.el('mobileCompressButton').disabled, false);
  const retry = e.api.compress(); await flush();
  e.workers.at(-1).reply(new Uint8Array([2]).buffer); await retry;
  assert.equal(e.api.state.outputFile.size, 1);
  noWorkerResources(e);
});

test('starting compression during frame-rate fallback retires its callbacks', async () => {
  const e = environment(), callbacks = frameFallback(e);
  const { loading } = await failedInspection(e);
  assert.equal(e.api.state.inspecting, true);
  assert.equal(e.el('compressButton').disabled, false);
  const compression = e.api.compress(); await flush();
  assert.equal(callbacks.size, 0);
  assert.equal(e.api.state.inspecting, false);
  assert.equal(e.el('bitrateNote').textContent, 'Not measured');
  e.workers.at(-1).reply(new Uint8Array([1]).buffer);
  await Promise.all([loading, compression]);
  assert.equal(e.api.state.outputFile.size, 1);
  noWorkerResources(e);
});

test('normal completed inspection still applies measured bitrate recommendations', async () => {
  const e = environment(); await e.ready();
  assert.equal(e.api.state.inspecting, false);
  assert.equal(e.api.state.compressReady, true);
  assert.equal(e.api.state.inspectionSkipped, false);
  assert.equal(e.api.state.source.bitrateMeasured, true);
  assert.equal(e.el('bitrateNote').textContent, 'Measured');
  assert.equal(e.el('compressButton').disabled, false);
  assert.equal(e.el('mobileCompressButton').disabled, false);
  e.api.clearFile();
  assert.equal(e.api.state.compressReady, false);
  assert.equal(e.api.state.inspectionSkipped, false);
  assert.equal(e.el('compressButton').disabled, true);
  assert.equal(e.el('mobileCompressButton').disabled, true);
  noWorkerResources(e);
});

test('a cancelled or failed retry keeps the last download, until a new encode succeeds', async () => {
  const e = environment();
  await finishOutput(e);
  const file = e.api.state.outputFile;
  const url = e.api.state.outputUrl;
  e.el('downloadButton').click();
  for (const action of ['cancel', 'fail']) {
    const saved = e.context.document.body.children.at(-1).href;
    const job = e.api.compress();
    await flush();
    advanceTime(e, 31000);
    if (action === 'cancel') e.api.cancel();
    else e.workers.at(-1).fail('encode diagnostic');
    await job;
    assert.equal(e.api.state.outputFile, file);
    assert.equal(e.el('resultPreview').src, url);
    assert.ok(e.urls.has(url));
    assert.equal(e.urls.get(saved), file);
    assert.equal(e.el('mobilePrimaryLabel').textContent, 'Save');
    e.el('mobileCompressButton').click();
    assert.equal(e.el('toastRegion').children.at(-1).textContent, e.api.t('downloadRequested'));
  }
  const next = e.api.compress();
  await flush();
  e.workers.at(-1).reply(new Uint8Array([8]).buffer);
  await next;
  assert.equal(e.api.state.outputFile.size, 1);
  assert.equal(e.urls.has(url), false);
});

test('manual resolution, bitrate and FPS survive metadata and stream inspection', async () => {
  const e = environment();
  e.core.resolve(new Uint8Array([0]));
  const selection = e.api.selectFile(e.fixture());
  for (const [id, value] of [['resolutionSelect', '640'], ['fpsSelect', '24'], ['bitrateInput', '400']]) {
    e.el(id).value = value;
    e.el(id).dispatch('change');
  }
  e.metadata(10, 3840, 2160);
  await flush();
  e.workers.at(-1).reply(e.inspection(60, 10, 3840, 2160));
  await selection;
  assert.equal(e.el('resolutionSelect').value, '640');
  assert.equal(e.el('fpsSelect').value, '24');
  assert.equal(e.el('bitrateInput').value, 400);
});

test('reject an empty replacement before losing the current file', async () => {
  const e = environment();
  await finishOutput(e);
  e.api.selectFile(e.fixture('empty.mp4', 0));
  assert.equal(e.api.state.file.name, 'alpha.mp4');
  assert.match(e.el('toastRegion').children.at(-1).textContent, /empty/i);
});

test('failed compression offers recovery and keeps the diagnostic in the log', async () => {
  const e = environment();
  await e.ready();
  const run = e.api.compress();
  await flush();
  e.workers.at(-1).fail('decoder diagnostic');
  await run;
  assert.equal(e.el('progressTitle').textContent, 'Compression failed');
  assert.equal(e.el('cancelButton').hidden, true);
  assert.equal(e.el('chooseAfterError').hidden, false);
  assert.equal(e.el('retryAfterError').hidden, true);
  assert.doesNotMatch(e.el('progressDetail').textContent, /decoder diagnostic/);
  assert.match(e.el('logBox').textContent, /decoder diagnostic/);
  e.api.clearFile();
  assert.equal(e.el('progressCard').classList.contains('is-visible'), false);
});

test('an inspected silent source has no audio budget or editable audio settings', async () => {
  const e = environment();
  e.core.resolve(new Uint8Array([0]));
  const selection = e.api.selectFile(e.fixture());
  e.metadata(); await flush();
  const report = JSON.parse(new TextDecoder().decode(e.inspection()));
  report.audio = null;
  e.workers.at(-1).reply(new TextEncoder().encode(JSON.stringify(report)).buffer);
  await selection;
  assert.equal(e.el('removeAudioHint').textContent, 'No audio track');
  assert.equal(e.el('removeAudio').disabled, true);
  const before = e.el('estimateSize').textContent;
  e.el('removeAudio').checked = true;
  e.el('removeAudio').dispatch('change');
  assert.equal(e.el('estimateSize').textContent, before);
});

test('blocked MT shows an explicit portable link and supported builds hide it', () => {
  const blocked = environment({threading:'multi-thread', isolated:false});
  assert.equal(blocked.el('portableLink').hidden, false);
  assert.match(html, /<a[^>]+id="portableLink"[^>]+href=/);
  assert.equal(environment().el('portableLink').hidden, true);
  for (const [pathname, expected] of [
    ['/tool/mt/', '../'], ['/tool/mt/index.html', '../'],
    ['/dir/video-compressor.mt.html', 'video-compressor.html'],
    ['/dir/index.mt.self-extract.html', 'index.self-extract.html']
  ]) {
    const e = environment({threading:'multi-thread', isolated:false, pathname});
    assert.equal(e.el('portableLink').href, expected);
  }
});

test('target MB budgets for audio, handles unachievable limits and compares actual bytes', async () => {
  const e = environment();
  await e.ready();
  function setTarget(value) {
    e.el('targetSizeInput').value = value;
    e.el('targetSizeInput').dispatch('input');
  }
  setTarget('0.5');
  assert.equal(e.el('bitrateInput').value, 290);
  e.el('removeAudio').checked = true;
  e.el('removeAudio').dispatch('change');
  assert.equal(e.el('bitrateInput').value, 386);
  setTarget('0.001');
  assert.equal(e.el('compressButton').disabled, true);
  setTarget('0.5');
  const run = e.api.compress();
  await flush();
  assert.ok(e.workers.at(-1).message.payload.args.includes('386'));
  e.workers.at(-1).reply(new Uint8Array(500100).buffer);
  await run;
  assert.match(e.el('resultTarget').textContent, /100 B over/);
  const comparison = e.el('resultTarget').textContent;
  setTarget('25');
  assert.equal(e.el('resultTarget').textContent, comparison);
  setTarget('');
  assert.equal(e.el('bitrateInput').disabled, false);
});

test('preview switches between original and compressed files and resets with a new source', async () => {
  const e = environment();
  await finishOutput(e);
  assert.equal(e.el('sourceView').hidden, true);
  assert.equal(e.el('resultToggle').getAttribute('aria-pressed'), 'true');
  e.el('sourceToggle').click();
  assert.equal(e.el('sourceView').hidden, false);
  assert.equal(e.el('resultCard').hidden, true);
  assert.ok(e.api.state.outputFile);
  e.el('resultToggle').click();
  assert.equal(e.el('resultCard').hidden, false);
  e.api.clearFile();
  assert.equal(e.el('sourceView').hidden, false);
  assert.equal(e.el('resultToggle').disabled, true);
});

test('a native video error explains the unavailable preview without losing the output', async () => {
  const e = environment();
  await finishOutput(e);
  const {outputUrl, outputBlob} = e.api.state;
  for (const [id, note] of [['sourcePreview', 'sourcePreviewNote'], ['resultPreview', 'resultPreviewNote']]) {
    const video = e.el(id);
    video.error = {code: 4};
    video.dispatch('error');
    assert.equal(video.hidden, true);
    assert.equal(e.el(note).hidden, false);
    video.error = null;
    video.dispatch('loadeddata');
    assert.equal(video.hidden, false);
    assert.equal(e.el(note).hidden, true);
  }
  const v = e.el('resultPreview');
  v.error = {code: 3};
  v.dispatch('error');
  assert.equal(e.api.state.outputUrl, outputUrl);
  assert.equal(e.api.state.outputBlob, outputBlob);
  assert.equal(e.el('downloadButton').disabled, false);
  e.api.clearFile();
  v.dispatch('error'); // stale after removal
  assert.equal(e.el('resultPreviewNote').hidden, true);
  assert.equal(v.hidden, false);
});

async function preparePreview({size = 3 * 1024 ** 2, platform = 'Linux x86_64', webkit = true, codec = 'h264'} = {}) {
  const e = environment({platform, webkit});
  e.reads = [];
  e.context.FileReader = class {
    readAsDataURL(blob) { this.blob = blob; e.reads.push(this); }
    abort() { this.aborted = true; this.onabort?.(); }
    finish() { this.result = 'data:video/mp4;base64,AA=='; this.onload?.(); }
  };
  await e.ready();
  e.el('codecSelect').value = codec;
  const compression = e.api.compress();
  await flush();
  e.workers.at(-1).reply(new ArrayBuffer(size));
  await compression;
  return e;
}

test('Linux WebKit can use a bounded MP4 preview independently of download and share', async () => {
  const e = await preparePreview();
  const {outputBlob, outputFile, outputUrl} = e.api.state;
  assert.equal(e.reads.length, 1);
  assert.equal(e.reads[0].blob, outputBlob);
  assert.equal(e.el('downloadButton').disabled, false);
  e.reads[0].finish();
  assert.equal(e.el('resultPreview').src, e.reads[0].result);
  assert.equal(e.api.state.outputUrl, outputUrl);
  assert.equal(e.api.state.outputFile, outputFile);
  assert.equal(e.urls.get(outputUrl), outputBlob);
  const video = e.el('resultPreview');
  video.error = {code: 4};
  video.dispatch('error');
  assert.equal(video.src, outputUrl);
  assert.equal(video.hidden, false);
  video.dispatch('error');
  assert.equal(video.hidden, true);
  assert.equal(e.reads.length, 1);
  e.api.clearFile();
  assert.equal(e.el('resultPreview').src, '');
});

test('clearing the result retires the preview reader and a late callback cannot restore it', async () => {
  const e = await preparePreview(), reader = e.reads[0];
  assert.ok(reader);
  const stale = reader.onload;
  e.api.clearFile();
  assert.ok(reader.aborted);
  reader.result = 'data:video/mp4;base64,AA==';
  stale();
  assert.equal(e.el('resultPreview').src, '');
  assert.equal(e.api.state.outputFile, null);
});

test('fall back to the object URL on preview reader failure and limit extra copies', async () => {
  const e = await preparePreview({size: 2 * 1024 ** 2});
  assert.equal(e.reads.length, 1);
  e.reads[0].onerror();
  assert.equal(e.el('resultPreview').src, e.api.state.outputUrl);
  for (const options of [{size: 1024}, {size: 16 * 1024 ** 2 + 1}, {codec: 'vp9'},
    {platform: 'Win32'}, {platform: 'MacIntel'}, {platform: 'iPhone'}, {webkit: false}]) {
    const other = await preparePreview(options);
    assert.equal(other.reads.length, 0, JSON.stringify(options));
    assert.equal(other.el('resultPreview').src, other.api.state.outputUrl);
  }
});

test('opening detailed settings works from the mobile dock and the result', async () => {
  const e = environment();
  e.el('mobileSettingsButton').click();
  assert.equal(e.el('settingsDetails').open, true);
  e.el('settingsDetails').open = false;
  await finishOutput(e);
  e.el('editSettingsButton').click();
  assert.equal(e.el('settingsDetails').open, true);
  assert.equal(e.el('resolutionSelect').focused, true);
});

test('the native file picker accepts the same video again after a read failure', async () => {
  const e = environment();
  const input = e.el('fileInput');
  const file = e.fixture();
  function chooseFile() {
    if (input.value === file.name) return;
    input.files = [file];
    input.value = file.name;
    input.dispatch('change');
  }
  e.core.resolve(new Uint8Array([0]));
  chooseFile();
  e.metadata(); await flush();
  e.workers.at(-1).reply(e.inspection()); await flush();
  const run = e.api.compress(); await flush();
  e.workers.at(-1).fail('NotReadableError'); await run;
  const generation = e.api.state.fileGeneration;
  e.el('chooseAfterError').click();
  chooseFile();
  assert.equal(e.api.state.fileGeneration, generation + 1);
  assert.equal(e.el('progressCard').classList.contains('is-visible'), false);
  e.api.clearFile();
});

test('replacement clears old source estimates and automatic FPS before early compression', async () => {
  const e = environment();
  e.core.resolve(new Uint8Array([0]));
  const first = e.api.selectFile(e.fixture());
  e.metadata(); await flush();
  const report = JSON.parse(new TextDecoder().decode(e.inspection(60)));
  report.audio = null;
  e.workers.at(-1).reply(new TextEncoder().encode(JSON.stringify(report)).buffer);
  await first;
  assert.equal(e.el('fpsSelect').value, '30');
  assert.equal(e.el('removeAudio').disabled, true);
  const second = e.api.selectFile(e.fixture('second.mp4', 400000));
  assert.equal(e.el('originalBarSize').textContent, '400 KB');
  assert.equal(e.el('estimateSize').textContent, '—');
  assert.equal(e.el('removeAudio').disabled, false);
  e.metadata(2); await flush();
  const run = e.api.compress(); await flush();
  const args = Array.from(e.workers.at(-1).message.payload.args);
  assert.equal(args[args.indexOf('--fps') + 1], '0');
  e.api.cancel(); await Promise.all([second, run]);
});

async function runThrowingWorker(e, fault, duringInit = false) {
  const job = e.workers.at(-1);
  const replies = [];
  const self = { postMessage: msg => replies.push(msg) };
  vm.runInNewContext(await e.urls.get(job.url).text(), {
    self, Blob, WebAssembly, crossOriginIsolated: true, SharedArrayBuffer,
    createFFmpegCore: () => {
      if (duringInit) throw fault;
      return { FS: { mkdirTree() {}, writeFile() {} }, callMain() { throw fault; } };
    }
  });
  const payload = { ...job.message.payload, inputBytes: new ArrayBuffer(4) };
  await self.onmessage({data: { id: job.message.id, payload }});
  assert.equal(replies.length, 1);
  assert.equal(replies[0].ok, false);
  job.onmessage({data:replies[0]});
  await flush();
  return replies[0];
}
function validCore(e) {
  e.core.resolve(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
}
function unreachableTrap() {
  const err = new WebAssembly.RuntimeError('Unreachable code should not be executed');
  // WebKit does not include the message in Error.stack.
  err.stack = 'task@wasm-function[100]';
  return err;
}

for (const threading of ['multi-thread','single-thread']) {
  test(`${threading} retries a failed Wasm initialization before handing input to the inspector`, async () => {
    const e = environment({threading});
    validCore(e);
    const loading = e.api.selectFile(e.fixture('new.webm')); e.metadata(); await flush();
    const original = e.workers[0];
    await runThrowingWorker(e, new WebAssembly.RuntimeError('Out of bounds memory access'), true);
    assert.equal(e.workers.length, 2);
    const retry = e.workers[1];
    assert.ok(original.terminated);
    assert.equal(retry.message.payload.threading, 'single-thread');
    assert.deepEqual(retry.message.payload.args, original.message.payload.args);
    retry.reply(e.inspection(24,2,96,160));
    await loading;
    assert.equal(e.api.state.source.fps, 24);
    assert.equal(e.api.state.source.bitrate, 1800);
    assert.equal(e.api.state.processing, false);
    noWorkerResources(e);
  });
}
// Read the video track only. These tests use the repository's timing samples
// and a short synthetic WebM packet table, without running a media decoder.
function timingSample(name) {
  return fs.readFileSync(path.join(__dirname, 'timing-fixtures', 'timing-' + name + '.mp4'));
}
function packetSample(laced = false, times = null, options = {}) {
  const element = (hex, ...parts) => {
    const body = Buffer.concat(parts.map(p => Buffer.from(p)));
    const size = body.length < 127 ? [128+body.length] : [64+(body.length>>8),body.length&255];
    return Buffer.concat([Buffer.from(hex, 'hex'), Buffer.from(size), body]);
  };
  const track = element('ae', element('d7',[1]), element('83',[1]), element('86','V_VP9'),
    options.offset ? element('537f',[1]) : [],
    times ? [] : element('23e383',[2,98,90,0]), element('e0',element('b0',[64]),element('ba',[48])));
  const extra = options.duplicate ? element('ae',element('d7',[1]),element('83',[2])) : [];
  const block = ts => element('a3', [129,ts>>8,ts&255,laced?130:options.invisible?136:128],new Uint8Array(10));
  const cluster = element('1f43b675',element('e7',[0]),...(times||[0,40]).map(block));
  return Buffer.concat([element('1a45dfa3',element('4282','webm')),
    element('18538067',element('1549a966',element('2ad7b1',[15,66,64])),element('1654ae6b',track,extra),cluster)]);
}
function linuxReader(opts = {}) {
  const e = environment({threading:'single-thread', platform:'Linux x86_64', webkit:true, ...opts});
  validCore(e);
  return e;
}
for (const threading of ['single-thread','multi-thread']) {
  test('Linux WebKit reads a native-confirmed WebM locally before starting the ' + threading + ' encoder', async () => {
    const e = linuxReader({threading});
    const data = packetSample();
    const load = e.api.selectFile(new File([data], 'clip.webm', {type:'video/webm'}));
    e.metadata(0.088,64,48); await flush();
    assert.equal(e.workers.length,0,'no inspection Worker for a matching WebM');
    await load;
    const s = e.api.state.source;
    assert.deepEqual([s.duration,s.width,s.height,s.fps,s.bitrate,s.hasAudio],[0.08,64,48,25,2,false]);
    assert.equal(s.bitrateMeasured,true);
    assert.equal(e.el('compressButton').disabled,false);
    const encoding = e.api.compress(); await flush();
    assert.equal(e.workers.length,1);
    const payload = e.workers[0].message.payload;
    assert.equal(payload.threading,'single-thread');
    assert.deepEqual(Buffer.from(payload.inputBytes),data);
    assert.ok(!payload.args.includes('--inspect-output'));
    e.api.cancel(); await encoding;
    noWorkerResources(e);
  });
}
test('a WebM replacement in Linux WebKit retires the previous reader and measures regular timestamps', async () => {
  const e = linuxReader({platform:'Linux aarch64'});
  const first = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  const previous = e.workers[0];
  const times = Array.from({length:31},(_,i)=>Math.round(i*1000/30));
  const file = new File([packetSample(false,times)], 'next.webm', {type:'video/webm'});
  const next = e.api.selectFile(file); e.metadata(31/30,64,48); await flush();
  assert.equal(e.workers.length,1);
  assert.equal(previous.terminated,true);
  previous.reply(e.inspection(60));
  await Promise.all([first,next]);
  assert.equal(e.api.state.file,file);
  assert.ok(Math.abs(e.api.state.source.fps-30)<1e-8);
  assert.equal(e.api.state.source.bitrateMeasured,true);
  e.api.clearFile();
  noWorkerResources(e);
});
for (const [kind,data,metadata,opts] of [
  ['no preview',packetSample(),null],
  ['unknown duration',packetSample(),[Infinity,64,48]],
  ['an unmatched duration',packetSample(),[1,64,48]],
  ['an unmatched frame size',packetSample(),[0.08,48,64]],
  ['laced video blocks',packetSample(true),[0.08,64,48]],
  ['invisible video frames',packetSample(false,null,{invisible:true}),[0.08,64,48]],
  ['a track offset',packetSample(false,null,{offset:true}),[0.08,64,48]],
  ['ambiguous track numbers',packetSample(false,null,{duplicate:true}),[0.08,64,48]],
  ['a partial segment',packetSample().subarray(0,-1),[0.08,64,48]],
  ['an MP4 with a WebM extension',timingSample('cfr'),[3,64,48]],
  ['another Linux engine',packetSample(),[0.08,64,48],{webkit:false}],
  ['Windows WebKit',packetSample(),[0.08,64,48],{platform:'Win32'}],
  ['Apple WebKit',packetSample(),[0.08,64,48],{platform:'MacIntel'}]
]) test('keep the full inspection path for ' + kind, async () => {
  const e = linuxReader(opts);
  const load = e.api.selectFile(new File([data], 'clip.webm', {type:'video/webm'}));
  if (metadata) e.metadata(...metadata);
  else e.el('sourcePreview').dispatch('error');
  await flush();
  assert.equal(e.workers.length,1);
  const worker = e.workers[0];
  assert.ok(worker.message.payload.args.includes('--inspect-output'));
  worker.reply(e.inspection(24));
  await load;
  assert.equal(e.api.state.source.fps,24);
  e.api.clearFile();
  noWorkerResources(e);
});
async function interruptedRead(data, name = 'test.mp4', opts = {}) {
  const e = environment({threading:'single-thread', platform:'Win32', webkit:true, ...opts});
  validCore(e);
  const file = new File([data], name, {type:name.endsWith('webm')?'video/webm':'video/mp4'});
  const loading = e.api.selectFile(file);
  e.el('sourcePreview').dispatch('error');
  await flush();
  if (opts.userRate) { e.el('bitrateInput').value = '700'; e.el('bitrateInput').dispatch('change'); }
  await runThrowingWorker(e, opts.webkit===false ? inspectionTrap() : new WebAssembly.RuntimeError('Aborted(). First reader'));
  assert.equal(e.workers.length, 2);
  if (opts.late) e.context.performance.now = () => 11001;
  if (opts.clear) {
    const last = e.workers.at(-1);
    e.api.clearFile();
    last.onmessage({data:{id:last.message.id,ok:false,recoverable:true,error:'late message'}});
  } else await runThrowingWorker(e, opts.fault || inspectionTrap());
  await loading;
  assert.equal(e.workers.length, 2, 'never start a third reader');
  noWorkerResources(e);
  assert.equal(e.api.state.outputFile, null);
  return e;
}
for (const [name, seconds, fps, kbps, rotation, audio] of [
  ['audio-rotated',2,24,291,90,true], ['cfr',3,24,8,0,false],
  ['single',0.1,10,96,0,false], ['vfr',0.573,6/0.573,19,0,false]
]) test('two interrupted WebKit inspections can read MP4 ' + name + ' from its packet tables', async () => {
  const original = timingSample(name);
  const e = await interruptedRead(original);
  const s = e.api.state.source;
  assert.equal(s.bitrateMeasured, true);
  assert.equal(Math.round(s.bitrate), kbps);
  assert.equal(s.duration, seconds); assert(Math.abs(s.fps-fps) < 0.0001);
  assert.equal(s.rotation, rotation);
  assert.equal(s.hasAudio, audio);
  assert.deepEqual([s.width, s.height], rotation ? [96,160] : [64,48]);
  assert.deepEqual(Buffer.from(e.api.state.inputBytes), original);
  assert.match(e.el('logBox').textContent,/First reader[\s\S]*Out of bounds[\s\S]*packet tables/);
  assert.equal(e.api.state.compressReady, true);
});
test('two interruptions can read the WebM video blocks and default frame interval', async () => {
  const e = await interruptedRead(packetSample(), 'test.webm',{threading:'multi-thread'});
  const s = e.api.state.source;
  assert.equal(s.bitrateMeasured,true);
  assert.deepEqual([s.duration,s.width,s.height,s.fps,s.bitrate,s.hasAudio],[0.08,64,48,25,2,false]);
});
test('recover a uniform packet cadence when the exported WebM omits DefaultDuration', async () => {
  const times = Array.from({length:31},(_,i)=>Math.round(i*1000/30));
  const e = await interruptedRead(packetSample(false,times),'exported.webm');
  const s = e.api.state.source;
  assert.equal(s.bitrateMeasured,true);
  assert(Math.abs(s.duration-31/30)<0.0001);
  assert(Math.abs(s.fps-30)<0.0001);
  assert(Math.abs(s.bitrate-2.4)<0.0001);
});
test('reading the snapshot preserves a manual rate and the selected bytes for compression', async () => {
  const data = timingSample('audio-rotated');
  const e = await interruptedRead(data,'test.mp4',{userRate:true,threading:'multi-thread'});
  assert.equal(e.api.state.source.fps,24);
  assert.equal(+e.el('bitrateInput').value,700);
  const run = e.api.compress(); await flush();
  const encoder = e.workers.at(-1);
  assert.equal(encoder.message.payload.threading,'single-thread');
  assert.deepEqual(Buffer.from(encoder.message.payload.inputBytes),data);
  e.api.cancel(); await run;
  noWorkerResources(e);
});
for (const [kind, data, opts] of [
  ['a late second interruption', timingSample('cfr'),{late:true}],
  ['a retired selection', timingSample('cfr'),{clear:true}],
  ['an ordinary decoder failure', timingSample('cfr'),{fault:new Error('Invalid input data')}],
  ['another browser', timingSample('cfr'),{webkit:false}],
  ['incomplete MP4 data', timingSample('audio-rotated').subarray(0,128),{}],
  ['a WebM block with lacing', packetSample(true),{}],
  ['irregular WebM timing', packetSample(false,[0,33,67,100,180,220,260,280,330,360,400,450]),{}],
  ['no WebM timing reference', packetSample(false,[0,33]),{}],
  ['an incomplete WebM segment', packetSample().subarray(0,-2),{}]
]) test('packet table recovery leaves bitrate unknown for ' + kind, async () => {
  const e = await interruptedRead(data,'test.mp4',opts);
  assert(!e.api.state.source.bitrateMeasured && !Number.isFinite(e.api.state.source.bitrate));
  assert.doesNotMatch(e.el('logBox').textContent,/packet tables/);
});

function inspectionTrap() {
  return new WebAssembly.RuntimeError("Out of bounds memory access (evaluating 'entryFunction(argc,argv)')");
}
function nullReferenceTrap() {
  return new WebAssembly.RuntimeError("access to a null reference (evaluating 'entryFunction(argc,argv)')");
}
for (const platform of ['Linux x86_64','Win32']) {
  for (const threading of ['single-thread','multi-thread']) {
    test(`${platform} WebKit ${threading} recovers an interrupted scan and an independent encode`, async () => {
      const e = environment({threading, platform, webkit:true});
      validCore(e);
      const {loading, worker} = await inspectSmall(e, 'selected.mp4', 7);
      await runThrowingWorker(e, platform === 'Win32' ? new WebAssembly.RuntimeError('Aborted()') : nullReferenceTrap());
      assert.equal(e.workers.length, 2, 'retry the scan');
      assert(worker.terminated);
      e.workers.at(-1).reply(e.inspection(24,2,96,160));
      await loading;
      assert.equal(e.api.state.source.bitrate, 1800);
      const run = e.api.compress(); await flush();
      const original = e.workers.at(-1);
      await runThrowingWorker(e, inspectionTrap());
      assert.equal(e.workers.length, 4, 'retry the encode independently');
      const retry = e.workers.at(-1);
      assert(original.terminated);
      assert.equal(retry.message.payload.threading, 'single-thread');
      assert.deepEqual(retry.message.payload.args, original.message.payload.args);
      assert.deepEqual([...new Uint8Array(retry.message.payload.inputBytes)], [7]);
      assert.notEqual(retry.message.payload.inputBytes, original.message.payload.inputBytes);
      assert.match(e.el('progressTitle').textContent, /retry/i);
      original.reply(Uint8Array.of(9).buffer);
      assert.equal(e.api.state.outputFile, null);
      retry.reply(Uint8Array.of(2,3,4).buffer);
      await run;
      assert.equal(e.api.state.outputFile.size, 3);
      noWorkerResources(e);
    });
  }
}
for (const [reason, platform, fault] of [
  ['another port','MacIntel',nullReferenceTrap()],
  ['ordinary error','Linux x86_64',new Error('access to a null reference')],
  ['late interruption','Linux x86_64',nullReferenceTrap()]
]) test('do not retry a scan reporting a null reference for ' + reason, async () => {
  const e = environment({threading:'single-thread', platform, webkit:true});
  validCore(e);
  const loading = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  if (reason === 'late interruption') e.context.performance.now = () => 11001;
  await runThrowingWorker(e, fault);
  assert.equal(e.workers.length, 1);
  await loading;
  assert.equal(e.api.state.source.bitrateMeasured, false);
  noWorkerResources(e);
});
for (const threading of ['single-thread','multi-thread']) {
  test(threading + ' retries a WebKit Wasm abort during packet inspection with fresh input', async () => {
    const e = environment({threading, platform:'Win32', webkit:true});
    validCore(e);
    const {loading, worker} = await inspectSmall(e, 'selected.mp4', 7);
    const result = await runThrowingWorker(e, new WebAssembly.RuntimeError('Aborted(). Build with -sASSERTIONS for more info.'));
    assert.equal(result.recoverable, true);
    assert(worker.terminated);
    assert.equal(e.workers.length, 2);
    const retry = e.workers.at(-1);
    assert.notEqual(retry.message.payload.inputBytes, worker.message.payload.inputBytes);
    assert.deepEqual([...new Uint8Array(retry.message.payload.inputBytes)], [7]);
    retry.reply(e.inspection(24,2,96,160)); await loading;
    assert.equal(e.api.state.source.bitrate, 1800);
    assert.equal(e.api.state.source.fps, 24);
    e.api.clearFile(); noWorkerResources(e);
  });
  test(threading + ' Linux WebKit recovers from an early standard encoder interruption', async () => {
    const e = environment({threading, platform:'Linux x86_64', webkit:true});
    validCore(e); await e.ready();
    const run = e.api.compress(); await flush();
    const original = e.workers.at(-1);
    const result = await runThrowingWorker(e, unreachableTrap());
    assert.equal(result.recoverable, true);
    assert(original.terminated);
    assert.equal(e.workers.length, 3);
    const retry = e.workers.at(-1);
    assert.equal(retry.message.payload.threading, 'single-thread');
    assert.deepEqual(retry.message.payload.args, original.message.payload.args);
    assert.equal(retry.message.payload.inputFile, original.message.payload.inputFile);
    assert.match(e.el('progressTitle').textContent, /retry/i);
    original.reply(Uint8Array.of(9).buffer);
    assert.equal(e.api.state.outputFile, null);
    retry.reply(Uint8Array.of(2,3,4).buffer);
    await run;
    assert.equal(e.api.state.outputFile.size, 3);
    noWorkerResources(e);
  });
}
for (const action of ['cancel','second fault']) {
  test('standard WebKit retry ends without a partial file on ' + action, async () => {
    const e = environment({threading:'single-thread', platform:'Linux x86_64', webkit:true});
    validCore(e); await e.ready();
    const run = e.api.compress(); await flush();
    await runThrowingWorker(e, unreachableTrap());
    assert.equal(e.workers.length, 3);
    const retry = e.workers.at(-1);
    if (action === 'cancel') { e.api.cancel(); retry.reply(Uint8Array.of(1).buffer); }
    else await runThrowingWorker(e, unreachableTrap());
    await run;
    assert.equal(e.workers.length, 3);
    assert.equal(e.api.state.processing, false);
    assert.equal(e.api.state.outputFile, null);
    assert.equal(e.el('progressCard').classList.contains('has-error'), action === 'second fault');
    noWorkerResources(e);
  });
}
for (const [kind, fault] of [
  ['late interruption', unreachableTrap()],
  ['matching text', new Error('Unreachable code should not be executed')],
  ['memory error wording only', new Error('Out of bounds memory access')],
  ['other Wasm failure', new WebAssembly.RuntimeError('unrelated error')],
  ['invalid media', new Error('Invalid data found when processing input')]
]) test('standard WebKit encoder does not restart on ' + kind, async () => {
  const e = environment({threading:'single-thread', platform:'Linux x86_64', webkit:true});
  validCore(e); await e.ready();
  const run = e.api.compress(); await flush();
  if (kind === 'late interruption') e.context.performance.now = () => 11001;
  await runThrowingWorker(e, fault);
  assert.equal(e.workers.length, 2);
  await run;
  assert.equal(e.el('retryAfterError').hidden, kind !== 'late interruption');
  assert.equal(e.el('mobileRetryButton').hidden, kind !== 'late interruption');
  assert.equal(e.api.state.outputFile, null);
  noWorkerResources(e);
});
for (const [kind, platform, fault] of [
  ['plain error', 'Win32', new Error('Aborted(). Build with -sASSERTIONS for more info.')],
  ['other platform', 'MacIntel', new WebAssembly.RuntimeError('Aborted()')]
]) test('no inspection retry after an abort on ' + kind, async () => {
  const e = environment({threading:'single-thread', platform, webkit:true});
  validCore(e);
  const loading = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  await runThrowingWorker(e, fault);
  assert.equal(e.workers.length, 1);
  await loading; noWorkerResources(e);
});
for (const threading of ['single-thread','multi-thread']) {
  test(`${threading} restarts an interrupted packet inspection in a clean worker`, async () => {
    const e = environment({threading});
    validCore(e);
    const load = e.api.selectFile(e.fixture('next.mp4')); e.metadata(); await flush();
    const first = e.workers.at(-1);
    const reply = await runThrowingWorker(e, inspectionTrap());
    assert.equal(reply.recoverable, true);
    assert.equal(e.workers.length, 2);
    const retry = e.workers.at(-1);
    assert.notEqual(first, retry);
    assert.ok(first.terminated);
    assert.equal(retry.message.payload.threading, 'single-thread');
    assert.deepEqual(retry.message.payload.args, first.message.payload.args);
    assert.ok(retry.message.payload.args.includes('--inspect-output'));
    retry.reply(e.inspection(24,2,96,160));
    await load;
    assert.equal(e.api.state.source.fps, 24);
    assert.equal(e.api.state.source.bitrate, 1800);
    noWorkerResources(e);
  });
}
test('clearing an inspection retry prevents stale packet metadata', async () => {
  const e = environment({threading:'single-thread'});
  validCore(e);
  const load = e.api.selectFile(e.fixture('old.mp4')); e.metadata(); await flush();
  await runThrowingWorker(e, inspectionTrap());
  assert.equal(e.workers.length, 2);
  const retry = e.workers.at(-1);
  e.api.clearFile(); retry.reply(e.inspection()); await load;
  assert.equal(e.api.state.file, null);
  assert(Number.isNaN(e.api.state.source.bitrate));
  assert.ok(retry.terminated);
  noWorkerResources(e);
});
for (const [kind,fault] of [
  ['lookalike',new Error('Out of bounds memory access')],
  ['unrelated trap',new WebAssembly.RuntimeError('unrelated error')],
  ['late',inspectionTrap()],
  ['second failure',inspectionTrap()]
]) test(`ends inspection after ${kind} without another attempt`, async () => {
  const e = environment({threading:'single-thread'});
  validCore(e);
  const load = e.api.selectFile(e.fixture('test.mp4')); e.metadata(); await flush();
  if (kind === 'late') e.context.performance.now = () => 11001;
  if (kind === 'second failure') {
    await runThrowingWorker(e, inspectionTrap());
    assert.equal(e.workers.length, 2);
  }
  await runThrowingWorker(e, fault);
  assert.equal(e.workers.length, kind === 'second failure' ? 2 : 1);
  await load;
  assert.equal(e.api.state.inspecting, false);
  noWorkerResources(e);
});

test('clearing a file during the retry prevents stale metadata and a third inspection', async () => {
  const e = environment({threading:'multi-thread'});
  validCore(e);
  const loading = e.api.selectFile(e.fixture()); e.metadata(); await flush();
  await runThrowingWorker(e, new WebAssembly.RuntimeError('Out of bounds memory access'), true);
  assert.equal(e.workers.length, 2);
  const retry = e.workers.at(-1);
  e.api.clearFile(); retry.reply(e.inspection()); await loading;
  assert.equal(e.api.state.file, null);
  assert(Number.isNaN(e.api.state.source.bitrate));
  assert.equal(e.workers.length, 2);
  noWorkerResources(e);
});
test('a late VP9 interruption keeps Save and accepts new settings on manual retry', async () => {
  const e = environment({threading:'multi-thread'});
  validCore(e); await finishOutput(e);
  const source = e.api.state.file, kept = e.api.state.outputFile;
  e.el('codecSelect').value = 'vp9'; e.el('codecSelect').dispatch('change');
  const start = e.workers.length;
  const run = e.api.compress(); await flush();
  advanceTime(e, 10001);
  await runThrowingWorker(e, unreachableTrap());
  await run;
  assert.equal(e.workers.length, start + 1, 'no automatic restart after 10 seconds');
  assert.equal(e.api.state.failureKey, 'interrupted');
  const retry = e.el('mobileRetryButton'), save = e.el('mobileCompressButton');
  assert(!retry.hidden && !retry.disabled && !e.el('retryAfterError').hidden);
  assert(!save.hidden && !save.disabled);
  assert.equal(e.el('mobilePrimaryLabel').textContent, 'Save previous');
  e.el('languageButton').click();
  assert.equal(e.el('mobilePrimaryLabel').textContent, '前回を保存');
  e.el('targetSizeInput').value = '0.001'; e.el('targetSizeInput').dispatch('input');
  assert(retry.disabled && e.el('retryAfterError').disabled);
  assert(!save.disabled);
  save.click();
  assert.equal(e.urls.get(e.context.document.body.children.at(-1).href), kept);
  e.el('targetSizeInput').value = ''; e.el('targetSizeInput').dispatch('input');
  e.el('bitrateInput').value = '650'; e.el('bitrateInput').dispatch('change');
  e.el('outputNameInput').value = 'updated';
  assert(!retry.disabled);
  retry.click(); retry.click(); await flush();
  assert.equal(e.workers.length, start + 2);
  assert(retry.hidden && e.el('retryAfterError').hidden);
  const job = e.workers.at(-1), {args,inputFile} = job.message.payload;
  assert.equal(inputFile, source);
  assert.equal(args[args.indexOf('--video-bitrate') + 1], '650');
  assert.equal(args[args.indexOf('--codec') + 1], 'vp9');
  assert.equal(e.api.state.outputFile, kept);
  job.reply(Uint8Array.of(9).buffer); await flush();
  assert.equal(e.api.state.outputFile.name, 'updated.webm');
  assert.equal(e.el('mobilePrimaryLabel').textContent, '保存');
  assert(retry.hidden);
  noWorkerResources(e);
});
for (const previous of [false,true]) test('after two interruptions retry requires a user action, previous result=' + previous, async () => {
  const e = environment({threading:'multi-thread'});
  validCore(e);
  if (previous) await finishOutput(e);
  else await e.ready();
  const source = e.api.state.file, kept = e.api.state.outputFile;
  e.el('outputNameInput').value = 'second';
  e.el('bitrateInput').value = '460';
  e.el('speedSelect').value = 'fastest';
  const start = e.workers.length;
  const run = e.api.compress(); await flush();
  const original = e.workers.at(-1).message.payload;
  await runThrowingWorker(e, unreachableTrap());
  await runThrowingWorker(e, nullReferenceTrap());
  await run;
  assert.equal(e.workers.length, start + 2);
  assert.equal(e.api.state.file, source);
  assert.equal(e.api.state.outputFile, kept);
  assert.equal(e.api.state.processing, false);
  assert.equal(e.el('toastRegion').children.length, 0, 'a retry error must not appear with an old success toast');
  assert.match(e.el('logBox').textContent, /null reference/);
  assert.match(e.el('progressDetail').textContent, /settings/i);
  if (previous) assert.match(e.el('progressDetail').textContent, /previous/i);
  const action = e.el('retryAfterError');
  assert.equal(action.hidden, false);
  assert.equal(action.disabled, false);
  assert.equal(e.el('mobileRetryButton').hidden, false);
  assert.equal(e.el('mobileCompressButton').hidden, !previous);
  e.el('languageButton').click();
  assert.match(e.el('progressDetail').textContent, /設定/);
  if (previous) assert.match(e.el('progressDetail').textContent, /前回/);
  assert.equal(e.workers.length, start + 2);
  action.click(); action.click(); await flush();
  assert.equal(action.hidden, true);
  assert(e.el('mobileRetryButton').hidden && !e.el('mobileCompressButton').hidden);
  assert.equal(e.workers.length, start + 3);
  assert.equal(e.api.state.outputFile, kept);
  assert.deepEqual(e.workers.at(-1).message.payload.args, original.args);
  assert.equal(e.el('cancelButton').hidden, false);
  e.workers.at(-1).reply(Uint8Array.of(3,2,1).buffer); await flush();
  assert.equal(e.api.state.outputFile.name, 'second.mp4');
  assert.equal(e.api.state.outputFile.size, 3);
  assert.equal(e.api.state.failureKey, null);
  noWorkerResources(e);
});

test('a bad target blocks manual retry and clearing the source retires it', async () => {
  const e = environment({threading:'multi-thread'});
  validCore(e); await e.ready();
  const run = e.api.compress(); await flush();
  await runThrowingWorker(e, nullReferenceTrap());
  await runThrowingWorker(e, nullReferenceTrap());
  await run;
  const action = e.el('retryAfterError');
  assert(!action.hidden);
  e.el('targetSizeInput').value = '0.001'; e.el('targetSizeInput').dispatch('input');
  assert(action.disabled); action.click(); await flush();
  assert.equal(e.workers.length, 3);
  e.el('targetSizeInput').value = ''; e.el('targetSizeInput').dispatch('input');
  assert(!action.disabled);
  e.api.clearFile();
  assert(action.hidden); action.click(); await flush();
  assert(e.el('mobileRetryButton').hidden);
  assert.equal(e.workers.length, 3);
  assert.equal(e.api.state.failureKey, null);
  noWorkerResources(e);
});

for (const [message, key] of [
  ['Invalid data found when processing input', 'failed'],
  ['WebAssembly.CompileError: blocked by Content Security Policy', 'wasmCspFailed'],
  ['NotReadableError: permission problems after a reference', 'sourceUnreadable']
]) test('a permanent failure after a retry hides both retry actions: ' + key, async () => {
  const e = environment({threading:'multi-thread'});
  validCore(e); await e.ready();
  const run = e.api.compress(); await flush();
  advanceTime(e, 10000);
  await runThrowingWorker(e, nullReferenceTrap());
  assert.equal(e.workers.length, 3, 'retry still allowed at exactly 10 seconds');
  e.workers.at(-1).fail(message); await run;
  assert.equal(e.api.state.failureKey, key);
  assert(e.el('retryAfterError').hidden && e.el('mobileRetryButton').hidden);
  assert(!e.el('chooseAfterError').hidden);
  noWorkerResources(e);
});

test('initialization and execution share one retry per compression', async () => {
  const e = environment({threading:'multi-thread'});
  validCore(e); await e.ready();
  const run = e.api.compress(); await flush();
  await runThrowingWorker(e, new WebAssembly.RuntimeError('Out of bounds memory access'), true);
  assert.equal(e.workers.length, 3);
  await runThrowingWorker(e, unreachableTrap());
  assert.equal(e.workers.length, 3);
  await run;
  assert.equal(e.api.state.outputFile, null);
  assert.equal(e.el('progressCard').classList.contains('has-error'), true);
  noWorkerResources(e);
});

for (const [name, fault, diagnostic] of [
  ['unreachable', unreachableTrap(), /Unreachable code/],
  ['null reference', nullReferenceTrap(), /null reference/]
]) test(`early MT ${name} trap retries once with the same input and settings in a new Worker`, async () => {
  const e = environment({threading:'multi-thread'});
  validCore(e);
  await e.ready();
  const run = e.api.compress(); await flush();
  const first = e.workers.at(-1);
  first.onmessage({data:{event:'progress',ratio:0.18}});
  const result = await runThrowingWorker(e, fault);
  assert.match(result.error, diagnostic);
  const next = e.workers.at(-1);
  assert.notEqual(first, next);
  assert.equal(first.terminated, true);
  assert.equal(next.message.payload.threading, 'multi-thread');
  assert.deepEqual(next.message.payload.args, first.message.payload.args);
  assert.equal(next.message.payload.inputFile, first.message.payload.inputFile);
  assert.equal(e.api.state.processing, true);
  assert.equal(e.el('progressPercent').textContent, '0%');
  assert.match(e.el('progressTitle').textContent, /retry/i);
  e.el('languageButton').click();
  assert.match(e.el('progressTitle').textContent, /再試行/);
  first.reply(Uint8Array.of(1).buffer);
  assert.equal(e.api.state.outputFile, null);
  next.reply(Uint8Array.of(1,2,3).buffer);
  await run;
  assert.equal(e.api.state.outputFile.size, 3);
  assert.match(e.el('logBox').textContent, diagnostic);
  noWorkerResources(e);
});
for (const action of ['cancel', 'trap']) test(`an MT retry ends on ${action} and never starts a third Worker`, async () => {
  const e = environment({threading:'multi-thread'});
  validCore(e); await e.ready();
  const run = e.api.compress(); await flush();
  await runThrowingWorker(e, unreachableTrap());
  assert.equal(e.workers.length, 3); // packet inspection, first encode, retry
  const retry = e.workers.at(-1);
  if (action === 'cancel') {
    e.api.cancel(); retry.reply(Uint8Array.of(1).buffer);
  } else await runThrowingWorker(e, unreachableTrap());
  await run;
  assert.equal(e.workers.length, 3);
  assert.equal(e.api.state.processing, false);
  assert.equal(e.api.state.outputFile, null);
  assert.equal(e.el('progressCard').classList.contains('has-error'), action === 'trap');
  noWorkerResources(e);
});
for (const [kind,threading,fault] of [
  ['late failure','multi-thread',unreachableTrap()],
  ['lookalike text','multi-thread',new Error('unreachable')],
  ['null-reference wording only','multi-thread',new Error('access to a null reference')],
  ['portable null reference','single-thread',new WebAssembly.RuntimeError('access to a null reference')],
  ['different Wasm error','multi-thread',new WebAssembly.RuntimeError('out of bounds')],
  ['memory trap during portable encode','single-thread',inspectionTrap()],
  ['memory trap during threaded encode','multi-thread',inspectionTrap()],
  ['portable encode','single-thread',unreachableTrap()]
]) test(`no automatic retry for ${kind}`, async () => {
  const e = environment({threading});
  validCore(e); await e.ready();
  const run = e.api.compress(); await flush();
  if (kind === 'late failure') e.context.performance.now = () => 11001;
  await runThrowingWorker(e, fault);
  assert.equal(e.workers.length, 2);
  await run;
  assert.equal(e.api.state.processing, false);
  assert.equal(e.el('progressCard').classList.contains('has-error'), true);
  assert.equal(e.el('retryAfterError').hidden, kind !== 'late failure');
  assert.equal(e.el('mobileRetryButton').hidden, kind !== 'late failure');
  noWorkerResources(e);
});

test('switching language during encoding localizes progress without resetting it', async () => {
  const e = environment();
  await e.ready();
  const run = e.api.compress(); await flush();
  e.workers.at(-1).onmessage({data:{event:'progress',ratio:0.42}});
  e.el('languageButton').click();
  assert.equal(e.el('progressTitle').textContent, e.api.t('compressing'));
  assert.equal(e.el('progressPercent').textContent, '42%');
  e.api.cancel(); await run;
});

// A page opened via file: can read a chosen file even when its Blob worker cannot.
function readerEnvironment(protocol='file:') {
  const e = environment({threading:'single-thread'});
  e.context.window.location.protocol = protocol;
  validCore(e);
  e.reads = [];
  e.context.FileReader = class {
    readAsArrayBuffer(file) { this.file = file; e.reads.push(this); }
    abort() { this.aborted = true; this.onabort?.(); }
    finish(bytes) { this.result = bytes; this.onload?.(); }
  };
  return e;
}
function workerFileError() {
  return new DOMException('The I/O read operation failed.', 'NotReadableError');
}
async function localReadFailure(e, fault=workerFileError(), phase='read') {
  const job = e.workers.at(-1);
  const replies = [];
  const self = { postMessage: msg => replies.push(msg) };
  let mounted = false;
  vm.runInNewContext(await e.urls.get(job.url).text(), {
    self, Blob, WebAssembly,
    createFFmpegCore: () => ({
      WORKERFS:{},
      FS:{
        mkdirTree() {},
        mount() { mounted=true; },
        writeFile() {},
        readFile() { throw fault; }
      },
      callMain() { if (phase === 'read') throw fault; return 0; }
    })
  });
  await self.onmessage({ data: job.message });
  assert.equal(mounted, !!job.message.payload.inputFile);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].ok, false);
  job.onmessage({data:replies[0]});
  await flush();
}
async function readingFile(e, size=34*1024*1024) {
  const file = e.fixture('camera.mp4', size);
  const loading = e.api.selectFile(file); e.metadata(); await flush();
  assert.equal(e.workers.length, 1);
  assert.equal(e.workers[0].message.payload.inputFile, file);
  assert.equal(e.reads.length, 0);
  return {file,loading};
}

test('file: retries a typed WORKERFS read error once, transfers bytes and never caches the large input', async () => {
  const e=readerEnvironment();
  const {file,loading}=await readingFile(e);
  await localReadFailure(e);
  assert.equal(e.reads.length,1);
  assert.equal(e.reads[0].file,file);
  assert.equal(e.workers[0].terminated,true);
  const data=new ArrayBuffer(file.size);
  e.reads[0].finish(data); await flush();
  assert.equal(e.workers.length,2);
  const job=e.workers[1];
  assert.equal(job.message.payload.inputBytes,data);
  assert.equal(job.message.payload.inputFile,null);
  assert.equal(e.api.state.inputBytes,null);
  const self={postMessage:msg=>job.onmessage({data:msg})};
  let owned=false;
  vm.runInNewContext(await e.urls.get(job.url).text(), {
    self, Blob, WebAssembly, createFFmpegCore:()=>({
      FS:{mkdirTree(){}, writeFile(name,view,opts){ owned=opts?.canOwn===true && view.buffer===data; },
          readFile(){return new Uint8Array(e.inspection());}},
      callMain(){return 0;}
    })
  });
  await self.onmessage({data:job.message}); await loading;
  assert(owned);
  assert.equal(e.api.state.source.fps,30);
  const compression=e.api.compress(); await flush();
  assert.equal(e.reads.length,2);
  assert.equal(e.workers.length,2);
  e.reads[1].finish(data); await flush();
  assert.equal(e.workers.length,3);
  assert.equal(e.workers.at(-1).message.payload.inputBytes,data);
  e.workers.at(-1).reply(new Uint8Array([5]).buffer);
  await compression; noWorkerResources(e);
  assert(e.api.state.outputUrl);
});

test('local read fallback is bounded and offers a usable alternative for larger inputs', async () => {
  const e=readerEnvironment();
  const {loading}=await readingFile(e,128*1024*1024+1);
  await localReadFailure(e); await loading;
  assert.equal(e.workers.length,1);
  assert.equal(e.reads.length,0);
  assert.equal(e.el('compressButton').disabled,true);
  assert.match(e.el('progressDetail').textContent,/web version/i);
  assert.match(e.el('progressDetail').textContent,/128 MiB/);
  e.el('languageButton').dispatch('click');
  assert.match(e.el('progressDetail').textContent,/Web版/);
  assert.equal(e.el('toastRegion').children.length,0, 'announce the translated error only in the live progress panel');
  e.api.clearFile();
  assert.equal(e.el('progressCard').classList.contains('is-visible'),false);
  noWorkerResources(e);
});

test('switching or removing a video aborts a pending local read and ignores a late response', async () => {
  for (const replace of [false,true]) {
    const e=readerEnvironment();
    const {loading}=await readingFile(e);
    await localReadFailure(e);
    assert.equal(e.reads.length,1);
    const stale=e.reads[0];
    if (replace) {
      const next=e.api.selectFile(e.fixture('new.webm')); e.metadata(); await flush();
      assert.equal(e.workers.length,2);
      e.workers.at(-1).reply(e.inspection(60)); await next;
    } else e.api.clearFile();
    assert(stale.aborted);
    stale.finish(new ArrayBuffer(1)); await loading;
    assert.equal(e.workers.length,replace?2:1);
    assert.equal(e.api.state.file?.name,replace?'new.webm':undefined);
    assert.equal(e.reads.length,1);
    noWorkerResources(e);
  }
});

test('cancellation aborts the local read, including a retry while compressing',async()=>{
  const e=readerEnvironment();
  const {loading}=await readingFile(e);
  e.workers[0].reply(e.inspection());await loading;
  const compression=e.api.compress();await flush();
  await localReadFailure(e);
  assert.equal(e.reads.length,1);
  e.api.cancel();await compression;
  assert(e.reads[0].aborted);assert.equal(e.api.state.processing,false);
  assert.equal(e.el('compressButton').disabled,false);
  assert.equal(e.workers.length,2);noWorkerResources(e);
});

for (const [label,protocol,error,phase] of [
  ['hosted input','https:',workerFileError(),'read'],
  ['message only','file:',new Error('NotReadableError'),'read'],
  ['output read','file:',workerFileError(),'output'],
  ['different error','file:',new DOMException('Denied','SecurityError'),'read']
]) test('do not copy a source on '+label, async()=>{
  const e=readerEnvironment(protocol);
  const {loading}=await readingFile(e);
  await localReadFailure(e,error,phase); await loading;
  assert.equal(e.reads.length,0);
  assert.equal(e.workers.length,1);
  noWorkerResources(e);
});

test('short reads never start the worker with a truncated input',async()=>{
  const e=readerEnvironment();
  const {loading}=await readingFile(e);
  await localReadFailure(e);
  assert.equal(e.reads.length,1);
  e.reads[0].finish(new ArrayBuffer(2));
  await loading;
  assert.equal(e.workers.length,1);
  noWorkerResources(e);
});

async function probeWorkerFile(e,file,makeError){
  const job=e.workers[0],seen=[];
  file.slice=(start,end)=>{seen.push([start,end]);return 'only-byte';};
  const replies=[];
  const self={postMessage:reply=>replies.push(reply)};
  vm.runInNewContext(await e.urls.get(job.url).text(),{
    self, Blob, WebAssembly,
    FileReaderSync:class{
      readAsArrayBuffer(blob){seen.push(blob);if(makeError)throw workerFileError();return new ArrayBuffer(1);}
    },
    createFFmpegCore:()=>{
      seen.push('core');
      return {FS:{mkdirTree(){},mount(){seen.push('mount');},readFile(){return new Uint8Array(e.inspection());}},
        WORKERFS:{},callMain(){return 0;}};
    }
  });
  await self.onmessage({ data:job.message });
  assert.equal(replies.length,1);
  job.onmessage({data:replies[0]}); await flush();
  return seen;
}
test('a local read failure never starts the engine with an inaccessible file',async()=>{
  const e=readerEnvironment(), {file,loading}=await readingFile(e);
  assert.deepEqual(await probeWorkerFile(e,file,true),[[0,1],'only-byte']);
  assert.equal(e.reads.length,1);
  e.reads[0].finish(new ArrayBuffer(file.size));
  await flush();
  e.workers[1].reply(e.inspection());
  await loading;
  noWorkerResources(e);
});
test('a readable local file needs just one byte for the preflight and keeps WORKERFS',async()=>{
  const e=readerEnvironment(), {file,loading}=await readingFile(e,350*1024*1024);
  assert.deepEqual(await probeWorkerFile(e,file,false),[[0,1],'only-byte','core','mount']);
  assert.equal(e.reads.length,0);
  await loading; noWorkerResources(e);
});
test('hosted reads do not probe local-file permissions',async()=>{
  const e=readerEnvironment('https:'), {file,loading}=await readingFile(e);
  assert.deepEqual(await probeWorkerFile(e,file,true),['core','mount']);
  assert.equal(e.reads.length,0);
  await loading; noWorkerResources(e);
});

test('compression started while inspecting also shows just one persistent local limit notice',async()=>{
  const e=readerEnvironment();
  const {loading}=await readingFile(e,140*1024*1024);
  const encoding=e.api.compress(); await flush();
  await localReadFailure(e);
  await Promise.all([loading,encoding]);
  assert.equal(e.reads.length,0);
  assert.equal(e.el('compressButton').disabled,true);
  assert.equal(e.el('mobileCompressButton').disabled,true);
  assert.equal(e.el('chooseAfterError').hidden,false);
  assert(e.el('retryAfterError').hidden && e.el('mobileRetryButton').hidden);
  assert.match(e.el('progressDetail').textContent,/web version/i);
  assert.equal(e.el('toastRegion').children.length,0);
  noWorkerResources(e);
});

test('a native preview error waits for packet inspection before warning about missing video details', async () => {
  const e=readerEnvironment();
  const loading=e.api.selectFile(e.fixture());
  e.el('sourcePreview').dispatch('error'); await flush();
  assert.equal(e.el('toastRegion').children.length,0);
  e.workers[0].reply(e.inspection());
  await loading;
  assert.equal(e.api.state.source.duration,10);
  assert.equal(e.el('toastRegion').children.length,0);
  noWorkerResources(e);
});
test('a native preview failure cannot suggest compression for an inaccessible large source', async () => {
  const e=readerEnvironment();
  const loading=e.api.selectFile(e.fixture('long.mp4',129*1024*1024));
  e.el('sourcePreview').dispatch('error'); await flush();
  await localReadFailure(e);
  await loading;
  assert.equal(e.el('toastRegion').children.length,0);
  assert.match(e.el('progressDetail').textContent,/128 MiB/);
  assert.equal(e.el('compressButton').disabled,true);
  noWorkerResources(e);
});
test('missing video details still receive one warning if compression remains available', async () => {
  const e=readerEnvironment();
  const loading=e.api.selectFile(e.fixture());
  e.el('sourcePreview').dispatch('error'); await flush();
  assert.equal(e.el('toastRegion').children.length,0);
  e.workers[0].fail('packet inspection failed'); await loading;
  assert.equal(e.el('toastRegion').children.length,1);
  assert.equal(e.el('toastRegion').children[0].textContent,e.api.t('metadataFailed'));
  assert.equal(e.el('compressButton').disabled,false);
  noWorkerResources(e);
});
test('a retired inspection cannot announce a stale preview warning', async () => {
  const e=readerEnvironment();
  const loading=e.api.selectFile(e.fixture());
  e.el('sourcePreview').dispatch('error'); await flush();
  e.api.clearFile(); await loading;
  assert.equal(e.el('toastRegion').children.length,0);
  noWorkerResources(e);
});
