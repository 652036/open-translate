import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

function setupFilesTest() {
  const dom = installHappyDOM({ url: 'https://example.com/' })
  const chromeEnv = installChromeFake()
  let config: Config = {
    settings: {
      ...defaults('en-US'),
      source: 'en',
      target: 'zh-CN',
      provider: 'google',
    },
    approved: true,
    configured: ['deepl'],
  }

  chromeEnv.setRuntimeSendHandler((msg) => {
    const m = msg as { type: string; data: unknown }
    if (m.type === 'config') return { ok: true, value: structuredClone(config) }
    if (m.type === 'save') {
      const { patch, approve } = m.data as {
        patch: Partial<Config['settings']>
        approve?: boolean
      }
      config = {
        ...config,
        settings: { ...config.settings, ...patch },
        approved: approve ? true : config.approved,
      }
      return { ok: true, value: structuredClone(config) }
    }
    if (m.type === 'translate') {
      const batch = m.data as { text: string }
      return { ok: true, value: { text: 'ZH:' + batch.text } }
    }
    return { ok: true, value: true }
  })

  // Track download() Blob creations and unref any 30s revokeObjectURL timer.
  const downloads: Array<{ name: string; blob: Blob }> = []
  const origCreateObjectURL = URL.createObjectURL
  const origRevokeObjectURL = URL.revokeObjectURL
  const origClick = HTMLAnchorElement.prototype.click
  const origSetTimeout = globalThis.setTimeout
  const timers: Array<ReturnType<typeof setTimeout>> = []
  const urlBlobs = new Map<string, Blob>()

  URL.createObjectURL = (blob: Blob | MediaSource) => {
    const url = 'blob:test-' + urlBlobs.size
    urlBlobs.set(url, blob as Blob)
    return url
  }
  URL.revokeObjectURL = () => {}
  HTMLAnchorElement.prototype.click = function click() {
    const blob = urlBlobs.get(this.href)
    if (blob) downloads.push({ name: this.download, blob })
  }
  globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    const id = origSetTimeout(fn, ms, ...args) as unknown as ReturnType<typeof setTimeout> & {
      unref?: () => void
    }
    if (ms && ms >= 10000 && typeof id.unref === 'function') {
      id.unref()
      timers.push(id)
    }
    return id
  }) as unknown as typeof setTimeout

  return {
    dom,
    chromeEnv,
    downloads,
    getConfig: () => config,
    async teardown(container: HTMLElement) {
      render(null, container)
      await flush(15)
      for (const id of timers) clearTimeout(id)
      globalThis.setTimeout = origSetTimeout
      HTMLAnchorElement.prototype.click = origClick
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      await dom.restore()
      chromeEnv.restore()
    },
  }
}

