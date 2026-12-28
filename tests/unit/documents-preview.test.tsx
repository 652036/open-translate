import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import type { DocumentModel, Row } from '../../src/documents/model'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function makeSession(
  overrides: {
    toast?: (message: string, error?: boolean) => void
    error?: (e: unknown) => void
  } = {},
) {
  const s = defaults('en-US')
  const config: Config = { settings: s, configured: ['google'], approved: true }
  return {
    config,
    s,
    t: (_zh: string, en: string) => en,
    save: async () => config,
    reload: async () => config,
    toast: overrides.toast ?? (() => {}),
    error: overrides.error ?? (() => {}),
  }
}

test('Preview supports zoom presets, compare scroll sync, box hover/click/scroll sync, and copy PNG degradation', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()
  const prevClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const prevClipboardItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem')

  try {
    const { Session } = await import('../../src/ui/common')
    const { Preview } = await import('../../src/ui/documents')

    const toasts: Array<{ message: string; error?: boolean }> = []
    const hovered: Array<number | null> = []
    const selected: number[] = []
    let wideToggles = 0

    const model: DocumentModel = {
      pages: 1,
      rows: [
        { source: 'Title block', section: 1, box: { x: 0.1, y: 0.2, width: 0.5, height: 0.1 } },
        { source: 'Body paragraph', section: 1, box: { x: 0.1, y: 0.4, width: 0.8, height: 0.25 } },
      ],
      image: async () => PNG_1X1,
      serialize: () => ({ content: '', extension: 'txt', mime: 'text/plain' }),
    }
    const renderOverlay = async () => PNG_1X1

    const container = document.createElement('div')
    document.body.append(container)

    const renderPreview = (
      props: {
        activeRow?: number | null
        hoveredRow?: number | null
        scrollSignal?: { index: number; seq: number } | null
        widePreview?: boolean
      } = {},
    ) =>
      render(
        <Session.Provider
          value={makeSession({ toast: (message, error) => toasts.push({ message, error }) })}
        >
          <Preview
            model={model}
            page={1}
            values={['标题块', '正文段落']}
            name="demo"
            renderOverlay={renderOverlay}
            activeRow={props.activeRow ?? null}
            hoveredRow={props.hoveredRow ?? null}
            scrollSignal={props.scrollSignal ?? null}
            onHoverRow={(i) => hovered.push(i)}
            onSelectRow={(i) => selected.push(i)}
            widePreview={props.widePreview ?? false}
            onToggleWide={() => {
              wideToggles++
            }}
          />
        </Session.Provider>,
        container,
      )

    renderPreview()
    await flush(30)

    // Simulate natural image size 1300x900
    const img = container.querySelector('.preview-canvas img') as HTMLImageElement
    assert.ok(img, 'Expected img in preview, got: ' + container.innerHTML)
    Object.defineProperty(img, 'naturalWidth', { value: 1300, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 900, configurable: true })
    img.dispatchEvent(new Event('load'))
    await flush(10)

    // Zoom controls: Fit -> 100% -> 150% -> 200% -> Zoom out -> 150%
    const canvas = () => container.querySelector('.preview-canvas') as HTMLDivElement
    assert.equal(canvas().style.width, '100%')

    const findBtn = (label: string) =>
      [...container.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
      ) as HTMLButtonElement

    findBtn('150%').click()
    await flush(10)
    assert.equal(canvas().style.width, '1950px')
    assert.equal(canvas().getAttribute('data-zoom'), '1.5')

    findBtn('Zoom in').click()
    await flush(10)
    assert.equal(canvas().style.width, '2600px')

    findBtn('Zoom out').click()
    await flush(10)
    assert.equal(canvas().style.width, '1950px')

    // Bounding boxes live inside .preview-canvas with normalized percentages
    const boxes = [...container.querySelectorAll('.preview-canvas .preview-box')] as HTMLButtonElement[]
    assert.equal(boxes.length, 2)
    assert.equal(boxes[0].style.left, '10%')
    assert.equal(boxes[0].style.top, '20%')
    assert.equal(boxes[0].style.width, '50%')
    assert.equal(boxes[0].style.height, '10%')

    // Hover and click sync from bounding box
    boxes[1].dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    boxes[1].click()
    boxes[1].dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
    assert.deepEqual(hovered, [1, null])
    assert.deepEqual(selected, [1])

    // Active/hovered state & scrollIntoView from list click
    let scrolledBox = false
    boxes[0].scrollIntoView = () => {
      scrolledBox = true
    }
    renderPreview({ activeRow: 0, hoveredRow: 1, scrollSignal: { index: 0, seq: 1 } })
    await flush(10)
    assert.ok(boxes[0].classList.contains('is-active'))
    assert.ok(boxes[1].classList.contains('is-hovered'))
    assert.equal(scrolledBox, true)

    // Widen preview toggle button
    findBtn('Widen preview pane').click()
    assert.equal(wideToggles, 1)

    // Switch to Compare mode and verify side-by-side panes + synchronized scroll
    findBtn('Compare').click()
    await flush(30)
    const sourcePane = container.querySelector('[data-compare-pane="source"]') as HTMLDivElement
    const overlayPane = container.querySelector('[data-compare-pane="overlay"]') as HTMLDivElement
    assert.ok(sourcePane && overlayPane)
    assert.equal(container.querySelectorAll('.preview-compare img').length, 2)

    sourcePane.scrollLeft = 120
    sourcePane.scrollTop = 240
    sourcePane.dispatchEvent(new Event('scroll'))
    assert.equal(overlayPane.scrollLeft, 120)
    assert.equal(overlayPane.scrollTop, 240)

    // Copy PNG: success path
    const writtenItems: unknown[] = []
    class FakeClipboardItem {
      data: Record<string, Blob>
      constructor(data: Record<string, Blob>) {
        this.data = data
      }
    }
    Object.defineProperty(globalThis, 'ClipboardItem', {
      value: FakeClipboardItem,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        write: async (items: unknown[]) => {
          writtenItems.push(...items)
        },
      },
      configurable: true,
    })

    const copyPngBtn = findBtn('Copy PNG')
    assert.ok(copyPngBtn)
    copyPngBtn.click()
    await flush(20)
    assert.equal(writtenItems.length, 1)
    assert.equal(toasts.at(-1)?.error, undefined)

    // Copy PNG: clipboard permission failure -> error toast
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        write: async () => {
          throw new Error('denied')
        },
      },
      configurable: true,
    })
    copyPngBtn.click()
    await flush(20)
    assert.equal(toasts.at(-1)?.error, true)

    // Copy PNG: ClipboardItem unavailable -> graceful error toast
    Reflect.deleteProperty(globalThis, 'ClipboardItem')
    copyPngBtn.click()
    await flush(20)
    assert.equal(toasts.at(-1)?.error, true)

    render(null, container)
    await flush(15)
  } finally {
    if (prevClipboard) Object.defineProperty(navigator, 'clipboard', prevClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
    if (prevClipboardItem) Object.defineProperty(globalThis, 'ClipboardItem', prevClipboardItem)
    else Reflect.deleteProperty(globalThis, 'ClipboardItem')
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Documents copies single row and visible page according to mode with clipboard error handling', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()
  const prevClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

  try {
    const config: Config = {
      settings: defaults('en-US'),
      approved: true,
      configured: ['google'],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'translate') {
        const batch = m.data as { text: string }
        return { ok: true, value: { text: '译:' + batch.text } }
      }
      return { ok: true, value: true }
    })

    const copied: string[] = []
    let failClipboard = false
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if (failClipboard) throw new Error('denied')
          copied.push(text)
        },
      },
      configurable: true,
    })

    const { Provider } = await import('../../src/ui/common')
    const { Documents } = await import('../../src/ui/documents')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <Documents images={false} active={true} />
      </Provider>,
      container,
    )
    await flush(20)

    // Load sample SRT
    const sampleBtn = [...container.querySelectorAll('button')].find((b) =>
      /sample/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    sampleBtn.click()
    await flush(20)

    // Copy untranslated row 1 -> copies source text
    const rowCopyBtns = () =>
      [...container.querySelectorAll('.doc-row .actions button')].filter((b) =>
        /Copy/i.test(b.getAttribute('title') ?? ''),
      ) as HTMLButtonElement[]
    rowCopyBtns()[0].click()
    await flush(15)
    assert.equal(copied.at(-1), 'Have you ever watched a city wake up?')

    // Translate all rows
    const translateBtn = [...container.querySelectorAll('button.primary')].find((b) =>
      /Translate all/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    translateBtn.click()
    await flush(35)

    // Copy translated row 1 -> copies translation
    rowCopyBtns()[0].click()
    await flush(15)
    assert.equal(copied.at(-1), '译:Have you ever watched a city wake up?')

    // Copy page in bilingual (dual) mode
    const copyPageBtn = container.querySelector('.copy-page-btn') as HTMLButtonElement
    copyPageBtn.click()
    await flush(15)
    assert.match(copied.at(-1) ?? '', /Have you ever watched a city wake up\?\n译:Have you ever/)

    // Switch to translation-only mode and copy page
    const onlyBtn = [...container.querySelectorAll('.doc-nav .tabs button')][1] as HTMLButtonElement
    onlyBtn.click()
    await flush(10)
    copyPageBtn.click()
    await flush(15)
    assert.ok(!copied.at(-1)?.includes('\n译:Have you ever'))
    assert.ok(copied.at(-1)?.startsWith('译:Have you ever watched a city wake up?'))

    // Clipboard failure shows error toast
    failClipboard = true
    copyPageBtn.click()
    await flush(15)
    assert.ok(container.querySelector('.notice.danger'))

    render(null, container)
    await flush(15)
  } finally {
    if (prevClipboard) Object.defineProperty(navigator, 'clipboard', prevClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
    chromeEnv.restore()
    await dom.restore()
  }
})

