import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, webkit } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { formatMessage } from '../src-tauri/companion_browser/message_format.js';
const root=resolve('.');const dir=resolve('src-tauri/companion_browser');
const seed=JSON.parse(await readFile(resolve('test_fixtures/visual_qa_seed.json'),'utf8')).tables;
const masters=seed.filament_master_list;
const spools=seed.filament_spools.map(spool=>({spool,master:masters.find(m=>m.id===spool.master_id),location_name:seed.inventory_locations.find(x=>x.id===spool.location_id)?.name}));
const printers=seed.printers.map(printer=>({printer,usage:{total_jobs:12,successful_jobs:11,failed_jobs:1,total_used_g:1400},slots:seed.ams_slots.filter(s=>seed.ams_units.some(u=>u.id===s.ams_id&&u.printer_id===printer.id)).map(slot=>{
 const row=spools.find(x=>x.spool.id===slot.spool_id);const live=printer.model.startsWith('Bambu');
 return {...slot,slot_id:slot.id,spool_material:row?.master.material,spool_filament_name:row?.master.filament_name,spool_color_name:row?.master.color_name,spool_hex_color:row?.master.hex_color,spool_remaining_g:row?.spool.remaining_g,spool_rfid_tag:row?.spool.rfid_tag,...(live?{live_loaded:Boolean(row),live_mqtt_connected:true,live_printer_last_seen_at:new Date().toISOString(),live_nozzle_temp_c:28,live_bed_temp_c:27,live_ams_humidity_index:3,live_ams_temperature_c:32}: {})};
})}));
const loans=seed.spool_loans.map(loan=>({loan,...spools.find(r=>r.spool.id===loan.spool_id)?.master,spool_remaining_g:spools.find(r=>r.spool.id===loan.spool_id)?.spool.remaining_g}));
const allowed=new Set(await readdir(dir));const pngs=new Set(await readdir(resolve('ui/src/assets/printers')));
const browserName=process.env.COMPANION_QA_BROWSER||'chromium';assert.ok(['chromium','webkit'].includes(browserName));
const { values: { smoke = false } } = parseArgs({ options: { smoke: { type: 'boolean' } } });
const companionOrigin = 'http://companion-balanced.local';
const phone = ['phone', 390, 844];
const themes = smoke ? ['dark'] : ['dark', 'dark-deep', 'blue', 'light', 'auto'];
const devicesForTheme = theme => smoke
  ? [phone]
  : [phone, ['ipad', 1024, 1366], ['desktop', 1440, 1000],
      ...(theme === 'dark' ? [['phone-small', 320, 700], ['phone-pro-max', 440, 956]] : [])];
const outputSubdirectory = smoke ? `${browserName}-smoke` : browserName === 'webkit' ? 'webkit' : '.';
const out=resolve('release-artifacts/visual-qa/companion-balanced',outputSubdirectory);await mkdir(out,{recursive:true});
const localeCatalog=JSON.parse(await readFile(resolve('localization/companion-dictionaries.json'),'utf8')).dictionaries;

async function assertPageHeading(page, name, width) {
 const pageHeading = page.getByRole('heading', {level: 1});
 assert.equal(await pageHeading.count(), 1, `${name} at ${width}px: one accessible page heading`);
 assert.equal(await pageHeading.innerText(), name);
 assert.equal(await page.getByRole('heading', {name, exact: true}).count(), 1, `${name}: repeated page title`);
 const bounds = await pageHeading.boundingBox();
 assert.ok(bounds, `${name}: heading has a layout box`);
 if (width < 768) {
  assert.ok(bounds.width > 1 && bounds.height > 1, `${name}: visible phone heading`);
 } else {
  assert.ok(bounds.width <= 1 && bounds.height <= 1, `${name}: visually hidden wide-screen heading`);
 }
}

