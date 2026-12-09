// Search only through public, viewer-authorized GROWI endpoints. No global index or cache.
const caps = { pages: 100, batch: 20, simultaneous: 3, bytes: 8 * 1024 * 1024, response: 512 * 1024, hits: 30 };
const idPattern = /^[0-9a-f]{24}$/;
class Limit extends Error {}
function checkedPath(s) {
  return typeof s === 'string' && s.startsWith('/') && !s.startsWith('//') && !/[\\?#\x00-\x1f]/.test(s);
}
async function readJson(url, signal, budget, fetcher, single) {
  const r = await fetcher(url, { signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
  if (single && [403, 404].includes(r.status)) { await r.body?.cancel(); return null; }
  if (!r.ok) { await r.body?.cancel(); throw new Error('Unable to read pages in this GROWI session (HTTP ' + r.status + ').'); }
  const reader = r.body.getReader(), text = new TextDecoder();
  let out = '', bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(out + text.decode());
      bytes += value.byteLength; budget.remaining -= value.byteLength;
      if (bytes > caps.response || budget.remaining < 0) { await reader.cancel(); throw new Limit(); }
      out += text.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}
export async function searchReadablePages(raw, signal, fetcher = fetch) {
  let term = raw.trim();
  const prefix = /^prefix:(\/\S*)\s+/.exec(term);
  if (prefix) term = term.slice(prefix[0].length).trim();
  if (term.startsWith('"') && term.endsWith('"') && term.length > 1) term = term.slice(1, -1).trim();
  if (!term || term.length > 160) throw new Error('Enter a search term between 1 and 160 characters.');
  const needle = term.toLowerCase(), scope = prefix?.[1] || '/';
  if (!checkedPath(scope)) throw new Error('Invalid page scope.');
  const hits = [], seen = new Set(), budget = { remaining: caps.bytes };
  let partial = false, scanned = 0, rootSeen = false;
  const match = async (source) => {
    let obj;
    try { obj = await readJson('/_api/v3/page?' + source, signal, budget, fetcher, true); }
    catch (e) { if (e instanceof Limit) {partial = true;return;} throw e; }
    const p = obj?.page;
    if (!p || !idPattern.test(p._id || '') || !checkedPath(p.path) || typeof p.revision?.body !== 'string') return;
    if (source.startsWith('pageId=') && p._id !== source.slice(7)) return;
    if (source === 'path=%2F' && p.path !== '/') return;
    if (scope !== '/' && p.path !== scope && !p.path.startsWith(scope.replace(/\/$/, '') + '/')) return;
    if (seen.has(p._id)) return;
    seen.add(p._id); scanned++;
    const body = p.revision.body, pos = body.toLowerCase().indexOf(needle);
    if (!p.path.toLowerCase().includes(needle) && pos < 0) return;
    hits.push({ path: p.path, id: p._id, excerpt: body.slice(Math.max(0, pos - 38), Math.max(0, pos) + Math.min(term.length, 90) + 58).replace(/\s+/g, ' ').trim() });
  };
  if (scope === '/') { await match('path=%2F'); rootSeen = true; }
  let consumed = 0;
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    if (budget.remaining <= 0 || hits.length >= caps.hits) { partial = true; break; }
    let list;
    try { list = await readJson('/_api/v3/pages/list?' + new URLSearchParams({ path: scope, limit: String(caps.batch), page: String(page) }), signal, budget, fetcher, false); }
    catch (e) { if (e instanceof Limit) {partial = true;break;} throw e; }
    if (!Array.isArray(list.pages)) throw new Error('Unexpected GROWI page-list response.');
    const rows = list.pages.slice(0, caps.batch);
    for (let i = 0; i < rows.length; i += caps.simultaneous) {
      if (budget.remaining <= 0 || hits.length >= caps.hits) { partial = true; break; }
      const group = rows.slice(i, i + caps.simultaneous).filter(p => idPattern.test(p?._id || '') && !(rootSeen && p.path === '/') && !seen.has(p._id));
      await Promise.all(group.map(p => match('pageId=' + p._id)));
    }
    consumed += rows.length;
    if (rows.length < caps.batch || (Number.isFinite(list.totalCount) && consumed >= list.totalCount)) break;
    if (consumed >= caps.pages) { partial = true; break; }
  }
  if (hits.length > caps.hits) partial = true;
  return { hits: hits.sort((a,b) => a.path.localeCompare(b.path)).slice(0,caps.hits), partial, scanned };
}

let active;
export function updateLocalSearch() {
  const head = location.pathname === '/_search' && [...document.querySelectorAll('h1')].find(h => h.textContent.trim() === 'Search service is not configured in this system.');
  const query = new URLSearchParams(location.search).get('q') || '';
  if (active && (!head || active.head !== head || active.query !== query || !active.panel.isConnected)) {
    active.controller.abort(); active.panel.remove(); active.head.hidden = false; active = undefined;
  }
  if (!head || active) return;
  const panel = document.createElement('section'), controller = new AbortController();
  active = { head, query, panel, controller }; head.after(panel); head.hidden = true;
  const make = (tag, str) => {const e=document.createElement(tag);e.textContent=str;return e;};
  panel.setAttribute('aria-label','Local wiki search');
  panel.append(make('h1','Search wiki pages'),make('p','Local search of readable paths and Markdown; no external index.'));
  const form = document.createElement('form'); form.action='/_search'; form.method='get';
  const input=document.createElement('input'); input.type='search'; input.name='q';input.value=query;input.maxLength=160;input.setAttribute('aria-label','Search wiki pages');
  const submit=make('button','Search pages');submit.type='submit'; form.append(input,submit); panel.append(form);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const url='/_search?'+new URLSearchParams({q:input.value.trim()});
    // The native WebView doesn't navigate plain GET forms. Use GROWI's existing router.
    if (window.next?.router?.push) {
      window.next.router.push(url).then(updateLocalSearch).catch(()=>{ location.assign(url); });
    } else { location.assign(url); }
  });
  const status=make('p',query.trim()?'Searching readable wiki pages…':'Enter a word or phrase.');status.setAttribute('role','status'); panel.append(status);
  if (!query.trim()) return;
  const ul=document.createElement('ul');panel.append(ul);
  const timeout=setTimeout(()=>{ if (!controller.signal.aborted) {controller.abort();status.textContent='Search timed out. Please try a narrower page scope.';} },30000);
  searchReadablePages(query,controller.signal).then(({hits,partial})=>{
    if(controller.signal.aborted) return;
    for (const h of hits) { const li=document.createElement('li'),a=make('a',h.path);a.href='/'+h.id;li.append(a,make('p',h.excerpt));ul.append(li); }
    status.textContent=(hits.length ? hits.length+' matching page(s).' : partial ? 'No matching pages in the portion searched.' : 'No matching pages.') + (partial?' Partial results: the local scan reached a safety limit.':'');
  }).catch(e=>{if (!controller.signal.aborted) status.textContent=e.message || 'Unable to read pages in this GROWI session.';}).finally(()=>clearTimeout(timeout));
}
