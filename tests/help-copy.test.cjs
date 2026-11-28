const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const removed = [
  "圧縮処理はこのブラウザ内で行い、実行時通信もCSPで禁止しています。",
  "圧縮処理はこのブラウザ内で行い、実行時通信はCSPで禁止したまま、WebAssemblyの実行だけを許可しています。",
  "Compression runs in this browser; CSP still blocks runtime network access while allowing WebAssembly execution only."
];
for (const file of ["src/index.template.html", "video-compressor.html"]) {
  test(`${file}: user help omits implementation commentary`, () => {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    for (const text of removed) assert.ok(!html.includes(text), `Remove implementation copy from ${file}`);
  });
}

test('the opening screen and help explain what can be saved before the controls and instructions', () => {
  const html = fs.readFileSync(path.join(root, 'src/index.template.html'), 'utf8');
  const main = html.match(/<main\b[\s\S]*?<\/main>/)[0];
  const help = html.match(/<dialog id="helpDialog"[\s\S]*?<\/dialog>/)[0];
  assert.match(main.split('<div class="workspace">')[0], /data-i18n="appTagline">[^<]*保存/);
  assert.match(help, /id="helpTitle" data-i18n="helpTitle">使い方と注意事項</);
  assert.match(help.split('<ol')[0], /data-i18n="helpIntro">[^<]*保存/);
  const overview = main.match(/<div class="app-overview">[\s\S]*?data-i18n="privacyShort"/);
  assert.ok(overview);
  assert.match(overview[0], /data-i18n="appTagline"/);
  assert.equal((html.match(/data-i18n="privacyShort"/g) || []).length, 1);
});