async function assertInventoryCount(page, expected) {
 const searching = (await page.locator('#companion-inventory-search').inputValue()).trim();
 const label = formatMessage(searching ? localeCatalog.nb.nav.spoolCount : localeCatalog.nb.nav.visibleCount, {count: expected}, 'nb');
 const inventoryCount = page.locator('.storage-controls').getByText(label, {exact: true});
 await inventoryCount.waitFor({state: 'visible'});
 assert.equal(await page.getByText(label, {exact: true}).filter({visible: true}).count(), 1, `One visible “${label}” next to search`);
}

const browserType=browserName==='webkit'?webkit:chromium;
const browser=await browserType.launch();const report=[];console.log('Browser:',browserName,browser.version());
try{for(const theme of themes)for(const [device,width,height] of devicesForTheme(theme)){
 const context=await browser.newContext({viewport:{width,height},colorScheme:'dark',isMobile:device.startsWith('phone'),hasTouch:device!=='desktop'});const page=await context.newPage();let authenticated=true;let accessStatus=null;let attempts=3;const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
 if(device.startsWith('phone')) await context.addInitScript(()=>{
  const values={offsetTop:0,offsetLeft:0,scale:1};const viewport=new EventTarget();
  for(const name of ['width','height','offsetTop','offsetLeft','scale'])Object.defineProperty(viewport,name,{get:()=>values[name]??(name==='width'?innerWidth:innerHeight)});
  Object.defineProperty(window,'visualViewport',{configurable:true,value:viewport});
  window.setKeyboardTestViewport=next=>{Object.assign(values,next);viewport.dispatchEvent(new Event('resize'));viewport.dispatchEvent(new Event('scroll'));};
 });
 await context.addInitScript(({theme})=>{if(!localStorage.getItem('bfm-companion-locale'))localStorage.setItem('bfm-companion-locale','nb');localStorage.setItem('bfm-companion-theme-mode',theme);},{theme});
 await page.route(`${companionOrigin}/**`,async route=>{
  const url=new URL(route.request().url());const path=url.pathname;let data;
  if(/^\/api\/v1\/spools\/[^/]+\/(weight|tare-weight)$/.test(path)&&route.request().method()==='POST') {
   const payload=route.request().postDataJSON();assert.ok(Number.isFinite(payload.grams)&&payload.grams>=0);
   return route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true})});
  }
  if(path.startsWith('/api/v1/auth/recovery/')) {
   const action=path.split('/').at(-1);const payload=route.request().postDataJSON();
   if(action==='request'){accessStatus='pending';attempts=3;}
   if(action==='cancel')accessStatus='cancelled';
   if(action==='confirm' && accessStatus==='approved') {
    if(payload.code==='482913'){authenticated=true;accessStatus='completed';return route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,csrf_token:'fixture-csrf'})});}
    if(--attempts===0)accessStatus='locked';
   }
   return route.fulfill({status:accessStatus?200:401,contentType:'application/json',body:JSON.stringify({status:accessStatus,expires_in_seconds:300,attempts_remaining:attempts})});
  }
  if(!authenticated && path.startsWith('/api/v1/') && path!=='/api/v1/auth/session') return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({code:'common.unauthorized',message:'Authentication required'})});
  if(path==='/api/v1/auth/session')data={authenticated,csrf_token:authenticated?'fixture-csrf':null,auth_mode:'pairing-session',access_mode:'trusted-lan',can_renew:authenticated};
  else if(path==='/api/v1/auth/renew')return route.fulfill({status:authenticated?200:401,contentType:'application/json',body:JSON.stringify(authenticated?{ok:true,csrf_token:'fixture-csrf'}:{code:'common.unauthorized',message:'Authentication required'})});
  else if(path==='/api/v1/inventory/spools')data=spools.slice(Number(url.searchParams.get('offset')||0),Number(url.searchParams.get('offset')||0)+Number(url.searchParams.get('limit')||500));
  else if(path==='/api/v1/catalog/masters')data=masters;
  else if(path==='/api/v1/wishlist')data=seed.wishlist_items;
  else if(path==='/api/v1/printers/overview')data=printers;
  else if(path==='/api/v1/loans')data=loans;
  else if(path==='/api/v1/spools/by-qr') {
   data=spools.find(row=>row.spool.qr_code===url.searchParams.get('qr_code'));
   if(!data)return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({code:'common.not_found',message:'Spool not found'})});
  }
  else if(/^\/api\/v1\/spools\/[^/]+$/.test(path)){const id=decodeURIComponent(path.split('/').at(-1));data={spool:spools.find(x=>x.spool.id===id),usage:[],history:seed.spool_history_events.filter(x=>x.spool_id===id)};}
  if(data!==undefined)return route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
  if(path==='/companion'||path==='/companion/')return route.fulfill({contentType:'text/html',body:await readFile(resolve(dir,'index.html'))});
  const file=basename(path);
  if(allowed.has(file)&&/\.(js|css)$/.test(file))return route.fulfill({contentType:file.endsWith('.js')?'application/javascript':'text/css',body:await readFile(resolve(dir,file))});
  if(pngs.has(file)&&file.endsWith('.png'))return route.fulfill({contentType:'image/png',body:await readFile(resolve('ui/src/assets/printers',file))});
  if(/^icon-(light|dark)\.png$/.test(file))return route.fulfill({contentType:'image/png',body:await readFile(resolve('src-tauri/icons/dock-'+file.slice(5)))});
  if(path.endsWith('/qr-image.svg'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="white"/></svg>'});
  return route.fulfill({status:404,body:'Fixture has no matching resource'});
 });
 await page.goto(`${companionOrigin}/companion`);await page.locator('.storage-shell .spool-list-row').first().waitFor();
 for(const flow of ['storage','loans','printers','settings']){
  await page.locator(`[data-action="set-root-flow"][data-root-flow="${flow}"]`).filter({visible:true}).first().click();
  await page.locator(`.${flow==='storage'?'storage':flow}-shell`).waitFor();
  await assertPageHeading(page, localeCatalog.nb.nav[flow], width);
  await page.evaluate(async()=>{await Promise.all([...document.images].map(image=>{image.loading='eager';return image.decode().catch(()=>{});}));});
  const metrics=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,brokenImages:[...document.images].filter(i=>!i.naturalWidth).map(i=>i.src.slice(0,70))}));
  assert.equal(metrics.overflow,false,`${device} ${theme} ${flow} overflow`);assert.deepEqual(metrics.brokenImages,[]);
  if (flow === 'loans') {
   const start = page.locator('[data-action="start-loan-picker"]');
   assert.equal(await start.count(), 1);
   assert.ok(await start.isVisible());
   assert.equal(await page.locator('.loan-filter-button[aria-pressed="true"]').count(), 1);
   if (width < 768) {
    const tops = await page.locator('.loan-filter-button').evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().top));
    assert.equal(new Set(tops).size, 1, 'Loan filters fit on one line');
   }
  }
  if (flow === 'settings') assert.equal(await page.locator('.settings-theme-control [aria-pressed="true"]').count(), 1);
  if(flow==='printers') {
   assert.equal(await page.locator('.printer-roster-item[aria-pressed="true"]').count(), 1);
   const alpha=await page.evaluate(async()=>{
    const source=document.querySelector('.printer-board-header .companion-printer-image image');
    const image=new Image();image.src=source.href.baseVal;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);return ctx.getImageData(0,0,1,1).data[3];
   });
   assert.equal(alpha,0,`${device} ${theme}: printer cutout has a truly transparent background`);
  }
  if(flow==='storage') {
   const layout=await page.evaluate(()=>{
    const rect=s=>document.querySelector(s)?.getBoundingClientRect().toJSON();
    const rows=[...document.querySelectorAll('.storage-shell .spool-list-row')];
    return {first:rect('.storage-shell .spool-list-row'),title:rect('.storage-controls h1'),add:rect('[data-action="toggle-add-spool-form"]'),search:rect('#companion-inventory-search'),nav:rect('.phone-bottom-nav'),rows:rows.map(row=>({right:row.getBoundingClientRect().right,weight:row.querySelector('.spool-row-weight').getBoundingClientRect().toJSON(),height:row.getBoundingClientRect().height}))};
   });
   if(width<768) {
    assert.ok(Math.abs(layout.title.y-layout.add.y)<16,`${device}: title and add button align`);
    assert.ok(layout.first.y<150,`${device}: compact inventory header`);
    assert.ok(layout.first.x<=8,`${device}: avoid nested mobile side padding`);
    assert.equal(layout.nav.x,0);assert.equal(layout.nav.right,width);assert.equal(layout.nav.bottom,height);
    assert.ok(layout.nav.height<=64,`${device}: compact anchored navigation`);
    for(const row of layout.rows) {assert.ok(row.right-row.weight.right<16,`${device}: right aligned weight`);assert.ok(row.height<=145,`${device}: long names and loan badges stay compact`);}
   } else {assert.ok(layout.search.width<=450,`${device}: search has a useful bounded width`);}
  }
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();const violations=axe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}));
  await page.screenshot({path:resolve(out,`${device}-${theme}-${flow}.png`),fullPage:true});
  await page.screenshot({path:resolve(out,`${device}-${theme}-${flow}-viewport.png`)});
  if (flow === 'loans' && device === 'phone') {
   const loanSearch = page.locator('#companion-loan-search');
   await loanSearch.fill('no-such-loan');
   const reset = page.locator('.loan-list .empty-card [data-action="show-all-loans"]');
   await reset.waitFor();
   await page.screenshot({path:resolve(out,`${device}-${theme}-empty-loans.png`)});
   await reset.click();
   assert.equal(await loanSearch.inputValue(), '');
   assert.ok(await page.locator('[data-loan-status="ALL"]').evaluate(el => el === document.activeElement && el.getAttribute("aria-pressed") === "true"));
  }
  report.push({device,theme,flow,...metrics,violations});console.log(device,theme,flow,violations.length?'findings '+violations.length:'OK');
 }
 if(device==='phone-small' && theme==='dark') {
  for(const [locale,dictionary] of Object.entries(localeCatalog)) {
   await page.evaluate(locale=>localStorage.setItem('bfm-companion-locale',locale),locale);await page.reload();
   await page.locator('.storage-shell .spool-list-row').first().waitFor();
   await page.evaluate(()=>scrollTo(0,0));
   assert.equal(await page.locator('#companion-inventory-search').getAttribute('placeholder'),dictionary.storage.searchShortPlaceholder);
   const localizedLayout=await page.evaluate(()=>{
    const title=document.querySelector('.storage-controls h1').getBoundingClientRect();
    const add=document.querySelector('[data-action="toggle-add-spool-form"]').getBoundingClientRect();
    return {overflow:document.documentElement.scrollWidth>innerWidth,overlap:title.right>add.left,headingVisible:title.top>=0};
   });
   assert.deepEqual(localizedLayout,{overflow:false,overlap:false,headingVisible:true},`${locale}: compact translated toolbar`);
   const localeAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();
   report.push({device,theme,locale,flow:'localized-storage',...localizedLayout,violations:localeAxe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))});
   await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:resolve(out,`phone-small-dark-storage-${locale}.png`)});console.log(locale,'compact inventory OK');
   authenticated=false;
   for(const phase of [null,'approved']){
    accessStatus=phase;await page.reload();await page.locator(phase?'#access-code':'#access-name').waitFor();
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert.equal(overflow,false,`${locale}: translated access form`);
    const accessAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();
    report.push({device,theme,locale,flow:phase?'localized-access-code':'localized-access-request',overflow,violations:accessAxe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))});
    await page.screenshot({path:resolve(out,`phone-small-dark-access-${phase?'code':'request'}-${locale}.png`)});
   }
   authenticated=true;accessStatus=null;await page.reload();await page.locator('.storage-shell .spool-list-row').first().waitFor();
  }
  await page.evaluate(()=>localStorage.setItem('bfm-companion-locale','nb'));await page.reload();await page.locator('.storage-shell .spool-list-row').first().waitFor();
 }
 const inventoryNav = page.locator('[data-action="set-root-flow"][data-root-flow="storage"]').filter({visible: true}).first();
 await inventoryNav.click();
 assert.equal((await inventoryNav.innerText()).trim(), localeCatalog.nb.nav.storage, 'Inventory navigation shows only the localized page name');
 const search=page.locator('[name="inventory-search"]');
 const rows=page.locator('.storage-shell .spool-list-row');
 const initialCount = await rows.count();
 assert.ok(initialCount > 1, 'Fixture contains multiple visible spools');
 await assertInventoryCount(page, initialCount);
 await search.fill(spools[0].spool.id);
 assert.equal(await rows.count(), 1);
 await assertInventoryCount(page, 1);
 await search.fill('blue  #100003 PETG shelf');
 await assertInventoryCount(page, 1);
 assert.equal(await rows.getAttribute('data-spool-id'), 'spool_demo_100003');
 const clearControl = page.locator('.inventory-search-control [data-action="clear-inventory-search"]');
 assert.equal(await clearControl.count(), 1);
 await search.press('Escape');
 assert.equal(await search.inputValue(), '');
 assert.ok(await search.evaluate(node => node === document.activeElement));
 assert.equal(await rows.count(), initialCount);
 await search.fill('no-such-filament');
 assert.equal(await rows.count(), 0);
 await assertInventoryCount(page, 0);
 const resetSearch = page.locator('[data-action="clear-inventory-search"]');
 assert.equal(await resetSearch.count(), 1);
 if (device === 'phone') await page.screenshot({path:resolve(out,`${device}-${theme}-empty-search.png`)});
 await resetSearch.click();
 assert.ok(await search.evaluate(node => node === document.activeElement));
 assert.equal(await search.inputValue(), '');
 assert.equal(await rows.count(), initialCount);
 await assertInventoryCount(page, initialCount);
 if (smoke) {
  // The initial spool can already have a successful detail snapshot.
  const readId = spools[1].spool.id;
  const readUrl = url => url.pathname === `/api/v1/spools/${readId}`;
  let reads = 0;
  await page.route(readUrl, async route => {
   assert.equal(route.request().method(), "GET");
   if (++reads === 1) {
    return route.fulfill({ status: 503, json: { message: "QA: detail unavailable" } });
   }
   return route.fallback();
  });
  await page.locator(`.storage-shell .spool-list-row[data-spool-id="${readId}"]`).click();
  const panel = page.getByRole("dialog");
  const retry = panel.locator('.detail-read-error [data-action="open-current-detail"]');
  await retry.waitFor({ timeout: 5000 });
  assert.equal(await panel.locator(".detail-history-card").count(), 0);
  await page.screenshot({ path:resolve(out, `${device}-${theme}-detail-retry.png`) });
  const draftWeight = panel.locator('input[name="grams"]');
  await draftWeight.fill("715");
  await retry.click();
  await panel.locator(".detail-history-card").waitFor({ timeout: 5000 });
  assert.equal(await panel.locator(".detail-read-error").count(), 0);
  assert.equal(reads, 2);
  assert.equal(await draftWeight.inputValue(), "715");
  await page.unroute(readUrl);
  await panel.locator('[data-action="close-detail"]').click();
  const spool = spools[1].spool;
  const spoolUrl = new URL('/companion', companionOrigin);
  spoolUrl.searchParams.set('spool_qr', `v1:${spool.qr_code}`);
  await page.goto(spoolUrl.toString());
  const detail = page.getByRole('dialog');
  await detail.locator('form[data-action="update-weight-form"] input[name="grams"]').waitFor();
  assert.equal(await detail.locator('form[data-action="update-weight-form"] input[name="spool-id"]').inputValue(), spool.id);
  assert.equal(new URL(page.url()).searchParams.has('spool_qr'), false);
  report.push({ device, theme, flow: 'qr-link', violations: [] });
  console.log(device, theme, 'QR link opens the matching spool');
 } else {
  await page.locator('.storage-shell .spool-list-row').first().click();await page.getByRole('dialog').waitFor();
 }
 // Detail fetch replaces the initial preview. Measure both columns in the same frame.
 await page.waitForFunction(() => {
  const element = document.querySelector('.detail-weight-overview');
  if (!element?.querySelector('.companion-remaining-track')) return false;
  const image = element.querySelector('img').getBoundingClientRect();
  const stats = element.querySelector('.detail-summary-stats').getBoundingClientRect();
  return image.width > 0 && image.right <= stats.left && image.bottom > stats.top && stats.bottom > image.top;
 });
 const modal=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();report.push({device,theme,flow:'detail',violations:modal.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))});
 await page.screenshot({path:resolve(out,`${device}-${theme}-detail.png`)});
 if(device.startsWith('phone')) {
  const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  for(const name of ['grams','tare-grams']) {
   const input=page.locator(`.detail-modal input[name="${name}"]`);await input.click();
   const updatedGrams = name === 'grams' ? 975 : 220;
   if (smoke) await input.fill(String(updatedGrams));
   assert.ok(await input.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)>=16),`${device}: readable form text avoids Safari focus zoom`);
   await page.evaluate(()=>window.setKeyboardTestViewport({height:320,offsetTop:140}));await frame();
   const visible=()=>page.evaluate(name=>{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const close=rect('[data-action="close-detail"]');const body=rect('.detail-modal-body');const input=rect(`.detail-modal input[name="${name}"]`);
    return {closeTop:close.top,closeBottom:close.bottom,inputTop:input.top,inputBottom:input.bottom,bodyTop:body.top,bodyBottom:body.bottom,scale:visualViewport.scale};
   },name);
   let metrics=await visible();
   assert.ok(metrics.closeTop>=140&&metrics.closeBottom<=460,`${device}: Done stays visible above keyboard`);
   assert.ok(metrics.inputTop>=metrics.bodyTop-1&&metrics.inputBottom<=metrics.bodyBottom+1,`${device}: focused ${name} remains in the form scroller`);
   const endpoint=name==='grams'?'/weight':'/tare-weight';
   const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==='POST'),page.locator(`form[data-action="${name==='grams'?'update-weight-form':'update-tare-weight-form'}"] button[type="submit"]`).click()]);
   if (smoke) {
    assert.ok(response.ok(), `${name}: weight save succeeded`);
    assert.deepEqual(response.request().postDataJSON(), { grams: updatedGrams });
   }
   await page.waitForFunction(()=>!document.querySelector('.detail-modal input[name="grams"]').disabled);
   await page.locator('.overlay-feedback-header .status-line[data-tone="success"]').waitFor();await frame();metrics=await visible();
   assert.ok(metrics.closeTop>=140&&metrics.closeBottom<=460,`${device}: Done stays visible after saving ${name}`);
   await page.screenshot({path:resolve(out,`${device}-${theme}-keyboard-${name}.png`)});
   await page.evaluate(()=>window.setKeyboardTestViewport({height:innerHeight,offsetTop:0}));await frame();
  }
  // Close while an input is still focused and the keyboard viewport is small.
  const inventoryScrollY=await page.evaluate(()=>-parseFloat(document.body.style.top||'0'));
  await page.locator('.detail-modal input[name="tare-grams"]').click();
  await page.evaluate(()=>window.setKeyboardTestViewport({height:320,offsetTop:140}));await frame();
  await page.locator('[data-action="close-detail"]').click();await frame();
  assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--companion-overlay-height')),'');
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-inventoryScrollY)<=1,'inventory returns to its original scroll position');
  assert.equal(await page.evaluate(()=>document.activeElement?.matches('input,textarea')) ,false);
  await page.evaluate(()=>window.setKeyboardTestViewport({width:innerWidth,height:innerHeight,offsetTop:0,offsetLeft:0,scale:1}));await frame();
  await page.locator('.storage-shell .spool-list-row').first().click();await page.getByRole('dialog').waitFor();
  // Pinch remains available, including over the fixed header; body scrolling is still locked.
  const touch=await page.evaluate(()=>{
   const header=document.querySelector('.detail-panel-header');
   const fire=count=>{const e=new Event('touchmove',{bubbles:true,cancelable:true});Object.defineProperty(e,'touches',{value:Array(count).fill({})});header.dispatchEvent(e);return e.defaultPrevented;};
   return {single:fire(1),pinch:fire(2),action:getComputedStyle(document.querySelector('.detail-modal-backdrop')).touchAction};
  });assert.equal(touch.single,true);assert.equal(touch.pinch,false);assert.ok(touch.action.includes('pinch-zoom'));
  await page.evaluate(()=>window.setKeyboardTestViewport({width:innerWidth/1.25,height:440,offsetTop:20,offsetLeft:16,scale:1.25}));await frame();
  const zoomed=await page.locator('[data-action="close-detail"]').boundingBox();assert.ok(zoomed.x>=16&&zoomed.y>=20);
  assert.equal(await page.evaluate(()=>visualViewport.scale),1.25,'manual pinch zoom is preserved');
  await page.locator('[data-action="close-detail"]').click();await frame();
  assert.equal(await page.evaluate(()=>document.documentElement.style.getPropertyValue('--companion-overlay-height')),'');
  assert.equal(await page.evaluate(()=>document.body.style.position),'');
  await page.evaluate(()=>window.setKeyboardTestViewport({width:innerWidth,height:innerHeight,offsetTop:0,offsetLeft:0,scale:1}));await frame();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('.storage-shell .spool-list-row').first().click();await page.getByRole('dialog').waitFor();
  report.push({device,theme,flow:'keyboard-viewport',violations:[]});console.log(device,theme,'keyboard viewport and zoom OK');
 }
 await page.locator('[data-action="close-detail"]').click();
 await page.locator('[data-action="toggle-add-spool-form"]').click();
 await page.getByRole('dialog').waitFor();
 const closeTask = page.locator('[data-action="close-task-sheet"]');
 if (device.startsWith('phone')) {
  const checkTaskWidth = async flow => {
   const fits = await page.locator('.task-sheet-body').evaluate(body => body.scrollWidth <= body.clientWidth);
   assert.ok(fits, `${device}: ${flow} fits the sheet`);
  };
  await page.locator('.add-spool-selection-card .companion-spool-visual').waitFor();
  await checkTaskWidth('registration');
  const catalogInput = page.locator('#companion-filament-catalog-search');
  await catalogInput.fill('blue ASA');
  const matched = page.locator('.add-spool-catalog-row');
  assert.equal(await matched.count(), 1);
  assert.match(await matched.innerText(), /#256D85/i);
  await catalogInput.fill('#256d85');
  assert.equal(await matched.count(), 1);
  await checkTaskWidth('catalog search');
  await page.screenshot({path:resolve(out,`${device}-${theme}-catalog-search.png`)});
  await page.locator('[data-action="clear-catalog-search"]').click();
  assert.equal(await catalogInput.inputValue(), '');
  assert.ok(await catalogInput.evaluate(field => document.activeElement === field));
  assert.ok(await matched.count() > 1);
  const queue = page.locator('[data-collapsible="wishlist-queue"]');
  assert.equal(await queue.locator('.wishlist-count').innerText(), String(seed.wishlist_items.length));
  await queue.locator('summary').first().click();
  const receipt = queue.locator('.wishlist-receipt-form').filter({has:page.locator('[data-action="wishlist-receive-all"]')}).first();
  const quantities = queue.locator('[name="received-quantity"]');
  assert.equal(await queue.locator('[data-action="wishlist-receive-all"]').count(), 1);
  await receipt.locator('[data-action="wishlist-receive-all"]').click();
  assert.equal(await receipt.locator('[name="received-quantity"]').inputValue(), "2");
  assert.equal(await quantities.evaluateAll(fields => fields.filter(field => field.value === "1").length), 1);
  await receipt.evaluate(form => form.closest(".add-spool-wishlist-row").scrollIntoView({block:"center"}));
  await page.screenshot({path:resolve(out,`${device}-${theme}-purchase.png`)});
  await queue.locator('.wishlist-receipt-details summary').first().click();
  await checkTaskWidth('purchase details');
  await closeTask.click();
  await page.locator('[data-action="set-root-flow"][data-root-flow="printers"]').filter({visible:true}).first().click();
  await page.locator('[data-printer-task-mode="update"]').first().click();
  await page.locator('.printer-saved-weight .companion-remaining-track').waitFor();
  await checkTaskWidth('printer weight');
  await closeTask.click();
  await page.locator('[data-action="start-printer-slot-assignment"]').first().click();
  await page.locator('.printer-picker-row .companion-spool-visual').first().waitFor();
  await checkTaskWidth('slot picker');
 }
 await closeTask.click();
 if(theme==='auto'){await page.emulateMedia({colorScheme:'light'});await page.waitForFunction(()=>document.documentElement.dataset.resolvedTheme==='light');}
 if(device==='phone' && (theme==='dark'||theme==='light')) {
  authenticated=false;await page.reload();await page.locator('.pairing-card').waitFor();assert.equal(await page.locator('.spool-list-row').count(),0);
  const access=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();report.push({device,theme,flow:'access-required',violations:access.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))});
  await page.screenshot({path:resolve(out,`${device}-${theme}-access-required.png`)});
  await page.locator('#access-name').fill('Bjørns iPhone');await page.locator('[data-access-form="request"] button[type="submit"]').click();await page.locator('.access-waiting').waitFor();
  assert.equal(await page.locator('.spool-list-row').count(),0);await page.screenshot({path:resolve(out,`${device}-${theme}-access-pending.png`)});
  const pendingAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();report.push({device,theme,flow:'access-pending',violations:pendingAxe.violations});
  accessStatus='approved';await page.reload();await page.locator('#access-code').waitFor();await page.screenshot({path:resolve(out,`${device}-${theme}-access-code.png`)});
  const codeAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();report.push({device,theme,flow:'access-code',violations:codeAxe.violations});
  await page.locator('.access-fallback summary').click();
  await page.locator('#access-code').fill('000000');await page.locator('[data-access-form="confirm"] button').click();await page.locator('#access-feedback').filter({hasText:'2'}).waitFor();
  assert.equal(await page.locator('#access-code').getAttribute('aria-invalid'), 'true');
  assert.ok(await page.locator('.access-fallback[open]').isVisible(), 'Pairing help stays open after a failed code');
  await page.locator('.access-fallback summary').click();
  const invalidCode = await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa']).analyze();
  report.push({device,theme,flow:'access-error',violations:invalidCode.violations});
  await page.screenshot({path:resolve(out,`${device}-${theme}-access-error.png`)});
  await page.locator('#access-code').fill('482913');await page.locator('[data-access-form="confirm"] button').click();await page.locator('.storage-shell .spool-list-row').first().waitFor();
  for(const terminal of ['rejected','expired','locked']){
   authenticated=false;accessStatus=terminal;await page.reload();await page.locator('[data-access-form="request"]').waitFor();assert.equal(await page.locator('#access-code').count(),0);
  }
  accessStatus='pending';await page.reload();await page.locator('[data-access-action="cancel"]').click();await page.locator('[data-access-form="request"]').waitFor();
 }
 assert.deepEqual(errors,[]);
 }finally{await context.close();}
}}finally{await browser.close();await writeFile(resolve(out,'browser-report.json'),JSON.stringify(report,null,2)+'\n');}
assert.equal(report.filter(x=>x.violations.length).length,0,'Accessibility findings require review');
console.log('Companion layouts, themes, assets and overlays: OK');