test('zoom stepping, copy formatters, and dataUrlToBlob handle edge cases', async () => {
  const { stepZoom, rowCopyText, pageCopyText, dataUrlToBlob } = await import('../../src/ui/documents')

  assert.equal(stepZoom('fit', -1), 'fit')
  assert.equal(stepZoom('fit', 1), 1)
  assert.equal(stepZoom(1, 1), 1.5)
  assert.equal(stepZoom(1.5, 1), 2)
  assert.equal(stepZoom(2, 1), 2)
  assert.equal(stepZoom(2, -1), 1.5)
  assert.equal(stepZoom(1, -1), 'fit')

  const rows: Row[] = [
    { source: '⟦0⟧Hello⟦1⟧', display: (v) => v.replace(/⟦\d+⟧/g, '') },
    { source: 'Second line' },
  ]
  assert.equal(rowCopyText(rows[0], ''), 'Hello')
  assert.equal(rowCopyText(rows[0], '⟦0⟧你好⟦1⟧'), '你好')

  const entries = rows.map((r, i) => ({ r, i }))
  assert.equal(pageCopyText(entries, ['⟦0⟧你好⟦1⟧', ''], 'dual'), 'Hello\n你好\n\nSecond line')
  assert.equal(pageCopyText(entries, ['⟦0⟧你好⟦1⟧', ''], 'only'), '你好\n\nSecond line')

  const blob = dataUrlToBlob(PNG_1X1)
  assert.equal(blob.type, 'image/png')
  assert.ok(blob.size > 0)
})

