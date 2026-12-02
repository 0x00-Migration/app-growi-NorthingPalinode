const mongoId = /^[a-f0-9]{24}$/;

function error(code, message) {
  return { error: { code, message } };
}

function validPath(path) {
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
  if (!response.ok) throw new Error('GROWI returned HTTP ' + response.status + '.');
  return response.json();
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

export function registerWikiActions(actions) {
  addAction(actions, 'create_wiki_page', async ({ path, markdown }, signal) => {
    if (!validPath(path) || !validText(markdown, 50000)) {
      return error('bad_args', 'Provide an absolute wiki path and non-empty Markdown.');
    }
    const result = await api('/_api/v3/page', signal, { path, body: markdown });
    const pageId = result.page?._id;
    if (!mongoId.test(pageId || '')) return error('create_failed', 'GROWI did not return a new page.');
    return { ok: true, output: { pageId, path: result.page.path } };
  });

  addAction(actions, 'append_to_collaborative_draft', async ({ path, markdown }, signal) => {
    if (!validPath(path) || !validText(markdown, 50000)) {
      return error('bad_args', 'Provide the absolute wiki path and Markdown to append.');
    }
    const { page } = await api('/_api/v3/page?path=' + encodeURIComponent(path), signal);
    const currentPath = decodeURIComponent(location.pathname);
    if (page?.path !== path || (currentPath !== path && currentPath !== '/' + page._id)) {
      return error('wrong_page', 'Open the requested page in the current window first.');
    }
    const editor = document.querySelector('[data-testid="page-editor"] .cm-content[contenteditable="true"]');
    const view = editor?.cmTile?.root?.view;
    if (!view || !editor.getClientRects().length) {
      return error('editor_not_open', 'Open the collaborative editor for this page, then retry.');
    }
    signal.throwIfAborted();
    // Resolve the pinned CodeMirror view as EditorView.findFromDOM does, then dispatch through its Yjs extension.
    const length = view.state.doc.length;
    view.dispatch({ changes: { from: length, insert: (length ? '\n\n' : '') + markdown } });
    return { ok: true, output: { path, appendedCharacters: markdown.length } };
  });

  addAction(actions, 'attach_text_file_and_comment', async ({ path, filename, text, comment }, signal) => {
    if (!validPath(path) || typeof filename !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,100}\.txt$/iu.test(filename) ||
        typeof text !== 'string' || text.length > 50000 || !validText(comment, 10000)) {
      return error('bad_args', 'Provide a wiki path, a .txt filename, text contents, and a comment.');
    }
    const { page } = await api('/_api/v3/page?path=' + encodeURIComponent(path), signal);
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
        return { ok: true, output: { path, attachmentId, commentId, commentPosted: true } };
      }
    } catch {
      // The attachment already exists. Report it even if posting the comment timed out.
    }
    return { ok: true, output: {
      path, attachmentId, commentPosted: false,
      message: 'The attachment was uploaded. Check the page for the comment before posting it again.',
    } };
  });
}
