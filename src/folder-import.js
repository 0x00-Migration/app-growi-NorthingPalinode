const maxBytes = 32 * 1024 * 1024
const mimeType = {
  txt: 'text/plain', md: 'text/markdown', pdf: 'application/pdf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', mp3: 'audio/mpeg',
  m4a: 'audio/mp4', m4b: 'audio/mp4', ogg: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', wav: 'audio/wav'
}

function button(label, handler) {
  const control = document.createElement('button')
  control.type = 'button'
  control.textContent = label
  control.style.cssText = 'margin:.15rem;padding:.25rem .5rem;border:1px solid #687788;border-radius:.25rem;background:#f4f7fb;color:#182638'
  control.addEventListener('click', event => {
    event.stopPropagation()
    handler()
  })
  return control
}

export function exposeFolderImport(selectInput, folders, allowedExtensions) {
  const installed = new WeakMap()
  function refresh() {
    const input = selectInput()
    if (!input || installed.get(input)?.isConnected) return
    const section = document.createElement('div')
    section.style.cssText = 'padding:.25rem;max-height:12rem;overflow:auto'
    const files = document.createElement('div')
    const status = document.createElement('div')
    status.setAttribute('role', 'status')
    let generation = 0
    for (const [root, label] of folders) {
      section.append(button('Import from ' + label, async () => {
        const requested = ++generation
        files.replaceChildren()
        status.textContent = 'Reading ' + label + '…'
        try {
          const { fs } = await import('acde:fs')
          const { entries } = await fs.list(root, '')
          if (requested !== generation || !input.isConnected) return
          const supported = entries.filter(entry => entry.kind === 'file' && entry.size <= maxBytes &&
            allowedExtensions.includes(entry.name.split('.').pop().toLowerCase()))
          status.textContent = supported.length ? '' : 'No supported files up to 32 MiB in ' + label + '.'
          for (const entry of supported.slice(0, 60)) {
            const pick = button('Select ' + entry.name, async () => {
              for (const choice of files.querySelectorAll('button')) choice.disabled = true
              try {
                const { data } = await fs.readBytes(root, entry.name)
                if (!input.isConnected || requested !== generation) return
                if (data.byteLength > maxBytes) throw new Error('File too large')
                const type = mimeType[entry.name.split('.').pop().toLowerCase()]
                const transfer = new DataTransfer()
                transfer.items.add(new File([data], entry.name, { type }))
                input.files = transfer.files
                input.dispatchEvent(new Event('change', { bubbles: true }))
                files.replaceChildren()
                status.textContent = ''
              } catch {
                status.textContent = 'Could not select this file. Try again or use the system file picker.'
              } finally {
                for (const choice of files.querySelectorAll('button')) choice.disabled = false
              }
            })
            files.append(pick)
          }
          if (supported.length > 60) status.textContent = 'Showing the first 60 supported files.'
        } catch {
          if (requested === generation) status.textContent = 'Folder unavailable. Use the system file picker.'
        }
      }))
    }
    section.append(status, files)
    installed.set(input, section)
    input.before(section)
  }
  refresh()
  new MutationObserver(refresh).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
}
