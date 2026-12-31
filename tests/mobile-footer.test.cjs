'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../src/index.template.html'),'utf8');
test('hide only the informational footer at the existing 640 px action-bar breakpoint',()=>{
  assert.ok(source.includes('@media (max-width: 640px) { main > .footer { display: none; } }'));
  assert.match(source,/id="mobileBar"/);
});
test('the desktop footer shows the repository license and mobile actions keep their familiar order',()=>{
  const footer=source.match(/<footer\b[\s\S]*?<\/footer>/)[0];
  assert.ok(footer.includes('data-bk-footer'));
  assert.ok(footer.includes('<!--BK:LICENSE-->'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(__dirname,'../src/app-info.json'),'utf8')).license,'GPL-3.0-or-later');
  const bar=source.match(/<nav\b[^>]*id="mobileBar"[\s\S]*?<\/nav>/)[0];
  assert.deepEqual([...bar.matchAll(/<button\b[^>]*id="([^"]+)"/g)].map(match=>match[1]),[
    'mobileFileButton','mobileSettingsButton','mobileEstimateButton','mobileRetryButton','mobileCompressButton'
  ]);
  assert.match(bar, /id="mobileRetryButton"[^>]*aria-describedby="progressDetail"[^>]*hidden/);
});
test('Help retains corresponding source and the full license for both builds',()=>{
  assert.doesNotMatch(source,/id="versionBadge"/);
  const expected=JSON.parse(fs.readFileSync(path.join(__dirname,'../app.config.json'),'utf8')).version;
  for(const file of ['index.html','index.mt.html']){
    const built=fs.readFileSync(path.join(__dirname,'../dist',file),'utf8');
    const help=built.match(/<dialog id="helpDialog"[\s\S]*?<\/dialog>/)[0];
    assert.ok(help.indexOf('data-bk-about')>help.indexOf('id="ffmpegSourceLink"')&&help.includes('id="ffmpegSourceLink"'));
    assert.ok(help.includes('>'+expected+'</dd>'));
    assert.ok(help.includes('GNU GENERAL PUBLIC LICENSE'));
    assert.ok(help.includes('FFmpeg-COPYING.GPLv2'));
    assert.ok(help.includes(file==='index.html'?'single-thread':'multi-thread'));
  }
});
