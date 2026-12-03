import { open } from 'acde:open';
import self from 'acde:window';
import { registerWikiActions } from './actions.js';
import { auditHeadings, checkAttachments, checkLinks, reviewPageTasks } from './review.js';

const openWiki = async () => {
  try {
    await open('growi', { kind: 'open-wiki-page', path: location.pathname + location.hash }, { newWindow: true });
  } catch (error) {
    const status = document.createElement('p');
    status.setAttribute('role', 'alert');
    status.textContent = 'Unable to open another window: ' + error.message;
    document.body.prepend(status);
  }
};

function openPageCreation() {
  const toggle = document.querySelector('[data-testid="grw-page-create-button-dropend-toggle"]');
  if (!toggle) return;
  if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
  const item = '[data-testid="grw-page-create-button-dropend-menu"] button.dropdown-item';
  const openModal = remaining => {
    const createByPath = document.querySelectorAll(item)[1];
    if (createByPath) createByPath.click();
    else if (remaining > 0) requestAnimationFrame(() => openModal(remaining - 1));
  };
  requestAnimationFrame(() => openModal(10));
}

self.setMenus([{
  id: 'wiki',
  label: 'Wiki',
  items: [
    { id: 'create-by-path', label: 'Create page by path', onSelect: openPageCreation },
    { id: 'new-window', label: 'Open another GROWI window', onSelect: openWiki },
    { type: 'separator' },
    { id: 'check-links', label: 'Check internal links', onSelect: checkLinks },
    { id: 'audit-headings', label: 'Check heading structure', onSelect: auditHeadings },
    { id: 'attachment-checksum', label: 'Verify attachment checksum', onSelect: checkAttachments },
    { id: 'page-tasks', label: 'Review page tasks', onSelect: reviewPageTasks },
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
  '[data-testid="grw-page-create-button"] .btn-group > button': 'Create page',
  '[data-testid="row-create-page-under-below"] input[type="text"]': 'New page path',
  '[data-testid="btn-create-page-under-below"]': 'Create page at this path',
  '[data-testid="page-editor"] .cm-content[contenteditable="true"]': 'Markdown editor',
  '[data-testid="page-editor"] button[class*="btn-attachment-toggle"]': 'Attachment options',
  '[data-testid="save-page-btn"]': 'Save wiki page',
  '[data-testid="open-comment-editor-button"]': 'Add a comment',
  '[data-testid="comment-submit-button"]': 'Post comment',
  '.comment-form .cm-content[contenteditable="true"]': 'Comment text',
};

function nameControls() {
  for (const [selector, name] of Object.entries(names)) {
    for (const element of document.querySelectorAll(selector)) {
      if (!element.hasAttribute('aria-label')) element.setAttribute('aria-label', name);
    }
  }
  for (const icon of document.querySelectorAll('#grw-page-editor-mode-manager button .material-symbols-outlined, [data-testid="page-editor"] .dropzone button .material-symbols-outlined')) {
    if (!icon.hasAttribute('aria-hidden')) icon.setAttribute('aria-hidden', 'true');
  }
  const pagePathForm = document.querySelector('[data-testid="row-create-page-under-below"]');
  const createDialog = pagePathForm?.closest('[role="dialog"]');
  if (createDialog && !createDialog.hasAttribute('aria-label')) {
    createDialog.setAttribute('aria-label', 'Create a wiki page');
  }
}

nameControls();
new MutationObserver(nameControls).observe(document.body, { childList: true, subtree: true });

import('acde:actions').then(
  ({ actions }) => registerWikiActions(actions),
  () => {}, // The base app still runs on older Dopame OS images.
);
