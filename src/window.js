import { open } from 'acde:open';
import self from 'acde:window';
import { updateLocalSearch } from './local-search.js';
import { exposeFolderImport } from './folder-import.js';
import { registerWikiActions } from './actions.js';
import { exportMarkdown, importMarkdown } from './markdown.js';
import { auditHeadings, checkAttachments, checkLinks, reviewPageTasks } from './review.js';

const pageCreationLabels = new Set([
  'Open new page create modal',
  '新規ページ作成モーダルを表示',
  '새 페이지 생성 모달 열기',
  '打开新页面创建模式',
  'Modale de création de page',
]);

function showStatus(message) {
  let status = document.getElementById('dopame-wiki-status');
  if (!status) {
    status = document.createElement('p');
    status.id = 'dopame-wiki-status';
    status.className = 'alert alert-warning py-2 m-2';
    status.setAttribute('role', 'status');
    document.body.prepend(status);
  }
  status.textContent = message;
}

async function openWiki(path = location.pathname + location.hash, signal) {
  const readyToken = 'gw' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  await open('growi', { kind: 'open-wiki-page', path, readyToken }, { newWindow: true });
  if (!signal) return;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const res = await fetch('/__dopame/window-ready?token=' + encodeURIComponent(readyToken), { cache: 'no-store', signal });
      if (res.status === 204) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 350));
  }
}

function openAnotherWindow() {
  return openWiki().catch(() => showStatus('Could not open another GROWI window.'));
}

function visiblePagePathInput() {
  return [...document.querySelectorAll('[data-testid="row-create-page-under-below"] input[type="text"]')]
    .find(input => input.isConnected && input.getClientRects().length &&
      !input.closest('[aria-hidden="true"], [inert]') && getComputedStyle(input).visibility !== 'hidden');
}

