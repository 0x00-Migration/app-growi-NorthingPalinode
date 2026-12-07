import { open } from 'acde:open';
import self from 'acde:window';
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

function openWiki(path = location.pathname + location.hash) {
  return open('growi', { kind: 'open-wiki-page', path }, { newWindow: true });
}

function openAnotherWindow() {
  return openWiki().catch(() => showStatus('Could not open another GROWI window.'));
}

async function openPageCreation() {
  const toggle = document.querySelector('[data-testid="grw-page-create-button-dropend-toggle"]');
  if (toggle && toggle.getClientRects().length) {
    if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
    const selector = '[data-testid="grw-page-create-button-dropend-menu"] button.dropdown-item';
    for (let attempt = 0; attempt < 20; attempt++) {
      const createByPath = [...document.querySelectorAll(selector)]
        .find(item => pageCreationLabels.has(item.textContent.trim()));
      if (createByPath) {
        createByPath.click();
        return;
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

self.on('request', request => {
  const path = request.path;
  if (request.kind === 'open-wiki-page' && typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') &&
      !path.includes('\\') && path !== location.pathname + location.hash) location.assign(path);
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
  if (wikiBody) {
    if (controls.nextElementSibling !== wikiBody) wikiBody.before(controls);
  } else if (controls.previousElementSibling !== modes) {
    modes.after(controls);
  }
}

function observeControls() {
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
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['contenteditable'] });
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

import('acde:actions').then(
  ({ actions }) => registerWikiActions(actions, openWiki, showStatus),
  () => {}, // The base app still runs on older Dopame OS images.
);
