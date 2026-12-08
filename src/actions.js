const mongoId = /^[a-f0-9]{24}$/;

function error(code, message) {
  return { error: { code, message } };
}

export function validPath(path) {
  return typeof path === 'string' && path.length <= 250 &&
    /^\/(?!\/)[^?#\\\x00-\x1f]+$/.test(path) &&
    path.slice(1).split('/').every(part => part.trim() && part !== '.' && part !== '..');
}

function validText(text, limit) {
  return typeof text === 'string' && text.trim().length > 0 && text.length <= limit;
}

async function api(path, signal, data) {
  const headers = { 'X-Requested-With': 'XMLHttpRequest' };
  const options = { headers, signal, credentials: 'same-origin', redirect: 'error' };
  if (data !== undefined) {
    options.method = 'POST';
    options.body = data;
    if (!(data instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(data);
    }
  }
  const response = await fetch(path, options);
  if (!response.ok) {
    const error = new Error('GROWI returned HTTP ' + response.status + '.');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export async function getWikiPage(path, signal) {
  try {
    const { page } = await api('/_api/v3/page?path=' + encodeURIComponent(path), signal);
    return page?.path === path && mongoId.test(page._id || '') ? page : null;
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

export async function getCurrentWikiPage(signal) {
  const path = decodeURIComponent(location.pathname);
  if (mongoId.test(path.slice(1))) {
    const { page } = await api('/_api/v3/page?pageId=' + path.slice(1), signal);
    return page;
  }
  return getWikiPage(path, signal);
}

export async function getPageAttachments(pageId, signal) {
  const attachments = [];
  for (let pageNumber = 1; ; pageNumber++) {
    const query = new URLSearchParams({ pageId, pageNumber, limit: 100 });
    const { paginateResult } = await api('/_api/v3/attachment/list?' + query, signal);
    const { docs, totalDocs } = paginateResult;
    for (const item of docs) {
      const id = item._id || item.id;
      if (mongoId.test(id || '')) {
        attachments.push({ id, name: item.attachmentName || item.originalName || id });
      }
    }
    if (docs.length < 100 || pageNumber * 100 >= totalDocs) return attachments;
  }
}

export async function createWikiPage(path, markdown, signal) {
  const result = await api('/_api/v3/page', signal, { path, body: markdown });
  const pageId = result.page?._id;
  if (!mongoId.test(pageId || '')) throw new Error('GROWI did not return a new page.');
  return { pageId, path: result.page.path };
}

function isCurrentPage(page) {
  const currentPath = decodeURIComponent(location.pathname);
  return currentPath === page.path || currentPath === '/' + page._id;
}

function visibleEditor() {
  const editor = document.querySelector('[data-testid="page-editor"] .cm-content[contenteditable="true"]');
  return editor?.getClientRects().length ? editor.cmTile?.root?.view : undefined;
}

async function openEditor(page, signal) {
  let view = visibleEditor();
  if (view) return view;
  const deadline = Date.now() + 45000;
  let clicked = false;
  while (Date.now() < deadline && isCurrentPage(page)) {
    signal.throwIfAborted();
    view = visibleEditor();
    if (view) return view;
    const edit = document.querySelector('#grw-page-editor-mode-manager [data-testid="editor-button"]');
    if (edit && !edit.disabled && !edit.classList.contains('disabled')) {
      if (!edit.classList.contains('active') && !clicked) {
        edit.click();
        clicked = true;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  return visibleEditor();
}

function addAction(actions, name, handler) {
  actions.handle(name, async (args, call) => {
    try {
      return await handler(args, call.signal);
    } catch {
      return error('growi_request_failed', 'GROWI could not complete the request. Check the page and your permissions before retrying.');
    }
  });
}

let pendingRevalidation;
let savingWikiPage = false;

function refreshPageLists(page) {
  if (!isCurrentPage(page) || visibleEditor()) return;
  // GROWI's SWR lists revalidate on focus, with SWR's default focus throttle.
  window.dispatchEvent(new Event('focus'));
  clearTimeout(pendingRevalidation);
  pendingRevalidation = setTimeout(() => {
    if (isCurrentPage(page) && !visibleEditor()) window.dispatchEvent(new Event('focus'));
  }, 5100);
}

export function registerWikiActions(actions, openWiki, showStatus) {
  addAction(actions, 'create_wiki_page', async ({ path, markdown }, signal) => {
    if (!validPath(path) || !validText(markdown, 50000)) {
      return error('bad_args', 'Provide an absolute wiki path and non-empty Markdown.');
    }
    return { ok: true, output: await createWikiPage(path, markdown, signal) };
  });

  addAction(actions, 'open_wiki_page', async ({ path, newWindow = false, editMode = false }, signal) => {
    if (path !== '/' && !validPath(path)) return error('bad_args', 'Provide an absolute wiki path.');
    const page = await getWikiPage(path, signal);
    if (!page) return error('page_not_found', 'Open an existing wiki page you can access.');
    const destination = path.split('/').map(encodeURIComponent).join('/') + (editMode ? '#edit' : '');
    if (newWindow) {
      // GROWI's editor rewrites the URL to its page ID. Open that URL directly in the new window.
      await openWiki(editMode ? '/' + page._id + '#edit' : destination, signal);
    } else if (isCurrentPage(page)) {
      if (editMode && !await openEditor(page, signal)) {
        return error('editor_not_open', 'The page is open, but its editor is unavailable.');
      }
    } else {
      if (visibleEditor()) return error('editor_open', 'Save the current draft, switch to View, or open a new window.');
      signal.throwIfAborted();
      const router = window.next?.router;
      if (!router?.push) return error('navigation_unavailable', 'Wait for the wiki to load, then open the page again.');
      if (!await router.push(destination) || !isCurrentPage(page)) {
        return error('navigation_failed', 'The GROWI page did not open.');
      }
      if (editMode && !await openEditor(page, signal)) {
        return error('editor_not_open', 'The page is open, but its editor is unavailable.');
      }
    }
    return { ok: true, output: { path, newWindow, editMode } };
  });

  addAction(actions, 'read_wiki_page', async ({ path }, signal) => {
    if (path !== '/' && !validPath(path)) return error('bad_args', 'Provide an absolute wiki path.');
    const page = await getWikiPage(path, signal);
    if (!page || typeof page.revision?.body !== 'string') {
      return error('page_not_found', 'Save the page before reading its published revision.');
    }
    const [attachments, reply] = await Promise.all([
      getPageAttachments(page._id, signal),
      api('/_api/comments.get?page_id=' + page._id, signal),
    ]);
    if (!reply.ok || !Array.isArray(reply.comments)) throw new Error('Comments could not be read.');
    const markdown = page.revision.body;
    return { ok: true, output: {
      path, markdown, attachments,
      comments: reply.comments.map(item => item.comment).filter(value => typeof value === 'string'),
    } };
  });

  addAction(actions, 'append_to_collaborative_draft', async ({ path, markdown }, signal) => {
    if (!validPath(path) || !validText(markdown, 50000)) {
      return error('bad_args', 'Provide the absolute wiki path and Markdown to append.');
    }
    const page = await getWikiPage(path, signal);
    if (!page || !isCurrentPage(page)) {
      return error('wrong_page', 'Use open_wiki_page for the requested page in the current window first.');
    }
    const view = await openEditor(page, signal);
    if (!view) return error('editor_not_open', 'The collaborative editor is unavailable for this page.');
    signal.throwIfAborted();
    // Resolve the pinned CodeMirror view as EditorView.findFromDOM does, then dispatch through its Yjs extension.
    const length = view.state.doc.length;
    view.dispatch({ changes: { from: length, insert: (length ? '\n\n' : '') + markdown } });
    return { ok: true, output: { path, appendedCharacters: markdown.length } };
  });

  addAction(actions, 'save_wiki_page', async ({ path }, signal) => {
    if (path !== '/' && !validPath(path)) return error('bad_args', 'Provide an absolute wiki path.');
    const page = await getWikiPage(path, signal);
    if (!page || !isCurrentPage(page)) {
      return error('wrong_page', 'Use open_wiki_page for the requested page in the current window first.');
    }
    const view = visibleEditor();
    if (!view) return error('editor_not_open', 'Open the collaborative editor before saving its draft.');
    const saveButton = document.querySelector('[data-testid="save-page-btn"]');
    const previousRevisionId = page.revision?._id;
    if (!mongoId.test(previousRevisionId || '') || !saveButton?.getClientRects().length) {
      return error('save_unavailable', 'The current wiki page is not ready to save.');
    }
    if (savingWikiPage || saveButton.disabled) {
      return error('save_in_progress', 'Wait for the current save to finish before retrying.');
    }

    const markdown = view.state.doc.toString();
    signal.throwIfAborted();
    savingWikiPage = true;
    try {
      // Use GROWI's own save handler so it keeps revision checks and the editor lifecycle.
      saveButton.click();
      const deadline = Date.now() + 30000;
      let lastPoll = 0;
      while (Date.now() < deadline && isCurrentPage(page)) {
        signal.throwIfAborted();
        const editorClosed = !visibleEditor();
        const now = Date.now();
        if (editorClosed || now - lastPoll >= 600) {
          lastPoll = now;
          const savedPage = await getWikiPage(path, signal);
          const revision = savedPage?.revision;
          if (savedPage?._id === page._id && mongoId.test(revision?._id || '') &&
              revision._id !== previousRevisionId && revision.body === markdown) {
            if (!editorClosed) {
              const settle = Date.now() + 3000;
              while (Date.now() < settle && visibleEditor()) {
                signal.throwIfAborted();
                await new Promise(resolve => setTimeout(resolve, 150));
              }
            }
            return { ok: true, output: { path, revisionId: revision._id } };
          }
        }
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      return error('save_not_confirmed', 'GROWI did not confirm a new revision for this draft. Read the saved page before retrying.');
    } finally {
      savingWikiPage = false;
    }
  });

  addAction(actions, 'attach_text_file_and_comment', async ({ path, filename, text, comment }, signal) => {
    if (!validPath(path) || typeof filename !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,100}\.(?:txt|md|csv|json|log)$/iu.test(filename) ||
        typeof text !== 'string' || text.length > 50000 || !validText(comment, 10000)) {
      return error('bad_args', 'Provide a wiki path, a .txt, .md, .csv, .json or .log filename, text contents, and a comment.');
    }
    const page = await getWikiPage(path, signal);
    const pageId = page?._id;
    const revisionId = page?.revision?._id;
    if (!mongoId.test(pageId || '') || !mongoId.test(revisionId || '') || page.path !== path) {
      return error('page_not_ready', 'Save the target wiki page before attaching a file or posting a comment.');
    }
    const file = new File([text], filename, { type: 'text/plain' });
    const limit = await api('/_api/v3/attachment/limit?fileSize=' + file.size, signal);
    if (!limit.isUploadable) return error('upload_limit', 'The attachment exceeds the configured wiki upload limit.');
    const form = new FormData();
    form.append('page_id', pageId);
    form.append('file', file);
    const result = await api('/_api/v3/attachment', signal, form);
    const attachmentId = result.attachment?._id;
    if (!mongoId.test(attachmentId || '')) return error('upload_failed', 'GROWI did not return an attachment.');
    try {
      const posted = await api('/_api/comments.add', signal, {
        commentForm: {
          page_id: pageId, revision_id: revisionId, comment, comment_position: -1, is_markdown: true, replyTo: '',
        },
        slackNotificationForm: { isSlackEnabled: false },
      });
      const commentId = posted.comment?.id || posted.comment?._id;
      if (posted.ok && mongoId.test(commentId || '')) {
        if (isCurrentPage(page) && !visibleEditor()) showStatus('Attachment and comment saved.');
        refreshPageLists(page);
        return { ok: true, output: { path, attachmentId, commentId, commentPosted: true } };
      }
    } catch {
      // The attachment already exists. Report it even if posting the comment timed out.
    }
    refreshPageLists(page);
    return { ok: true, output: {
      path, attachmentId, commentPosted: false,
      message: 'The attachment was uploaded. Check the page for the comment before posting it again.',
    } };
  });
}