test('Userscript Files loads morning.srt sample, renders ServicePicker and progress, copies, and exports SRT/TXT/HTML', async () => {
  const ctx = setupFilesTest()
  const copied: string[] = []
  let failCopy = false
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (failCopy) throw new Error('denied')
        copied.push(text)
      },
    },
  })
  const container = document.createElement('div')
  document.body.append(container)
  try {
    const { Provider } = await import('../../src/ui/common')
    const { Files } = await import('../../src/userscript/files')

    render(
      <Provider>
        <Files />
      </Provider>,
      container,
    )
    await flush(25)

    // Header renders ServicePicker and empty state renders dropzone + sample button
    assert.ok(container.querySelector('.page-heading .service-picker'))
    assert.ok(container.querySelector('.dropzone'))
    const sampleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Try a subtitle sample'),
    )
    assert.ok(sampleBtn)

    sampleBtn.click()
    await flush(30)

    // Loaded morning.srt with 3 rows and progress bar 0 / 3
    assert.ok(container.textContent?.includes('morning.srt'))
    const progress = container.querySelector('progress') as HTMLProgressElement | null
    assert.ok(progress)
    assert.equal(progress.max, 3)
    assert.equal(progress.value, 0)

    // Copy segment before translation copies source fallback with toast
    const copySegBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Copy',
    )
    assert.ok(copySegBtn)
    copySegBtn.click()
    await flush(15)
    assert.equal(copied[0], 'Have you ever watched a city wake up?')
    assert.ok(container.querySelector('.notice')?.textContent?.includes('Text copied'))

    // Translate all 3 rows
    const translateBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Translate'),
    )
    assert.ok(translateBtn)
    translateBtn.click()
    await flush(60)

    assert.equal(progress.value, 3)
    assert.ok(container.textContent?.includes('3/3'))

    // Copy segment after translation copies translated text
    copySegBtn.click()
    await flush(15)
    assert.equal(copied[1], 'ZH:Have you ever watched a city wake up?')
    assert.ok(container.querySelector('.notice')?.textContent?.includes('Translation copied'))

    // Copy all in bilingual mode
    const copyAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Copy all'),
    )
    assert.ok(copyAllBtn)
    copyAllBtn.click()
    await flush(15)
    assert.match(
      copied[2],
      /Have you ever watched a city wake up\?\nZH:Have you ever watched a city wake up\?/,
    )
    assert.match(copied[2], /Then the baker opens the door\.\nZH:Then the baker opens the door\./)
    assert.ok(container.querySelector('.notice')?.textContent?.includes('Document copied'))

    // Switch to Translation only mode and Copy all
    const onlyTab = Array.from(container.querySelectorAll('.tabs button')).find((b) =>
      b.textContent?.includes('Translation only'),
    ) as HTMLButtonElement
    assert.ok(onlyTab)
    onlyTab.click()
    await flush(15)
    copyAllBtn.click()
    await flush(15)
    assert.equal(
      copied[3],
      'ZH:Have you ever watched a city wake up?\n\nZH:The first tram glides through quiet streets.\n\nZH:Then the baker opens the door.',
    )

    // Clipboard failure shows error toast
    failCopy = true
    copySegBtn.click()
    await flush(15)
    const errNotice = container.querySelector('.notice.danger')
    assert.ok(errNotice)
    assert.ok(errNotice.textContent?.includes('Copy failed'))
    failCopy = false

    // Export format selector offers SRT, TXT, HTML
    const formatSelect = container.querySelector(
      'select[aria-label="Export format"]',
    ) as HTMLSelectElement
    assert.ok(formatSelect)
    assert.deepEqual(
      Array.from(formatSelect.options).map((o) => o.value),
      ['original', 'txt', 'html'],
    )
    const exportBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Export',
    ) as HTMLButtonElement
    assert.ok(exportBtn)

    // Export Original (SRT) in Translation only mode
    exportBtn.click()
    await flush(25)
    assert.equal(ctx.downloads.length, 1)
    assert.equal(ctx.downloads[0].name, 'morning.zh-CN.srt')
    const srtText = await ctx.downloads[0].blob.text()
    assert.match(srtText, /00:00:01,000 --> 00:00:03,500/)
    assert.match(srtText, /ZH:Have you ever watched a city wake up\?/)

    // Export TXT
    formatSelect.value = 'txt'
    formatSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(10)
    exportBtn.click()
    await flush(25)
    assert.equal(ctx.downloads.length, 2)
    assert.equal(ctx.downloads[1].name, 'morning.zh-CN.txt')
    const txtText = await ctx.downloads[1].blob.text()
    assert.match(txtText, /ZH:The first tram glides through quiet streets\./)

    // Export HTML in Bilingual mode
    const dualTab = Array.from(container.querySelectorAll('.tabs button')).find((b) =>
      b.textContent?.includes('Bilingual'),
    ) as HTMLButtonElement
    dualTab.click()
    await flush(10)
    formatSelect.value = 'html'
    formatSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(10)
    exportBtn.click()
    await flush(25)
    assert.equal(ctx.downloads.length, 3)
    assert.equal(ctx.downloads[2].name, 'morning.bilingual.html')
    const htmlText = await ctx.downloads[2].blob.text()
    assert.match(htmlText, /<!doctype html>/)
    assert.match(htmlText, /<title>morning\.srt<\/title>/)
    assert.match(htmlText, /Have you ever watched a city wake up\?/)
    assert.match(htmlText, /ZH:Have you ever watched a city wake up\?/)
  } finally {
    await ctx.teardown(container)
  }
})

