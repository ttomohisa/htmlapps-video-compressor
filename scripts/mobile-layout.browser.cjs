'use strict';
// Focused native footer / Help regression in the existing unprivileged PR job.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url'),{chromium}=require('playwright');
const cfg={"slug": "video-compressor", "file": "dist/index.html", "bp": 640, "badge": "privacyShort", "footer": "[data-bk-footer]", "nav": "#mobileBar", "body": ".help-body", "header": ".help-head", "end": "#versionText", "close": "#helpCloseButton"};
const evidence=path.resolve('test-results/mobile-layout');
async function bounds(locator,width,height,label,vertical=true){const r=await locator.boundingBox();assert.ok(r&&r.x>=-1&&r.x+r.width<=width+1&&(!vertical||(r.y>=-1&&r.y+r.height<=height+1)),label+': visible controls fit '+JSON.stringify(r));}
async function checkSizeToSave(page) {
 const target=page.locator('#targetSizeInput');
 const preset=page.getByRole('button',{name:'25 MB',exact:true});
 await preset.focus();
 await page.keyboard.press('Space');
 assert.equal(await target.inputValue(),'25');
 assert.equal(await preset.getAttribute('aria-pressed'),'true');
 await target.fill('15');
 assert.equal(await preset.getAttribute('aria-pressed'),'false');
 await page.locator('#clearTargetButton').click();
 assert.equal(await target.inputValue(),'');

 await page.locator('#fileInput').setInputFiles(path.join(__dirname,'timing-fixtures','timing-audio-rotated.mp4'));
 await preset.click();
 assert.equal(await page.locator('#settingsDetails').getAttribute('open'),null);
 await page.locator('#mobileCompressButton').click();
 await page.locator('#resultCard').waitFor();
 assert.match(await page.locator('#resultTarget').innerText(),/25 MB/);
 const [download]=await Promise.all([
  page.waitForEvent('download'),page.locator('#mobileCompressButton').click()
 ]);
 assert.match(download.suggestedFilename(),/\.mp4$/);
 assert.ok(fs.statSync(await download.path()).size>0);
 await page.locator('#sourceToggle').click();
 assert.equal(await page.locator('#sourcePreview').isVisible(),true);
 await page.locator('#resultToggle').click();
 assert.equal(await page.locator('#resultPreview').isVisible(),true);
}
async function main(){
 fs.mkdirSync(evidence,{recursive:true});const browser=await chromium.launch();
 try{
  const cases=[];for(const language of ['ja','en'])for(const [width,height]of [[1360,900],[cfg.bp+1,568],[cfg.bp,568],[320,568],[393,252]])cases.push({file:cfg.file,language,width,height});
  if(cfg.slug!=='temporary-links'){cases.push({file:'dist/index.self-extract.html',language:'en',width:360,height:640});cases.push({file:cfg.slug+'.html',language:'ja',width:1360,height:900});}
  if(cfg.slug==='video-compressor')cases.push({file:'dist/index.mt.html',language:'en',width:360,height:640});
  for(const {file,language,width,height}of cases){
   const context=await browser.newContext({viewport:{width,height},locale:language,reducedMotion:'reduce'}),page=await context.newPage(),errors=[],requests=[],label=`${file} ${language} ${width}x${height}`;
   page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
   try{
    await page.goto(pathToFileURL(path.resolve(file)).href);await page.locator('#helpButton').waitFor();
    if(await page.locator('html').getAttribute('lang')!==language)await page.locator('#languageButton').click();
    if(file===cfg.file&&language==='ja'&&width===320)await checkSizeToSave(page);
    const badge=page.locator('[data-i18n="'+cfg.badge+'"]');assert.equal((await badge.textContent()).trim(),language==='ja'?'完全ローカル処理':'Fully local processing');
    const badgeBreakpoint=820;
    const chip=page.locator('.app-overview .privacy-chip');
    assert.equal(await chip.isVisible(),width>badgeBreakpoint,label+': privacy indicator visibility');
    if(width>badgeBreakpoint){
     await bounds(badge,width,height,label,false);
     const overviewBox=await page.locator('.app-overview').boundingBox();
     const badgeBox=await chip.boundingBox();
     const introBox=await page.locator('.app-overview .app-intro').boundingBox();
     assert.ok(Math.abs(badgeBox.x+badgeBox.width-overviewBox.x-overviewBox.width)<2,label+': privacy indicator aligns with the right edge');
     assert.ok(introBox.x+introBox.width<=badgeBox.x+1 || introBox.y+introBox.height<=badgeBox.y+1,label+': introduction and indicator do not overlap');
     if(width>=830)assert.ok(badgeBox.y<introBox.y+introBox.height,label+': desktop indicator shares the introduction row');
     const design=await chip.evaluate(el=>{const cs=getComputedStyle(el),svg=getComputedStyle(el.querySelector('svg'));return {color:cs.color,gap:cs.columnGap,fontSize:cs.fontSize,fontWeight:cs.fontWeight,iconColor:svg.color,iconWidth:svg.width,iconHeight:svg.height};});
     assert.deepEqual(design,{color:'rgb(22, 98, 79)',gap:'7px',fontSize:'12px',fontWeight:'500',iconColor:'rgb(22, 98, 79)',iconWidth:'15px',iconHeight:'15px'},label+': privacy indicator design');
    }
    assert.equal(await page.locator(cfg.footer).isVisible(),width>820,label+': informational footer');
    if(cfg.slug==='temporary-links'){
     await page.locator('#urlInput').fill('https://example.com/synthetic');await page.locator('#noteInput').fill('Synthetic layout check');await page.locator('#addButton').click();assert.match(await page.locator('#list').textContent(),/Synthetic layout check/);assert.equal(await page.locator('#addButton').isEnabled(),true);
    }else{
     const bar=page.locator(cfg.nav);assert.equal(await bar.isVisible(),width<=cfg.bp,label+': functional bar unchanged');
     if(width<=cfg.bp){
      await bounds(bar,width,height,label);
      if(cfg.slug==='pdf-pipeline-builder'){await page.locator('#mobileAddButton').click();assert.equal(await page.locator('.palette').isVisible(),true);await page.keyboard.press('Escape');assert.equal(await page.locator('.palette').isVisible(),false);}
      else{assert.equal(await page.locator('#mobileCompressButton').isDisabled(),!await page.locator('#resultCard').isVisible());await page.locator('#mobileSettingsButton').click();await page.locator('#mobileFileButton').click();}
     }
    }
    for(const w of [821,820,601,600,cfg.bp+1,cfg.bp,width]){await page.setViewportSize({width:w,height});assert.equal(await page.locator(cfg.footer).isVisible(),w>820,label+': footer resize');assert.equal(await chip.isVisible(),w>badgeBreakpoint,label+': privacy indicator resize');}
    await page.evaluate(()=>scrollTo({left:0,top:0,behavior:'instant'}));await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+': page width');
    if(cfg.nav&&width<=cfg.bp)await bounds(page.locator(cfg.nav),width,height,label);
    if(cfg.slug!=='video-compressor'&&file===cfg.file&&[1360,320].includes(width)){
     if(cfg.slug==='temporary-links')await page.waitForFunction(()=>getComputedStyle(document.querySelector('#toast')).opacity==='0',{},{timeout:8000});
     await page.screenshot({path:path.join(evidence,`${language}-${width}.png`)});
    }
    await page.locator('#helpButton').click();const body=page.locator('#helpDialog '+cfg.body);await body.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    if(cfg.slug==='video-compressor'){assert.equal(await page.locator('main #versionText').count(),0);assert.match(await page.locator('[data-bk-about] [data-bk-info]').getAttribute('data-version'),/^\d+\.\d+/);assert.match(await page.locator('#ffmpegVersionText').textContent(),/FFmpeg WASM Builder/);}
    const end=await page.locator('[data-bk-about] > summary').evaluate(el=>{const r=el.getBoundingClientRect();let top=0,bottom=innerHeight;for(let p=el.parentElement;p;p=p.parentElement){if(/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowY)){const b=p.getBoundingClientRect();top=Math.max(top,b.top);bottom=Math.min(bottom,b.bottom);}}return{top:r.top,bottom:r.bottom,clipTop:top,clipBottom:bottom};});
    assert.ok(end.top>=end.clipTop-1&&end.bottom<=end.clipBottom+1,label+': final Help content reachable '+JSON.stringify(end));assert.ok(await body.evaluate(el=>el.scrollWidth<=el.clientWidth+1),label+': Help width');await bounds(page.locator('#helpDialog '+cfg.header),width,height,label);
    if(file===cfg.file&&[1360,320].includes(width))await page.screenshot({path:path.join(evidence,`${language}-${width}.png`)});
    const modal=await page.locator('#helpDialog').boundingBox(),point=[[1,1],[width-1,1],[1,height-1],[width-1,height-1]].find(([x,y])=>x<modal.x||x>modal.x+modal.width||y<modal.y||y>modal.y+modal.height);assert.ok(point,label+': genuine backdrop point');
    const y=await page.evaluate(()=>scrollY);await page.mouse.move(...point);await page.mouse.wheel(0,400);await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>scrollY),y,label+': background locked');
    await page.keyboard.press('Escape');assert.equal(await page.locator('#helpDialog').isVisible(),false);await page.locator('#helpButton').click();await page.locator(cfg.close).click();assert.equal(await page.locator('#helpDialog').isVisible(),false);
    assert.deepEqual(errors,[],label+': console errors');assert.deepEqual(requests,[],label+': runtime requests');console.log('PASS '+label);
   }catch(error){await page.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});throw new Error(label+': '+error.message,{cause:error});}finally{await context.close();}
  }
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
