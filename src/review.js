let active;

function pageBody() {
  const editor = document.querySelector('[data-testid="page-editor-preview-body"] .wiki');
  const bodies = [editor, ...document.querySelectorAll('.wiki:not(.comment)')];
  return bodies.find(node => node &&
    !node.closest('aside,nav,[data-testid="grw-sidebar-contents"]') &&
    node.getBoundingClientRect().width > 0 &&
    (node.textContent.trim() || node.querySelector('img,table,input')));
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
  return { summary, items, dialog, signal: abort.signal };
}

async function openPageReview(title) {
  const review = showReview(title);
  review.summary.textContent = 'Waiting for the wiki page…';
  for (let attempt = 0; attempt < 25 && !review.signal.aborted; attempt++) {
    const body = pageBody();
    if (body) return { ...review, body };
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!review.signal.aborted) review.summary.textContent = 'Open a wiki page with rendered content.';
  return review;
}

function list(items, text) {
  const item = document.createElement('li');
  item.textContent = text;
  items.append(item);
}

export async function auditHeadings() {
  const { body, summary, items } = await openPageReview('Heading structure');
  if (!body) return;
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

export async function reviewPageTasks() {
  const { body, summary, items, dialog } = await openPageReview('Page task overview');
  if (!body) return;

  const tasks = [...body.querySelectorAll('li input[type="checkbox"]')].filter(input =>
    !input.closest('pre,code') && input.closest('li'));
  if (!tasks.length) {
    summary.textContent = 'This page has no Markdown tasks.';
    return;
  }

  const pending = tasks.filter(input => !input.checked);
  summary.textContent = pending.length + ' open, ' + (tasks.length - pending.length) +
    ' completed, ' + tasks.length + ' total.';
  for (const [index, task] of pending.entries()) {
    const row = task.closest('li');
    const copy = row.cloneNode(true);
    for (const nested of copy.querySelectorAll('input,ul,ol,button,[aria-hidden="true"]')) nested.remove();
    const title = copy.textContent.trim().replace(/\s+/g, ' ') || 'Untitled task';
    const item = document.createElement('li');
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'btn btn-link text-start';
    jump.textContent = title;
    jump.setAttribute('aria-label', 'Open task ' + (index + 1) + ': ' + title);
    jump.addEventListener('click', () => {
      dialog.close();
      if (!row.isConnected) return;
      if (!row.hasAttribute('tabindex')) row.tabIndex = -1;
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'center' });
    });
    item.append(jump);
    items.append(item);
  }
}

export async function checkLinks() {
  const { body, summary, items, signal } = await openPageReview('Internal link check');
  if (!body) return;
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

export async function checkAttachments() {
  const { body, summary, items, signal } = await openPageReview('Attachment checksum');
  if (!body) return;
  const attachments = new Map();
  for (const link of body.querySelectorAll('a[href^="/attachment/"]')) {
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