async function openPageCreation() {
  // Returning from search can leave a live create dialog in front of the toolbar.
  // Reuse it rather than toggling a second menu underneath its backdrop.
  const existing = visiblePagePathInput();
  if (existing) { existing.focus(); return; }
  const toggle = document.querySelector('[data-testid="grw-page-create-button-dropend-toggle"]');
  if (toggle && toggle.getClientRects().length) {
    if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
    const selector = '[data-testid="grw-page-create-button-dropend-menu"] button.dropdown-item';
    for (let attempt = 0; attempt < 20; attempt++) {
      const createByPath = [...document.querySelectorAll(selector)]
        .find(item => pageCreationLabels.has(item.textContent.trim()));
      if (createByPath && createByPath.getClientRects().length) {
        createByPath.click();
        for (let frame = 0; frame < 60; frame++) {
          const input = visiblePagePathInput();
          if (input) { input.focus(); return; }
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  showStatus('Sign in and open the wiki sidebar to create a page by path.');
}

self.setMenus([{
  id: 'wiki',
  label: 'Wiki',
  items: [
    { id: 'create-by-path', label: 'Create page by path', onSelect: openPageCreation },
    { id: 'new-window', label: 'Open another GROWI window', onSelect: openAnotherWindow },
    { id: 'database', label: 'Database connection…', onSelect: () => {
      if (document.querySelector('[data-testid="page-editor"] .cm-content')?.getClientRects().length) {
        showStatus('Save your edits and return to View before opening database settings.');
        return;
      }
      location.assign('/__dopame/database');
    } },
    { type: 'separator' },
    { id: 'check-links', label: 'Check internal links', onSelect: checkLinks },
    { id: 'audit-headings', label: 'Check heading structure', onSelect: auditHeadings },
    { id: 'attachment-checksum', label: 'Verify attachment checksum', onSelect: checkAttachments },
    { id: 'page-tasks', label: 'Review page tasks', onSelect: reviewPageTasks },
    { type: 'separator' },
    { id: 'export-markdown', label: 'Export page as Markdown', onSelect: exportMarkdown },
    { id: 'import-markdown', label: 'Import Markdown as a page', onSelect: importMarkdown },
  ],
}]);

let actionsRegistered = Promise.resolve();
let pendingNavigation = false;
const readyTokenPattern = /^[A-Za-z0-9_-]{8,80}$/;

function persistReadyToken(readyToken, targetPath) {
  if (typeof readyToken !== 'string' || !readyTokenPattern.test(readyToken)) return;
  try {
    sessionStorage.setItem('dopame-growi-ready-token', readyToken);
    sessionStorage.setItem('dopame-growi-ready-target', targetPath.split('#')[0]);
  } catch {}
}

async function signalWindowReady(tok) {
  if (typeof tok !== 'string' || !readyTokenPattern.test(tok)) return;
  try {
    sessionStorage.removeItem('dopame-growi-ready-token');
    sessionStorage.removeItem('dopame-growi-ready-target');
    await actionsRegistered;
    await fetch('/__dopame/window-ready?token=' + encodeURIComponent(tok), { method: 'POST', cache: 'no-store' });
  } catch {}
}

self.on('request', async request => {
  const path = request.path;
  const readyToken = request.readyToken;
  if (request.kind !== 'open-wiki-page' || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') ||
      path.includes('\\')) return;
  if (path !== location.pathname + location.hash) {
    pendingNavigation = true;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !window.next?.router?.push) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (window.next?.router?.push) {
      try {
        await window.next.router.push(path);
        pendingNavigation = false;
      } catch {
        persistReadyToken(readyToken, path);
        location.assign(path);
        return;
      }
    } else {
      persistReadyToken(readyToken, path);
      location.assign(path);
      return;
    }
  }
  await signalWindowReady(readyToken);
});

const names = {
  '#tiUsername': 'User ID',
  '#tiUsernameForLogin': 'Username or email',
  '#tiPasswordForLogin': 'Password',
  '#tiName': 'Name',
  '#tiEmail': 'Email',
  '#tiPassword': 'Password',
  'form:has(#tiUsername) button.btn-register[type=submit]': 'Create',
  '[data-testid="grw-page-create-button"] .btn-group > button': 'Create page',
  '[data-testid="row-create-page-under-below"] input[type="text"]': 'New page path',
  '[data-testid="btn-create-page-under-below"]': 'Create page at this path',
  '#grw-page-editor-mode-manager [data-testid="editor-button"]': 'Edit wiki page',
  '[data-testid="page-editor"] .cm-content[contenteditable="true"]': 'Markdown editor',
  '[data-testid="page-editor"] button[class*="btn-attachment-toggle"]': 'Attachment options',
  '[data-testid="save-page-btn"]': 'Save wiki page',
  '[data-testid="open-comment-editor-button"]': 'Add a comment',
  '[data-testid="comment-submit-button"]': 'Post comment',
  '[data-testid="personal-dropdown-button"]': 'Open user menu',
  '[data-testid="logout-button"]': 'Sign out',
  'a.attachment-download': 'Download attachment',
  'button.attachment-delete': 'Remove attachment',
  '.comment-form .cm-content[contenteditable="true"]': 'Comment text',
};

function nameControls() {
  updateLocalSearch();
  for (const [selector, name] of Object.entries(names)) {
    for (const element of document.querySelectorAll(selector)) {
      if (!element.hasAttribute('aria-label')) element.setAttribute('aria-label', name);
    }
  }
  for (const icon of document.querySelectorAll('#grw-page-editor-mode-manager button .material-symbols-outlined, form:has(#tiUsername) button.btn-register .material-symbols-outlined, [data-testid="page-editor"] .dropzone button .material-symbols-outlined')) {
    if (!icon.hasAttribute('aria-hidden')) icon.setAttribute('aria-hidden', 'true');
  }
  for (const toggle of document.querySelectorAll('[data-testid="grw-pagetree-item-container"] button.btn-triangle')) {
    const page = toggle.closest('[data-testid="grw-pagetree-item-container"]').querySelector('a[href]');
    const title = page?.textContent.trim();
    if (!toggle.hasAttribute('aria-label')) toggle.setAttribute('aria-label', title ? 'Toggle child pages for ' + title : 'Toggle child pages');
  }
  const pagePathForm = document.querySelector('[data-testid="row-create-page-under-below"]');
  const createDialog = pagePathForm?.closest('[role="dialog"]');
  if (createDialog && !createDialog.hasAttribute('aria-label')) {
    createDialog.setAttribute('aria-label', 'Create a wiki page');
  }
  const modes = document.getElementById('grw-page-editor-mode-manager');
  const wikiBody = document.querySelector('.wiki:not(.comment)');
  let controls = document.getElementById('dopame-wiki-page-controls');
  if (!modes && !wikiBody) {
    controls?.remove();
    return;
  }
  if (!controls) {
    controls = document.createElement('div');
    controls.id = 'dopame-wiki-page-controls';
    controls.className = 'd-flex flex-wrap gap-2 mb-2';
    for (const [label, onClick] of [
      ['Create page by path', openPageCreation],
      ['Open new window', openAnotherWindow],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-sm btn-outline-secondary';
      button.textContent = label;
      button.addEventListener('click', onClick);
      controls.append(button);
    }
  }
  // A covered background button must not be offered as a second target in the
  // accessibility tree. The active modal still contains its own path controls.
  const dialogOpen = [...document.querySelectorAll('[role="dialog"],dialog[open]')]
    .some(el => el.getClientRects().length && !el.closest('[aria-hidden="true"]') && getComputedStyle(el).visibility !== 'hidden');
  if (controls.inert !== dialogOpen) controls.inert = dialogOpen;
  if (wikiBody) {
    if (controls.nextElementSibling !== wikiBody) wikiBody.before(controls);
  } else if (controls.previousElementSibling !== modes) {
    modes.after(controls);
  }
}

function observeControls() {
  // GROWI v8.0.13 paints an empty, fixed frosted-glass layer across the toolbar.
  // It is decorative: keep its appearance but let pointer events reach the original buttons.
  const style = document.createElement('style');
  style.textContent = '[class*="ground-glass-bar"][class*="grw-min-height-sub-navigation"]:empty { pointer-events:none !important }';
  document.head.append(style);
  window.addEventListener('popstate', () => requestAnimationFrame(updateLocalSearch));
  nameControls();
  let framePending = false;
  new MutationObserver(records => {
    if (framePending || records.every(record =>
      record.type === 'childList' && record.target.nodeType === 1 && record.target.closest('.cm-content')
    )) return;
    framePending = true;
    requestAnimationFrame(() => {
      framePending = false;
      nameControls();
    });
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['contenteditable', 'aria-hidden', 'open', 'class'] });
}

// Keep the request listener early, but wait for page load before modifying the wiki DOM.
function afterPageLoad() {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    observeControls();
    exposeFolderImport(
      () => document.querySelector('[data-testid="page-editor"] .dropdown-menu .dropzone input[type="file"]:not([accept])'),
      [['downloads', 'Downloads']], ['txt', 'md', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp'],
    );
  }));
}
if (document.readyState === 'complete') afterPageLoad();
else window.addEventListener('load', afterPageLoad, { once: true });

actionsRegistered = import('acde:actions').then(
  ({ actions }) => registerWikiActions(actions, openWiki, showStatus),
  () => {}, // The base app still runs on older Dopame OS images.
);
actionsRegistered.then(() => {
  if (pendingNavigation) return;
  try {
    const tok = sessionStorage.getItem('dopame-growi-ready-token');
    const target = sessionStorage.getItem('dopame-growi-ready-target');
    if (tok && readyTokenPattern.test(tok) && (!target || location.pathname === target)) {
      signalWindowReady(tok);
    }
  } catch {}
});
