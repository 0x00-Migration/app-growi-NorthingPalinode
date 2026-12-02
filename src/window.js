import { open } from 'acde:open';
import self from 'acde:window';
import { registerWikiActions } from './actions.js';
import { auditHeadings, checkAttachments, checkLinks } from './review.js';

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

self.setMenus([{
  id: 'wiki',
  label: 'Wiki',
  items: [
    { id: 'new-window', label: 'Open another GROWI window', onSelect: openWiki },
    { type: 'separator' },
    { id: 'check-links', label: 'Check internal links', onSelect: checkLinks },
    { id: 'audit-headings', label: 'Check heading structure', onSelect: auditHeadings },
    { id: 'attachment-checksum', label: 'Verify attachment checksum', onSelect: checkAttachments },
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
  '.cm-content[contenteditable="true"]': 'Markdown editor',
};

function nameControls() {
  for (const [selector, name] of Object.entries(names)) {
    for (const element of document.querySelectorAll(selector)) {
      if (!element.hasAttribute('aria-label')) element.setAttribute('aria-label', name);
    }
  }
  const create = document.querySelector('[data-testid="grw-page-create-button"] .btn-group > button');
  if (create && !create.hasAttribute('aria-label')) create.setAttribute('aria-label', 'Create page');
}

nameControls();
new MutationObserver(nameControls).observe(document.body, { childList: true, subtree: true });

import('acde:actions').then(
  ({ actions }) => registerWikiActions(actions),
  () => {}, // The base app still runs on older Dopame OS images.
);
