import { strict as a } from 'node:assert';
import test from 'node:test';
import { searchReadablePages } from '../src/local-search.js';
const rootId='0'.repeat(24), one='1'.repeat(24), two='2'.repeat(24);
const page=(id,path,body)=>({_id:id,path,revision:{body}});
const ok=x=>new Response(JSON.stringify(x),{status:200});
function get(lookup) {return (url, opts)=>{
  a.equal(opts.credentials,'same-origin');a.equal(opts.cache,'no-store');a.equal(opts.redirect,'error');
  const u=new URL(url,'https://wiki.invalid');a.equal(u.origin,'https://wiki.invalid');
  return lookup(u);
};}
const run=(q,f)=>searchReadablePages(q,new AbortController().signal,get(f));
test('a home-page body hit is live; listings cannot reveal restricted paths or body hints',async()=>{
 const result=await run('WeLCoMe',u=>{
  if (u.pathname.endsWith('/list')) return ok({pages:[page(one,'/WelcomeRestricted','Welcome'),page(two,'/WelcomeWrongId','Welcome')],totalCount:2});
  if(u.searchParams.has('path')) return ok({page:page(rootId,'/','# Welcome to the wiki')});
  if (u.searchParams.get('pageId')===one) return new Response(null,{status:403});
  return ok({page:page(one,'/WelcomeMismatched','Welcome')});
 });
 a.deepEqual(result.hits.map(h=>h.path),['/']);a.match(result.hits[0].excerpt,/Welcome/);a.equal(result.partial,false);
});
test('literal query metacharacters do not become a regex; scope and no-match are exact',async()=>{
 const f=u=>u.pathname.endsWith('/list')?ok({pages:[{_id:one},{_id:two}],totalCount:2}):ok({page:u.searchParams.has('path')?page(rootId,'/','hello'):u.searchParams.get('pageId')===one?page(one,'/A/X','<a.*>'):page(two,'/AB','<a.*>')});
 a.deepEqual((await run('prefix:/A <a.*>',f)).hits.map(h=>h.path),['/A/X']);
 a.equal((await run('[not-a-regex',f)).hits.length,0);
});
test('failed session/list fetch is not false zero; oversized responses explicitly mark incomplete',async()=>{
 await a.rejects(run('x',()=>new Response(null,{status:401})),/401/);
 const f=u=>u.searchParams.has('path')?new Response('x'.repeat(550000)):ok({pages:[],totalCount:0});
 const r=await run('anything',f);a.equal(r.partial,true);a.equal(r.hits.length,0);
 await a.rejects(run('x'.repeat(161),()=>{throw Error('must not fetch')}),/160/);
});
test('limits candidates and bounds simultaneous page reads',async()=>{
 let max=0, reads=0, active=0;
 const f=async u=>{
  if(u.pathname.endsWith('/list')){const p=Number(u.searchParams.get('page'));return ok({pages:Array.from({length:20},(_,n)=>({_id:(p*20+n).toString(16).padStart(24,'0')})),totalCount:2000});}
  reads++;max=Math.max(max,++active);await new Promise(r=>setTimeout(r,1));active--;
  return ok({page:page(u.searchParams.get('pageId')||rootId,'/','not a match')});
 };
 const r=await run('zilch',f);a.equal(r.partial,true);a.equal(max,3);a.equal(reads,101);
});
