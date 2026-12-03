import { createWikiPage, getCurrentWikiPage, getWikiPage, validPath } from './actions.js';

const maxBytes = 1024 * 1024;

function fileDialog(title, submitLabel) {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', title);
  dialog.style.cssText = 'max-inline-size:min(36rem,90vw);padding:1.5rem;border:1px solid #8391a6;border-radius:.75rem';
  const heading = document.createElement('h2');
  heading.textContent = title;
  const form = document.createElement('form');
  const fields = document.createElement('div');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const run = document.createElement('button');
  run.type = 'submit';
  run.className = 'btn btn-primary me-2';
  run.textContent = submitLabel;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'btn btn-secondary';
  close.textContent = 'Close';
  close.addEventListener('click', () => dialog.close());
  form.append(fields, status, run, close);
  dialog.append(heading, form);
  document.body.append(dialog);
  dialog.showModal();
  const controller = new AbortController();
  dialog.addEventListener('close', () => {
    controller.abort();
    dialog.remove();
  }, { once: true });
  return { form, fields, status, run, signal: controller.signal };
}

function field(parent, name, id, type) {
  const label = document.createElement('label');
  label.htmlFor = id;
  label.textContent = name;
  const input = document.createElement('input');
  input.type = type;
  input.id = id;
  input.className = 'form-control mb-2';
  input.required = true;
  parent.append(label, input);
  return input;
}

export function importMarkdown() {
  const { form, fields, status, run, signal } = fileDialog('Import Markdown as a page', 'Create wiki page');
  const file = field(fields, 'Markdown file', 'dopame-markdown-file', 'file');
  const path = field(fields, 'New wiki page path', 'dopame-markdown-path', 'text');
  file.accept = '.md,.markdown,text/markdown';
  path.placeholder = '/handbook/getting-started';
  path.maxLength = 250;
  let suggestedPath = '';
  file.addEventListener('change', () => {
    if (!path.value || path.value === suggestedPath) {
      const base = file.files[0]?.name.replace(/\.(?:md|markdown)$/i, '').replace(/[/?#%\\]/g, '-').trim();
      suggestedPath = base ? '/' + base.slice(0, 249) : '';
      path.value = suggestedPath;
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const selected = file.files[0];
    const destination = path.value.trim();
    if (!selected || !/\.(?:md|markdown)$/i.test(selected.name) || selected.size > maxBytes || !validPath(destination)) {
      status.textContent = 'Choose a Markdown file up to 1 MiB and enter an absolute wiki page path.';
      return;
    }
    run.disabled = true;
    status.textContent = 'Importing the Markdown file…';
    try {
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(await selected.arrayBuffer());
      if (!markdown.trim()) {
        status.textContent = 'The Markdown file is empty.';
        return;
      }
      if (await getWikiPage(destination, signal)) {
        status.textContent = 'A wiki page already exists at this path. Choose a different path.';
        return;
      }
      await createWikiPage(destination, markdown, signal);
      status.textContent = 'Created ';
      const link = document.createElement('a');
      link.href = destination.split('/').map(encodeURIComponent).join('/');
      link.textContent = destination;
      status.append(link);
      file.value = '';
    } catch (error) {
      if (!signal.aborted) {
        status.textContent = error instanceof TypeError
          ? 'The file could not be read as UTF-8 or GROWI could not be reached.'
          : 'GROWI could not create the page. Check the path and your permissions.';
      }
    } finally {
      run.disabled = false;
    }
  });
}

export function exportMarkdown() {
  const { form, status, run, signal } = fileDialog('Export page as Markdown', 'Save Markdown file');
  let page;
  run.disabled = true;
  status.textContent = 'Reading the saved Markdown revision…';
  getCurrentWikiPage(signal).then(currentPage => {
    if (typeof currentPage?.revision?.body !== 'string') {
      status.textContent = 'Open a saved wiki page to export its Markdown.';
      return;
    }
    page = currentPage;
    status.textContent = 'Ready to export the saved revision of ' + page.path + '.';
    run.disabled = false;
  }, () => {
    if (!signal.aborted) status.textContent = 'GROWI could not read the saved revision.';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!page) return;
    const label = (page.path.split('/').at(-1) || 'Home').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-');
    const filename = label + '.md';
    const markdown = page.revision.body;
    run.disabled = true;
    try {
      if (typeof window.showSaveFilePicker === 'function') {
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md'] } }],
        });
        const writable = await handle.createWritable();
        try {
          await writable.write(markdown);
          await writable.close();
        } catch (error) {
          await writable.abort().catch(() => {});
          throw error;
        }
        status.textContent = 'Markdown file saved.';
      } else {
        const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        form.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        status.textContent = 'Markdown download started.';
      }
    } catch (error) {
      if (error.name !== 'AbortError') status.textContent = 'Dopame could not save the Markdown file.';
    } finally {
      run.disabled = false;
    }
  });
}
