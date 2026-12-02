let active;

function pageBody() {
  const editor = document.querySelector('[data-testid="page-editor-preview-body"] .wiki');
  if (editor?.getBoundingClientRect().width) return editor;
  return [...document.querySelectorAll('.wiki:not(.comment)')].find(node =>
    !node.closest('aside,nav,[data-testid="grw-sidebar-contents"]') && node.getBoundingClientRect().width > 0);
}

function showReview(title) {
  active?.abort.abort();
  active?.dialog.remove();
  const abort = new AbortController();
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-labelledby', 'dopame-review-title');
  dialog.style.cssText = 'max-inline-size:min(42rem,90vw);max-block-size:75vh;overflow:auto;border:1px solid #8391a6;border-radius:.75rem;padding:1.5rem;background:#fff;color:#182335';
  const heading = document.createElement('h2');
  heading.id = 'dopame-review-title';
  heading.textContent = title;
  const summary = document.createElement('p');
  summary.setAttribute('role', 'status');
  const items = document.createElement('ul');
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close review';
  close.className = 'btn btn-secondary btn-sm';
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    abort.abort();
    dialog.remove();
    if (active?.dialog === dialog) active = undefined;
  }, { once: true });
  dialog.append(heading, summary, items, close);
  document.body.append(dialog);
  dialog.showModal();
  active = { dialog, abort };
  return { summary, items, signal: abort.signal };
}

function list(items, text) {
  const item = document.createElement('li');
  item.textContent = text;
  items.append(item);
}

export function auditHeadings() {
  const body = pageBody();
  const { summary, items } = showReview('Heading structure');
  if (!body) {
    summary.textContent = 'Open a wiki page first.';
    return;
  }
  const headings = [...body.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  let previous = 0;
  let issues = 0;
  for (const heading of headings) {
    const level = Number(heading.tagName[1]);
    if (level > previous + 1) {
      const label = heading.cloneNode(true);
      for (const decoration of label.querySelectorAll('button,[aria-hidden="true"],.material-symbols-outlined,.header-link')) {
        decoration.remove();
      }
      const title = label.textContent.trim().replace(/^#+\s*/, '');
      list(items, 'H' + level + ' “' + title + '” skips H' + (previous + 1) + '.');
      issues++;
    }
    previous = level;
  }
  summary.textContent = headings.length + ' headings checked. ' + issues + ' skipped levels.';
}

export async function checkLinks() {
  const body = pageBody();
  const { summary, items, signal } = showReview('Internal link check');
  if (!body) {
    summary.textContent = 'Open a wiki page first.';
    return;
  }
  const paths = new Set();
  for (const link of body.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (href.startsWith('#')) continue;
    let url;
    try { url = new URL(href, location.href); } catch { continue; }
    if (url.origin !== location.origin ||
        /^\/(?:_|(?:attachment|download|static|images|admin|me|login|installer|share|trash|tags)(?:\/|$))/.test(url.pathname)) continue;
    try { paths.add(decodeURIComponent(url.pathname)); } catch { continue; }
  }
  const selected = [...paths].slice(0, 30);
  if (!selected.length) {
    summary.textContent = 'This page contains no internal wiki links to check.';
    return;
  }
  summary.textContent = 'Checking ' + selected.length + ' internal links…';
  let available = 0;
  let inconclusive = 0;
  for (const path of selected) {
    if (signal.aborted) return;
    let status;
    try {
      const response = await fetch('/_api/v3/page/exist?path=' + encodeURIComponent(path), {
        signal,
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (response.ok) status = (await response.json()).isExist;
    } catch {
      if (signal.aborted) return;
    }
    if (status === true) available++;
    else if (status === false) list(items, path + ' — Missing or inaccessible');
    else {
      inconclusive++;
      list(items, path + ' — Could not verify');
    }
  }
  summary.textContent = 'Checked ' + selected.length + ' of ' + paths.size + ' links. ' + available +
    ' available, ' + (selected.length - available - inconclusive) + ' missing or inaccessible, ' +
    inconclusive + ' could not be verified.';
}

export function checkAttachments() {
  const body = pageBody();
  const { summary, items, signal } = showReview('Attachment checksum');
  const attachments = new Map();
  for (const link of body?.querySelectorAll('a[href^="/attachment/"]') || []) {
    const match = link.getAttribute('href').match(/^\/attachment\/([a-f0-9]{24})$/);
    if (match) attachments.set(match[1], link.textContent.trim() || match[1]);
  }
  if (!attachments.size) {
    summary.textContent = 'Insert an attachment link in the page before checking its checksum.';
    return;
  }

  summary.textContent = 'Select an attachment to calculate its SHA-256 checksum.';
  const holder = document.createElement('li');
  holder.style.listStyle = 'none';
  const label = document.createElement('label');
  label.textContent = 'Attachment';
  label.htmlFor = 'dopame-attachment-to-hash';
  const select = document.createElement('select');
  select.id = label.htmlFor;
  select.className = 'form-select my-2';
  for (const [id, name] of attachments) {
    select.append(new Option(name, id));
  }
  const run = document.createElement('button');
  run.type = 'button';
  run.textContent = 'Calculate SHA-256';
  run.className = 'btn btn-primary btn-sm';
  const digest = document.createElement('output');
  digest.style.cssText = 'display:block;margin:1em 0;overflow-wrap:anywhere';
  digest.setAttribute('aria-live', 'polite');
  run.addEventListener('click', async () => {
    run.disabled = true;
    digest.textContent = '';
    summary.textContent = 'Reading attachment…';
    try {
      const result = await fetch('/__dopame/attachment-checksum?id=' + encodeURIComponent(select.value), {
        credentials: 'same-origin',
        signal,
      });
      const data = await result.json();
      if (!result.ok) {
        summary.textContent = data.error || 'The attachment could not be verified.';
        return;
      }
      summary.textContent = data.bytes + ' bytes verified.';
      digest.textContent = data.sha256;
    } catch {
      if (!signal.aborted) summary.textContent = 'The attachment could not be verified.';
    } finally {
      run.disabled = false;
    }
  });
  holder.append(label, select, run, digest);
  items.append(holder);
}
