import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Run the same browser adapter that ships in the app without loading desktop-only imports.
const source = readFileSync(new URL('../src/window.js', import.meta.url), 'utf8');
const handlers = source.slice(source.indexOf('function visiblePagePathInput()'), source.indexOf('self.setMenus('));
function fixture(alreadyOpen) {
  const seen = [];
  let open = alreadyOpen;
  const input = {isConnected:true, getClientRects:()=>open?[1]:[], closest:()=>null, focus:()=>seen.push('focus')};
  const toggle = {getClientRects:()=>[1], getAttribute:()=>false, click:()=>seen.push('toggle')};
  const menu = visible => ({textContent:'By path',getClientRects:()=>visible?[1]:[],click:()=>{ seen.push(visible?'visible':'hidden'); open=true; }});
  const document = {querySelector:()=>toggle,querySelectorAll:s=>s.includes('dropdown-item')?[menu(false),menu(true)]:[input]};
  const fn = vm.runInNewContext(handlers+';openPageCreation', {document, getComputedStyle:()=>({visibility:'visible'}), pageCreationLabels:new Set(['By path']), setTimeout, showStatus:()=>seen.push('error')});
  return {fn,seen};
}
test('existing frontmost page-path dialog gets focus without reopening the covered toolbar',async()=>{
  const f=fixture(true);await f.fn();assert.deepEqual(f.seen,['focus']);
});
test('after search navigation, skip stale hidden menu option and focus the active path field',async()=>{
  const f=fixture(false);await f.fn();assert.deepEqual(f.seen,['toggle','visible','focus']);
});