test('Userscript Files handles drag-and-drop, marker validation only on original export, clear, close, and confirmed language resets', async () => {
  const ctx = setupFilesTest()
  const prevConfirm = globalThis.confirm
  let confirmCalls: string[] = []
  let confirmResult = false
  globalThis.confirm = ((msg?: string) => {
    confirmCalls.push(String(msg ?? ''))
    return confirmResult
  }) as typeof confirm

  const container = document.createElement('div')
  document.body.append(container)
  try {
    const { Provider } = await import('../../src/ui/common')
    const { Files } = await import('../../src/userscript/files')

    render(
      <Provider>
        <Files />
      </Provider>,
      container,
    )
    await flush(25)

    // Drag and drop a Markdown file with inline formatting markers
    const dropzone = container.querySelector('.dropzone') as HTMLButtonElement
    assert.ok(dropzone)
    let hostSawDrop = false
    document.body.addEventListener('drop', () => {
      hostSawDrop = true
    })

    const dragOver = new Event('dragover', { bubbles: true, cancelable: true })
    dropzone.dispatchEvent(dragOver)
    assert.equal(dragOver.defaultPrevented, true)
    await flush(10)
    assert.ok(dropzone.classList.contains('dragging'))

    const mdFile = new File(['Hello [world](https://example.com) and `code`!'], 'note.md', {
      type: 'text/markdown',
    })
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer: { files: File[] }
    }
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: { files: [mdFile] },
    })
    dropzone.dispatchEvent(dropEvent)
    assert.equal(dropEvent.defaultPrevented, true)
    assert.equal(hostSawDrop, false)
    await flush(30)

    assert.ok(container.textContent?.includes('note.md'))

    // Edit translation to intentionally omit formatting marker ⟦1⟧
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    assert.ok(textarea)
    textarea.value = '你好世界'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await flush(15)

    const formatSelect = container.querySelector(
      'select[aria-label="Export format"]',
    ) as HTMLSelectElement
    const exportBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Export',
    ) as HTMLButtonElement

    // Original export rejects missing markers
    exportBtn.click()
    await flush(25)
    assert.equal(ctx.downloads.length, 0)
    assert.ok(container.querySelector('.notice.danger'))

    // TXT and HTML exports bypass markerList validation and succeed
    formatSelect.value = 'txt'
    formatSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(10)
    exportBtn.click()
    await flush(25)
    assert.equal(ctx.downloads.length, 1)
    assert.equal(ctx.downloads[0].name, 'note.bilingual.txt')

    formatSelect.value = 'html'
    formatSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(10)
    exportBtn.click()
    await flush(25)
    assert.equal(ctx.downloads.length, 2)
    assert.equal(ctx.downloads[1].name, 'note.bilingual.html')

    // Pair is unlocked when count > 0 and idle; changing target prompts before clearing
    const targetSelect = container.querySelector(
      'select[aria-label="Target language"]',
    ) as HTMLSelectElement
    assert.ok(targetSelect)
    assert.equal(targetSelect.disabled, false)

    // Cancel confirmation keeps existing translation
    confirmResult = false
    targetSelect.value = 'ja'
    targetSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(25)
    assert.equal(confirmCalls.length, 1)
    assert.equal((container.querySelector('textarea') as HTMLTextAreaElement).value, '你好世界')

    // Confirming clears translations while keeping document loaded
    confirmResult = true
    targetSelect.value = 'fr'
    targetSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(25)
    assert.equal(confirmCalls.length, 2)
    assert.equal((container.querySelector('textarea') as HTMLTextAreaElement).value, '')
    assert.ok(container.textContent?.includes('note.md'))

    // Re-enter translation and test Clear translations button
    const ta2 = container.querySelector('textarea') as HTMLTextAreaElement
    ta2.value = 'Bonjour'
    ta2.dispatchEvent(new Event('input', { bubbles: true }))
    await flush(15)

    const clearBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Clear translations'),
    ) as HTMLButtonElement
    assert.ok(clearBtn)
    clearBtn.click()
    await flush(15)
    assert.equal((container.querySelector('textarea') as HTMLTextAreaElement).value, '')
    assert.ok(container.textContent?.includes('note.md'))

    // Close file returns to dropzone
    const closeBtn = container.querySelector('button[aria-label="Close file"]') as HTMLButtonElement
    assert.ok(closeBtn)
    closeBtn.click()
    await flush(15)
    assert.ok(container.querySelector('.dropzone'))
    assert.equal(container.querySelector('textarea'), null)

    // Loading a .txt file hides duplicate TXT option in export selector
    const txtDrop = container.querySelector('.dropzone') as HTMLButtonElement
    const txtFile = new File(['Plain line.'], 'plain.txt', { type: 'text/plain' })
    const txtDropEvent = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer: { files: File[] }
    }
    Object.defineProperty(txtDropEvent, 'dataTransfer', {
      value: { files: [txtFile] },
    })
    txtDrop.dispatchEvent(txtDropEvent)
    await flush(30)
    const txtFormatSelect = container.querySelector(
      'select[aria-label="Export format"]',
    ) as HTMLSelectElement
    assert.deepEqual(
      Array.from(txtFormatSelect.options).map((o) => o.value),
      ['original', 'html'],
    )
  } finally {
    globalThis.confirm = prevConfirm
    await ctx.teardown(container)
  }
})
