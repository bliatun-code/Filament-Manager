import assert from 'node:assert/strict';
import test from 'node:test';
import {createAccessRecoveryController,renderAccessRecovery,suggestedDeviceName} from './companion_access_recovery.js';
import { escapeHtml } from './formatters.js';

test('device hints are editable suggestions, not browser identity or a user-assigned phone name',()=>{
 assert.equal(suggestedDeviceName('Mozilla iPhone Safari/1'),'Safari iPhone');
 assert.equal(suggestedDeviceName('Mozilla Macintosh Chrome/1 Safari/1'),'Chrome Mac');
});

test('recovery renders device names as escaped input values regardless of tag casing', () => {
  for (const tag of ['script', 'SCRIPT', 'ScRiPt']) {
    const deviceName = `A&B's "><${tag}>bad</${tag}>`;
    const expected = `A&amp;B&#39;s &quot;&gt;&lt;${tag}&gt;bad&lt;/${tag}&gt;`;
    const html = renderAccessRecovery({ recovery: { deviceName }, escapeHtml });
    assert.ok(html.includes(`value="${expected}"`), `escaped device name for ${tag}`);
    assert.equal(html.includes(`<${tag}>`), false);
  }
});

test('recovery keeps the one-time code confined to the approved step', () => {
  const render = status => renderAccessRecovery({ recovery: { status }, escapeHtml });
  const idle = render('idle');
  assert.match(idle, /data-access-form="request"/);
  assert.doesNotMatch(idle, /autocomplete="one-time-code"/);

  const pending = render('pending');
  assert.match(pending, /Request sent/);
  assert.doesNotMatch(pending, /<form/);

  const approved = render('approved');
  assert.match(approved, /autocomplete="one-time-code"/);
  assert.match(approved, /inputmode="numeric"/);
  assert.match(approved, /maxlength="6"/);

  const locked = render('locked');
  assert.match(locked, /Three incorrect attempts/);
  assert.doesNotMatch(locked, /one-time-code/);
});

test('the controller polls using same-origin cookies, handles wrong codes and resumes after confirmation',async()=>{
 const calls=[];const state={locale:'en',apiReady:false};let authenticated=0;let renders=0;
 const replies=[{status:'pending'},{status:'approved',attempts_remaining:3},{status:'approved',attempts_remaining:2},{status:'approved',attempts_remaining:2},{ok:true,csrf_token:'new'}];
 const controller=createAccessRecoveryController({state,render:()=>renders++,onAuthenticated:async()=>{authenticated++;state.apiReady=true;},setTimer:()=>1,clearTimer:()=>{},fetchImpl:async(url,init)=>{calls.push({url,init});return{ok:true,json:async()=>replies.shift()};}});
 await controller.submit('request','My iPhone');assert.equal(state.accessRecovery.status,'pending');
 await controller.restore();assert.equal(state.accessRecovery.status,'approved');
 await controller.submit('confirm','123456');assert.equal(state.accessRecovery.attemptsRemaining,2);assert.match(state.accessRecovery.error,/2/);assert.equal(authenticated,0);
 await controller.restore();assert.match(state.accessRecovery.error,/2/,'polling keeps the useful incorrect-code feedback');
 await controller.submit('confirm','654321');assert.equal(authenticated,1);assert.equal(state.apiReady,true);assert.ok(renders>0);
 for(const {url,init}of calls){assert.equal(init.credentials,'same-origin');assert.equal(init.headers['x-bfm-access-request'],'1');assert.doesNotMatch(url,/\?/);assert.doesNotMatch(init.body||'',/secret|csrf|credential/);}
});
test('cancel wins over an in-flight status response and a missing request expires safely',async()=>{
 let resolveStatus;const state={locale:'en',apiReady:false,accessRecovery:{status:'pending'}};
 const controller=createAccessRecoveryController({state,render:()=>{},onAuthenticated:async()=>{},setTimer:()=>1,clearTimer:()=>{},fetchImpl:async(url)=>url.endsWith('/status')?new Promise(resolve=>{resolveStatus=resolve;}):{ok:true,json:async()=>({status:'cancelled'})}});
 const polling=controller.restore();await controller.cancel();resolveStatus({ok:true,json:async()=>({status:'approved'})});await polling;
 assert.equal(state.accessRecovery.status,'cancelled');
 const second={locale:'en',apiReady:false,accessRecovery:{status:'pending'}};
 const missing=createAccessRecoveryController({state:second,render:()=>{},onAuthenticated:async()=>{},setTimer:()=>1,clearTimer:()=>{},fetchImpl:async()=>({ok:false,status:401,json:async()=>({})})});
 await missing.restore();assert.equal(second.accessRecovery.status,'expired');
});

test('code feedback is adjacent to the input and distinguishes an invalid code from a connection issue', () => {
  const render = errorKind => renderAccessRecovery({
    recovery: { status: 'approved', error: 'Try again', errorKind },
    escapeHtml: String,
  });
  const invalid = render('code');
  assert.match(invalid, /aria-invalid="true" aria-describedby="access-hint access-feedback"/);
  assert.equal((invalid.match(/id="access-feedback"/g) || []).length, 1);
  assert.ok(invalid.indexOf('id="access-feedback"') < invalid.indexOf('type="submit"'));
  assert.match(render('network'), /aria-invalid="false"/);
  assert.match(invalid, /data-collapsible="access-fallback"/);
});

test('a failed connection displays localized feedback without exposing the browser error', async () => {
  const state = { locale: 'nb', apiReady: false };
  const controller = createAccessRecoveryController({
    state, render() {}, onAuthenticated() {}, setTimer: () => 1,
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  });
  await controller.submit('request', 'Phone');
  assert.equal(state.accessRecovery.errorKind, 'network');
  assert.ok(state.accessRecovery.error);
  assert.doesNotMatch(state.accessRecovery.error, /Failed to fetch/);
});

test('expiry clears the old code and its remaining-attempts message', async () => {
  const recovery = { status: 'approved', code: '000000', errorKind: 'code', error: 'Incorrect code' };
  const controller = createAccessRecoveryController({
    state: { locale: 'en', apiReady: false, accessRecovery: recovery },
    render() {}, onAuthenticated() {},
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
  });
  await controller.restore();
  assert.equal(recovery.status, 'expired');
  assert.equal(recovery.code, '');
  assert.equal(recovery.error, '');
});
