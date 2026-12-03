import { getCurrentWikiPage, getPageAttachments } from './actions.js';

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

function cleanLabel(node, extra = '') {
  const copy = node.cloneNode(true);
  const decorations = 'button,[aria-hidden="true"],.material-symbols-outlined,.header-link';
  for (const decoration of copy.querySelectorAll(decorations + extra)) decoration.remove();
  return copy.textContent.trim().replace(/\s+/g, ' ');
}

function reviewButton(text) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-outline-secondary btn-sm m-1';
  button.textContent = text;
  return button;
}

function addCopy(items, label, value) {
  const button = reviewButton(label);
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(value);
      status.textContent = 'Copied.';
    } catch {
      status.textContent = 'Clipboard access is unavailable.';
    }
  });
  items.before(button, status);
}

function addJump(items, dialog, text, target) {
  const item = document.createElement('li');
  const jump = reviewButton(text);
  jump.addEventListener('click', () => {
    dialog.close();
    if (!target.isConnected) return;
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  });
  item.append(jump);
  items.append(item);
}

export async function auditHeadings() {
  const { body, summary, items, dialog } = await openPageReview('Heading structure');
  if (!body) return;
  const headings = [...body.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  if (!headings.length) {
    summary.textContent = 'This page has no Markdown headings.';
    return;
  }
  const titles = new Set();
  const outline = [];
  let previous = 0;
  let topLevel = 0;
  let issues = 0;
  for (const heading of headings) {
    const level = Number(heading.tagName[1]);
    const title = cleanLabel(heading).replace(/^#+\s*/, '') || 'Untitled heading';
    const problems = [];
    if (level > previous + 1) problems.push('skips H' + (previous + 1));
    if (level === 1 && ++topLevel > 1) problems.push('additional H1');
    if (titles.has(title.toLocaleLowerCase())) problems.push('repeated heading');
    titles.add(title.toLocaleLowerCase());
    issues += problems.length;
    addJump(items, dialog, 'H' + level + ' ' + title + (problems.length ? ' (' + problems.join(', ') + ')' : ''), heading);
    const escapedTitle = title.replace(/[\\\[\]]/g, '\\$&');
    const entry = heading.id ? '[' + escapedTitle + '](#' + encodeURIComponent(heading.id) + ')' : escapedTitle;
    outline.push('  '.repeat(level - 1) + '- ' + entry);
    previous = level;
  }
  summary.textContent = headings.length + ' headings checked. ' + issues + ' structure issues.';
  addCopy(items, 'Copy Markdown outline', outline.join('\n'));
}

export async function reviewPageTasks() {
  const { body, summary, items, dialog } = await openPageReview('Page task overview');
  if (!body) return;

  const tasks = [...body.querySelectorAll('li input[type="checkbox"]')]
    .filter(input => !input.closest('pre,code'))
    .map(input => {
      const row = input.closest('li');
      return { row, done: input.checked, title: cleanLabel(row, ',input,ul,ol') || 'Untitled task' };
    });
  if (!tasks.length) {
    summary.textContent = 'This page has no Markdown tasks.';
    return;
  }

  const pending = tasks.filter(task => !task.done);
  const filter = document.createElement('label');
  filter.className = 'mb-2';
  const onlyOpen = document.createElement('input');
  onlyOpen.type = 'checkbox';
  onlyOpen.className = 'me-2';
  onlyOpen.checked = pending.length > 0;
  filter.append(onlyOpen, 'Show only open tasks');
  items.before(filter);
  if (pending.length) {
    addCopy(items, 'Copy open tasks as Markdown', pending.map(task => '- [ ] ' + task.title).join('\n'));
  }
  const render = () => {
    items.replaceChildren();
    summary.textContent = pending.length + ' open, ' + (tasks.length - pending.length) +
      ' completed, ' + tasks.length + ' total.' + (pending.length ? '' : ' All tasks are complete.');
    for (const task of onlyOpen.checked ? pending : tasks) {
      const prefix = task.done ? 'Completed task: ' : 'Open task: ';
      addJump(items, dialog, prefix + task.title, task.row);
    }
  };
  onlyOpen.addEventListener('change', render);
  render();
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
    try {
      const path = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';
      if (!path.startsWith('//') && !path.includes('\\')) paths.add(path);
    } catch { continue; }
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
    if (status === true) {
      available++;
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = path.split('/').map(encodeURIComponent).join('/');
      link.textContent = path;
      item.append(link);
      items.append(item);
    }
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
  const { summary, items, signal } = showReview('Attachment checksum');
  summary.textContent = 'Loading page attachments…';
  const attachments = new Map();
  for (const link of pageBody()?.querySelectorAll('a[href^="/attachment/"]') || []) {
    const match = link.getAttribute('href').match(/^\/attachment\/([a-f0-9]{24})$/);
    if (match) attachments.set(match[1], link.textContent.trim() || match[1]);
  }
  let loaded = false;
  try {
    const page = await getCurrentWikiPage(signal);
    if (page) {
      for (const { id, name } of await getPageAttachments(page._id, signal)) {
        attachments.set(id, name);
      }
      loaded = true;
    }
  } catch {
    if (signal.aborted) return;
  }
  if (!attachments.size) {
    summary.textContent = loaded ? 'This page has no attachments.' : 'Open a saved page you can access to list its attachments.';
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