test('Documents export bar shows context-sensitive presets, forwards PDF options, and renders print section headings', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()
  const prevPrint = window.print

  try {
    const config: Config = {
      settings: defaults('en-US'),
      approved: true,
      configured: ['google'],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'translate') {
        const batch = m.data as { text: string }
        return { ok: true, value: { text: 'TR:' + batch.text } }
      }
      return { ok: true, value: true }
    })

    const pdfCalls: Array<{ searchable: boolean; layout?: string; quality?: string }> = []
    const fakePdfModel: DocumentModel = {
      pages: 2,
      rows: [
        { source: 'Section one line', section: 1, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 } },
        { source: 'Section two line', section: 2, box: { x: 0.1, y: 0.2, width: 0.5, height: 0.1 } },
      ],
      image: async () => PNG_1X1,
      layoutPdf: async (_values, _mode, _progress, _signal, searchable, options) => {
        pdfCalls.push({ searchable, layout: options?.layout, quality: options?.quality })
        throw new Error('cancelled')
      },
      serialize: () => ({ content: 'text', extension: 'txt', mime: 'text/plain' }),
    }

    let printSnapshot: {
      layout: string | null
      order: string | null
      fontSize: string | null
      lineWidth: string | null
      headings: string[]
      firstParagraphs: string[]
    } | null = null
    window.print = () => {
      const printEl = document.querySelector('.print-only')
      if (printEl) {
        const firstSection = printEl.querySelector('section')
        printSnapshot = {
          layout: printEl.getAttribute('data-layout'),
          order: printEl.getAttribute('data-order'),
          fontSize: printEl.getAttribute('data-font-size'),
          lineWidth: printEl.getAttribute('data-line-width'),
          headings: [...printEl.querySelectorAll('h2')].map((h) => h.textContent ?? ''),
          firstParagraphs: firstSection
            ? [...firstSection.querySelectorAll('p')].map((p) => p.textContent ?? '')
            : [],
        }
      }
    }

    const { Provider } = await import('../../src/ui/common')
    const { Documents } = await import('../../src/ui/documents')

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <Documents images={false} active={true} parse={async () => fakePdfModel} />
      </Provider>,
      container,
    )
    await flush(20)

    // Load a fake PDF file
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([37, 80, 68, 70])], 'sample.pdf', { type: 'application/pdf' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(30)

    // Translate rows so Export button becomes enabled
    const translateBtn = [...container.querySelectorAll('button.primary')].find((b) =>
      /Translate all/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    translateBtn.click()
    await flush(35)

    const selectByLabel = (label: string) =>
      container.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement | null
    const setSelect = (el: HTMLSelectElement, value: string) => {
      el.value = value
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }

    // Default PDF format ('layout') shows PDF presets and hides reflow presets
    const formatSelect = selectByLabel('Export format')!
    assert.equal(formatSelect.value, 'layout')
    assert.ok(selectByLabel('Page layout'))
    assert.ok(selectByLabel('Quality'))
    assert.equal(selectByLabel('Layout'), null)

    // Change PDF presets and export
    setSelect(selectByLabel('Page layout')!, 'interleaved')
    setSelect(selectByLabel('Quality')!, 'compact')
    await flush(10)

    const exportBtn = container.querySelector('.doc-export .primary') as HTMLButtonElement
    exportBtn.click()
    await flush(25)
    assert.deepEqual(pdfCalls, [{ searchable: true, layout: 'interleaved', quality: 'compact' }])

    // Switch to 'raster' -> still shows PDF presets
    setSelect(formatSelect, 'raster')
    await flush(10)
    assert.ok(selectByLabel('Page layout'))
    assert.ok(selectByLabel('Quality'))

    // Switch to 'original' -> hides all presets
    setSelect(formatSelect, 'original')
    await flush(10)
    assert.equal(selectByLabel('Page layout'), null)
    assert.equal(selectByLabel('Layout'), null)

    // Switch to 'print' -> shows reflow presets and renders .print-only with section headings
    setSelect(formatSelect, 'print')
    await flush(10)
    assert.equal(selectByLabel('Page layout'), null)
    setSelect(selectByLabel('Layout')!, 'columns')
    setSelect(selectByLabel('Order')!, 'translation-first')
    setSelect(selectByLabel('Text size')!, 'large')
    setSelect(selectByLabel('Line width')!, 'wide')
    await flush(10)

    ;(container.querySelector('.doc-export .primary') as HTMLButtonElement).click()
    await flush(30)

    assert.deepEqual(printSnapshot, {
      layout: 'columns',
      order: 'translation-first',
      fontSize: 'large',
      lineWidth: 'wide',
      headings: ['1', '2'],
      firstParagraphs: ['TR:Section one line', 'Section one line'],
    })

    render(null, container)
    await flush(15)
  } finally {
    window.print = prevPrint
    chromeEnv.restore()
    await dom.restore()
  }
})
