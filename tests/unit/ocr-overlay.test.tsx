import assert from 'node:assert/strict'
import test from 'node:test'
import { render } from 'preact'
import { labelPalette } from '../../src/documents/palette'
import {
  asText,
  htmlExport,
  MAX_ROW_CHARS,
  type DocumentModel,
  type Row,
  type SearchLine,
} from '../../src/documents/model'
import {
  DEFAULT_OVERLAY_STYLE,
  type OverlayOptions,
  type OverlayStyle,
} from '../../src/documents/vision'
import { defaults } from '../../src/shared/settings'
import type { Config } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

type FillRectCall = { x: number; y: number; w: number; h: number; fillStyle: string; alpha: number }
type TextDrawCall = {
  kind: 'fill' | 'stroke'
  text: string
  x: number
  y: number
  font: string
  fillStyle: string
  strokeStyle: string
  textAlign: string
  alpha: number
}

function installRecordingCanvas(doc: Document, pixel: [number, number, number] = [240, 235, 220]) {
  const fillRects: FillRectCall[] = []
  const textDraws: TextDrawCall[] = []
  const origCreate = doc.createElement.bind(doc)
  doc.createElement = ((tag: string) => {
    const el = origCreate(tag)
    if (tag.toLowerCase() === 'canvas') {
      const canvas = el as HTMLCanvasElement
      let font = '500 12px sans-serif'
      let fillStyle = '#fff'
      let strokeStyle = '#000'
      let textAlign = 'start'
      let globalAlpha = 1
      const stack: Array<{
        font: string
        fillStyle: string
        strokeStyle: string
        textAlign: string
        globalAlpha: number
      }> = []
      const ctx = {
        get font() {
          return font
        },
        set font(v: string) {
          font = v
        },
        get fillStyle() {
          return fillStyle
        },
        set fillStyle(v: string) {
          fillStyle = v
        },
        get strokeStyle() {
          return strokeStyle
        },
        set strokeStyle(v: string) {
          strokeStyle = v
        },
        get textAlign() {
          return textAlign
        },
        set textAlign(v: string) {
          textAlign = v
        },
        get globalAlpha() {
          return globalAlpha
        },
        set globalAlpha(v: number) {
          globalAlpha = v
        },
        lineJoin: 'miter',
        lineWidth: 1,
        textBaseline: 'alphabetic',
        direction: 'ltr',
        save() {
          stack.push({ font, fillStyle, strokeStyle, textAlign, globalAlpha })
        },
        restore() {
          const prev = stack.pop()
          if (prev) {
            font = prev.font
            fillStyle = prev.fillStyle
            strokeStyle = prev.strokeStyle
            textAlign = prev.textAlign
            globalAlpha = prev.globalAlpha
          }
        },
        beginPath() {},
        rect() {},
        clip() {},
        drawImage() {},
        fillRect(x: number, y: number, w: number, h: number) {
          fillRects.push({ x, y, w, h, fillStyle, alpha: globalAlpha })
        },
        getImageData(_x: number, _y: number, w: number, h: number) {
          const width = Math.max(1, Math.min(w || 16, 64))
          const height = Math.max(1, Math.min(h || 16, 64))
          const data = new Uint8ClampedArray(width * height * 4)
          for (let i = 0; i < data.length; i += 4) {
            data[i] = pixel[0]
            data[i + 1] = pixel[1]
            data[i + 2] = pixel[2]
            data[i + 3] = 255
          }
          return { width, height, data }
        },
        measureText(text: string) {
          const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(font)
          const size = sizeMatch ? Number(sizeMatch[1]) : 12
          return { width: text.length * size * 0.55 }
        },
        fillText(text: string, x: number, y: number) {
          textDraws.push({
            kind: 'fill',
            text,
            x,
            y,
            font,
            fillStyle,
            strokeStyle,
            textAlign,
            alpha: globalAlpha,
          })
        },
        strokeText(text: string, x: number, y: number) {
          textDraws.push({
            kind: 'stroke',
            text,
            x,
            y,
            font,
            fillStyle,
            strokeStyle,
            textAlign,
            alpha: globalAlpha,
          })
        },
      }
      Object.assign(canvas, {
        getContext: () => ctx,
        toDataURL: (mime = 'image/png') => `data:${mime};base64,MOCK`,
      })
    }
    return el
  }) as typeof doc.createElement
  return { fillRects, textDraws }
}

test('labelPalette returns raw RGB channels for sampled ink and light/dark fallbacks', () => {
  const darkPaper = [15, 25, 35, 255]
  const darkData = new Uint8ClampedArray(Array.from({ length: 160 }, () => darkPaper).flat())
  const darkPalette = labelPalette({ width: 16, height: 10, data: darkData }, 1, 1, 10, 8)
  assert.equal(darkPalette.background, 'rgb(15,25,35)')
  assert.equal(darkPalette.foreground, '#fff')
  assert.deepEqual(darkPalette.backgroundRgb, [15, 25, 35])
  assert.deepEqual(darkPalette.foregroundRgb, [255, 255, 255])

  const lightPaper = [245, 240, 230, 255]
  const lightData = new Uint8ClampedArray(Array.from({ length: 160 }, () => lightPaper).flat())
  const lightPalette = labelPalette({ width: 16, height: 10, data: lightData }, 1, 1, 10, 8)
  assert.equal(lightPalette.foreground, '#000')
  assert.deepEqual(lightPalette.backgroundRgb, [245, 240, 230])
  assert.deepEqual(lightPalette.foregroundRgb, [0, 0, 0])
})

test('drawLabels applies OverlayStyle modes, fonts, scale, padding, alignment, colors, and skips muted rows', async () => {
  const dom = installHappyDOM()
  try {
    const { fillRects, textDraws } = installRecordingCanvas(document, [240, 230, 210])
    const { drawLabels } = await import('../../src/documents/vision')
    const canvas = document.createElement('canvas')
    canvas.width = 400
    canvas.height = 200

    const rows: Row[] = [
      { source: 'Title text', box: { x: 0.1, y: 0.1, width: 0.5, height: 0.25 } },
      { source: 'Watermark', box: { x: 0.1, y: 0.5, width: 0.5, height: 0.25 } },
    ]
    const values = ['标题文字', '水印文字']

    // 1. Translucent mode with serif font, tight padding, start alignment, and muted row 1
    const searchLines: SearchLine[] = []
    drawLabels(canvas, rows, values, false, searchLines, {
      style: {
        background: 'translucent',
        opacity: 0.6,
        fontFamily: 'serif',
        fontScale: 0.75,
        padding: 'tight',
        align: 'start',
        textColor: '#123456',
      },
      muted: new Set([1]),
    })

    assert.equal(fillRects.length, 1, 'Muted row must not paint a background rectangle')
    assert.equal(fillRects[0].fillStyle, 'rgba(240,230,210,0.6)')
    assert.equal(fillRects[0].x, 40, 'Tight padding uses 0px offset')
    assert.equal(fillRects[0].w, 200)
    assert.equal(textDraws.length, 1)
    assert.equal(textDraws[0].kind, 'fill')
    assert.equal(textDraws[0].text, '标题文字')
    assert.match(textDraws[0].font, /serif$/)
    assert.equal(textDraws[0].textAlign, 'start')
    assert.equal(textDraws[0].fillStyle, '#123456')
    assert.equal(searchLines.length, 1, 'Muted row must be omitted from searchable index')
    assert.equal(searchLines[0].text, '标题文字')

    // 2. Text halo mode draws strokeText without fillRect
    fillRects.length = 0
    textDraws.length = 0
    drawLabels(canvas, [rows[0]], ['描边标题'], false, undefined, {
      style: {
        background: 'halo',
        opacity: 0.9,
        fontFamily: 'monospace',
        padding: 'loose',
        align: 'center',
      },
    })
    assert.equal(fillRects.length, 0, 'Halo mode must not paint a rectangle over artwork')
    assert.equal(textDraws.length, 2)
    assert.equal(textDraws[0].kind, 'stroke')
    assert.equal(textDraws[0].strokeStyle, 'rgba(240,230,210,0.9)')
    assert.match(textDraws[0].font, /monospace$/)
    assert.equal(textDraws[0].textAlign, 'center')
    assert.equal(textDraws[1].kind, 'fill')
    assert.equal(textDraws[1].text, '描边标题')
  } finally {
    await dom.restore()
  }
})

test('asText and htmlExport omit muted rows and preserve section headers for remaining rows', () => {
  const rows: Row[] = [
    { source: 'Watermark', section: 1 },
    { source: 'Edited heading', section: 1 },
    { source: 'Page two body', section: 2 },
  ]
  const values = ['水印', '修订标题', '第二页正文']
  const muted = new Set([0])

  const txt = asText(rows, values, 'dual', muted)
  assert.ok(!String(txt.content).includes('Watermark'))
  assert.ok(!String(txt.content).includes('水印'))
  assert.ok(String(txt.content).includes('Edited heading\n修订标题'))
  assert.ok(String(txt.content).includes('Page two body\n第二页正文'))

  const html = htmlExport('Doc', rows, values, 'dual', 'zh-CN', muted)
  assert.ok(!html.content.includes('Watermark'))
  assert.ok(
    html.content.includes('<h2>1</h2>'),
    'Section 1 header should remain when first row is muted',
  )
  assert.ok(html.content.includes('<h2>2</h2>'))
  assert.ok(html.content.includes('Edited heading'))
})

test('Preview overlay style bar updates renderOverlay options and respects muted rows', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()
  try {
    const { Preview } = await import('../../src/ui/documents')
    const { Session } = await import('../../src/ui/common')

    const rows: Row[] = [
      { source: 'Hello', section: 1, box: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 } },
      { source: 'Noise', section: 1, box: { x: 0.1, y: 0.5, width: 0.5, height: 0.2 } },
    ]
    const model: DocumentModel = {
      rows,
      pages: 1,
      image: async () => 'data:image/png;base64,SRC',
      serialize: () => ({ content: '', extension: 'txt', mime: 'text/plain' }),
    }
    const calls: Array<{ options?: OverlayOptions }> = []
    const renderOverlay = async (
      _src: string,
      _rows: Row[],
      _values: string[],
      _pdf?: boolean,
      options?: OverlayOptions,
    ) => {
      calls.push({ options })
      return `data:image/png;base64,OUT-${calls.length}`
    }

    const s = defaults('en-US')
    const config: Config = { settings: s, configured: [], approved: true }
    const session = {
      config,
      s,
      t: (_zh: string, en: string) => en,
      save: async () => config,
      reload: async () => config,
      toast: () => {},
      error: () => {},
    }

    let currentStyle: OverlayStyle = DEFAULT_OVERLAY_STYLE
    const container = document.createElement('div')
    document.body.append(container)
    const draw = (style: OverlayStyle, muted = new Set<number>()) =>
      render(
        <Session.Provider value={session}>
          <Preview
            model={model}
            page={1}
            values={['你好', '噪点']}
            name="poster"
            rows={rows}
            muted={muted}
            style={style}
            onStyleChange={(next) => {
              currentStyle = next
              draw(currentStyle, muted)
            }}
            renderOverlay={renderOverlay}
          />
        </Session.Provider>,
        container,
      )

    draw(currentStyle)
    await flush(20)

    // Switch to Overlay tab
    const overlayTab = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Overlay',
    ) as HTMLButtonElement
    assert.ok(overlayTab)
    overlayTab.click()
    await flush(20)
    assert.equal(calls.length, 1)

    // Change background mode to translucent -> opacity slider appears and renderOverlay re-runs
    const bgSelect = container.querySelector('select[aria-label="Background mode"]') as HTMLSelectElement
    assert.ok(bgSelect)
    bgSelect.value = 'translucent'
    bgSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(20)
    assert.equal(currentStyle.background, 'translucent')
    assert.equal(calls.length, 2)
    assert.equal(calls[1].options?.style?.background, 'translucent')

    const opacitySlider = container.querySelector(
      'input[aria-label="Background opacity"]',
    ) as HTMLInputElement
    assert.ok(opacitySlider, 'Opacity slider should appear in translucent mode')
    opacitySlider.value = '0.5'
    opacitySlider.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(20)
    assert.equal(currentStyle.opacity, 0.5)
    assert.equal(calls.at(-1)?.options?.style?.opacity, 0.5)

    // Change font family and reset style
    const fontSelect = container.querySelector('select[aria-label="Font family"]') as HTMLSelectElement
    fontSelect.value = 'serif'
    fontSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(20)
    assert.equal(currentStyle.fontFamily, 'serif')

    const resetBtn = container.querySelector('button[title="Reset overlay style"]') as HTMLButtonElement
    assert.ok(resetBtn)
    resetBtn.click()
    await flush(20)
    assert.deepEqual(currentStyle, DEFAULT_OVERLAY_STYLE)

    // Muting row 1 triggers renderOverlay with muted=[false, true]
    const beforeMute = calls.length
    draw(currentStyle, new Set([1]))
    await flush(20)
    assert.equal(calls.length, beforeMute + 1)
    assert.deepEqual(calls.at(-1)?.options?.muted, [false, true])

    render(null, container)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Documents supports inline OCR source editing, validation, per-row re-translation, muting, and export propagation', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()

  try {
    installRecordingCanvas(document)
    const translatedInputs: string[] = []
    const config: Config = {
      settings: defaults('en-US'),
      approved: true,
      configured: [],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data: unknown }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'translate') {
        const batch = m.data as { text: string }
        translatedInputs.push(batch.text)
        return { ok: true, value: { text: 'ZH:' + batch.text } }
      }
      return { ok: true, value: true }
    })

    const { Provider } = await import('../../src/ui/common')
    const { Documents } = await import('../../src/ui/documents')

    // 1. Plain subtitle sample has no model.image and no r.box -> Edit source & Mute buttons hidden
    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <Documents images={false} active={true} />
      </Provider>,
      container,
    )
    await flush(20)

    const sampleBtn = [...container.querySelectorAll('button')].find((b) =>
      /sample/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    sampleBtn.click()
    await flush(20)
    assert.equal(container.querySelector('button[title="Edit source"]'), null)
    assert.equal(container.querySelector('button[title="Mute segment"]'), null)
    render(null, container)

    // 2. Image/PDF model with boxed OCR rows
    const pdfExportCalls: Array<{
      values: string[]
      rows?: Row[]
      style?: Partial<OverlayStyle>
      muted?: ReadonlySet<number> | readonly boolean[]
    }> = []
    const ocrRows: Row[] = [
      {
        source: 'Helo OCR world',
        section: 1,
        box: { x: 0.1, y: 0.1, width: 0.5, height: 0.15 },
        lines: [{ text: 'Helo OCR world', box: { x: 0.1, y: 0.1, width: 0.5, height: 0.15 } }],
      },
      {
        source: 'WATERMARK LOGO',
        section: 1,
        box: { x: 0.1, y: 0.4, width: 0.4, height: 0.1 },
      },
      {
        source: 'Footer note',
        section: 1,
        box: { x: 0.1, y: 0.7, width: 0.5, height: 0.1 },
      },
    ]
    const mockParse = async (): Promise<DocumentModel> => ({
      rows: ocrRows,
      pages: 1,
      image: async () => 'data:image/png;base64,MOCKIMG',
      layoutPdf: async (values, _mode, _progress, _signal, _searchable, options) => {
        pdfExportCalls.push({
          values: values.slice(),
          rows: options?.rows,
          style: options?.style,
          muted: options?.muted,
        })
        throw new Error('cancelled')
      },
      serialize: (values, mode, _lang, _signal, options) =>
        asText(options?.rows ?? ocrRows, values, mode, options?.muted),
    })

    render(
      <Provider>
        <Documents images={true} active={true} parse={mockParse} />
      </Provider>,
      container,
    )
    await flush(20)

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    const imgFile = new File(['png'], 'poster.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { value: [imgFile], configurable: true })
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(25)

    assert.ok(container.textContent?.includes('Helo OCR world'))
    assert.equal(container.querySelectorAll('button[title="Edit source"]').length, 3)
    assert.equal(container.querySelectorAll('button[title="Mute segment"]').length, 3)

    // Mute row 1 (WATERMARK LOGO) before batch translation
    const muteButtons = [
      ...container.querySelectorAll('button[title="Mute segment"]'),
    ] as HTMLButtonElement[]
    muteButtons[1].click()
    await flush(15)
    const docRows = [...container.querySelectorAll('.doc-row')]
    assert.ok(docRows[1].classList.contains('muted'), 'Muted row should have muted class')
    assert.ok(container.textContent?.includes('0 / 2 segments'))

    // Batch translate -> must skip muted row 1
    translatedInputs.length = 0
    const translateAllBtn = [...container.querySelectorAll('button.primary')].find((b) =>
      /Translate all/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    translateAllBtn.click()
    await flush(30)
    assert.deepEqual(translatedInputs.sort(), ['Footer note', 'Helo OCR world'])
    assert.ok(container.textContent?.includes('ZH:Helo OCR world'))
    assert.ok(container.textContent?.includes('ZH:Footer note'))
    assert.ok(!container.textContent?.includes('ZH:WATERMARK LOGO'))

    // Edit source of row 0 to fix typo
    const editSourceBtns = [
      ...container.querySelectorAll('button[title="Edit source"]'),
    ] as HTMLButtonElement[]
    editSourceBtns[0].click()
    await flush(15)

    // While editing source, mute buttons must be disabled (busy guard)
    const muteWhileEditing = container.querySelector('button[title="Mute segment"]') as HTMLButtonElement
    assert.equal(muteWhileEditing.disabled, true, 'Mute toggle must be disabled while editing source')

    const sourceTextarea = container.querySelector(
      'textarea[aria-label="Edit source"]',
    ) as HTMLTextAreaElement
    assert.ok(sourceTextarea)

    // Reject > MAX_ROW_CHARS via programmatic input
    sourceTextarea.value = 'x'.repeat(MAX_ROW_CHARS + 1)
    sourceTextarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    const applySourceBtn = [...container.querySelectorAll('button.primary')].find((b) =>
      /Apply source/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    applySourceBtn.click()
    await flush(10)
    // Editor should stay open on validation error
    assert.ok(container.querySelector('textarea[aria-label="Edit source"]'))

    // Apply valid corrected source
    sourceTextarea.value = 'Hello OCR world'
    sourceTextarea.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await flush(10)
    applySourceBtn.click()
    await flush(15)

    assert.ok(container.textContent?.includes('Hello OCR world'))
    assert.ok(container.textContent?.includes('Stale'), 'Prior translation should be marked stale')

    // Re-translate only row 0 via per-row button without clearing row 2
    translatedInputs.length = 0
    const retranslateBtn = [...container.querySelectorAll('button')].find((b) =>
      /Re-translate/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    assert.ok(retranslateBtn, 'Re-translate button should appear after source edit')
    retranslateBtn.click()
    await flush(25)

    assert.deepEqual(translatedInputs, ['Hello OCR world'])
    assert.ok(container.textContent?.includes('ZH:Hello OCR world'))
    assert.ok(container.textContent?.includes('ZH:Footer note'), 'Other rows must remain intact')
    assert.ok(!container.textContent?.includes('Stale'), 'Stale badge should clear after re-translation')

    // Export layout PDF -> verify edited rows (with lines cleared), muted set, and overlayStyle propagate
    const exportBtn = [...container.querySelectorAll('button.primary')].find((b) =>
      /Export/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    exportBtn.click()
    await flush(25)

    assert.equal(pdfExportCalls.length, 1)
    assert.equal(pdfExportCalls[0].rows?.[0].source, 'Hello OCR world')
    assert.equal(pdfExportCalls[0].rows?.[0].lines, undefined, 'Edited row must clear stale OCR lines')
    assert.equal((pdfExportCalls[0].muted as Set<number>).has(1), true)
    assert.deepEqual(pdfExportCalls[0].style, DEFAULT_OVERLAY_STYLE)

    // Restore muted row 1 -> re-enabled immediately
    const restoreBtn = container.querySelector('button[title="Restore segment"]') as HTMLButtonElement
    assert.ok(restoreBtn)
    restoreBtn.click()
    await flush(15)
    assert.ok(!container.querySelectorAll('.doc-row')[1].classList.contains('muted'))
    assert.ok(container.textContent?.includes('2 / 3 segments'))

    render(null, container)
    await flush(15)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Documents defaults image export to PNG, offers WebP/JPEG, persists overlayStyle, and supports clipboard paste replacement', async () => {
  const dom = installHappyDOM({ url: 'chrome-extension://test-extension-id/app.html#documents' })
  const chromeEnv = installChromeFake()
  const prevImage = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  const prevConfirm = Object.getOwnPropertyDescriptor(globalThis, 'confirm')
  const prevCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  const prevRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

  try {
    installRecordingCanvas(document)
    Object.defineProperty(globalThis, 'Image', {
      value: class FakeImage {
        src = ''
        width = 300
        height = 200
        async decode() {}
      },
      configurable: true,
      writable: true,
    })

    const downloads: Array<{ filename: string; type: string }> = []
    const blobUrls = new Map<string, Blob>()
    let urlSeq = 0
    Object.defineProperty(URL, 'createObjectURL', {
      value: (blob: Blob) => {
        const id = `blob:test-${++urlSeq}`
        blobUrls.set(id, blob)
        return id
      },
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: () => {},
      configurable: true,
      writable: true,
    })

    const origAnchorClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) {
        downloads.push({
          filename: this.download,
          type: blobUrls.get(this.href)?.type ?? '',
        })
      }
    }

    const config: Config = {
      settings: defaults('en-US'),
      approved: true,
      configured: [],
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

    const { Provider } = await import('../../src/ui/common')
    const { Documents, OVERLAY_STYLE_STORAGE_KEY } = await import('../../src/ui/documents')

    const parsedFiles: string[] = []
    const mockImageParse = async (file: File): Promise<DocumentModel> => {
      parsedFiles.push(file.name)
      return {
        rows: [
          {
            source: `Text from ${file.name}`,
            section: 1,
            box: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 },
          },
        ],
        pages: 1,
        image: async () => 'data:image/png;base64,AAAA',
        serialize: (values, mode, _lang, _signal, options) =>
          asText(options?.rows ?? [], values, mode, options?.muted),
      }
    }

    const container = document.createElement('div')
    document.body.append(container)
    render(
      <Provider>
        <Documents images={true} active={true} parse={mockImageParse} />
      </Provider>,
      container,
    )
    await flush(20)

    // 1. Load first image -> bottom export bar defaults to PNG and offers PNG, WebP, JPEG + text formats
    const loadViaInput = async (name: string) => {
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
      const imgFile = new File(['png'], name, { type: 'image/png' })
      Object.defineProperty(fileInput, 'files', { value: [imgFile], configurable: true })
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      await flush(25)
    }

    await loadViaInput('shot1.png')
    const exportSelect = () =>
      container.querySelector('select[aria-label="Export format"]') as HTMLSelectElement
    assert.equal(exportSelect().value, 'png')
    const optionValues = [...exportSelect().options].map((o) => o.value)
    assert.deepEqual(optionValues, ['png', 'webp', 'jpeg', 'original', 'html', 'print'])

    // Translate so export button becomes enabled
    const translateBtn = [...container.querySelectorAll('button.primary')].find((b) =>
      /Translate all/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    translateBtn.click()
    await flush(30)

    // Export as PNG, WebP, and JPEG from the bottom export bar
    const exportBtn = () =>
      [...container.querySelectorAll('.doc-export button.primary')][0] as HTMLButtonElement
    exportBtn().click()
    await flush(25)
    assert.equal(downloads.at(-1)?.filename, 'shot1.bilingual.png')
    assert.equal(downloads.at(-1)?.type, 'image/png')

    exportSelect().value = 'webp'
    exportSelect().dispatchEvent(new Event('change', { bubbles: true }))
    await flush(10)
    exportBtn().click()
    await flush(25)
    assert.equal(downloads.at(-1)?.filename, 'shot1.bilingual.webp')
    assert.equal(downloads.at(-1)?.type, 'image/webp')

    exportSelect().value = 'jpeg'
    exportSelect().dispatchEvent(new Event('change', { bubbles: true }))
    await flush(10)
    exportBtn().click()
    await flush(25)
    assert.equal(downloads.at(-1)?.filename, 'shot1.bilingual.jpg')
    assert.equal(downloads.at(-1)?.type, 'image/jpeg')

    // 2. Customize overlay style -> saved to localStorage and retained across second image and remount
    const overlayTab = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Overlay',
    ) as HTMLButtonElement
    overlayTab.click()
    await flush(20)

    const bgSelect = container.querySelector('select[aria-label="Background mode"]') as HTMLSelectElement
    bgSelect.value = 'translucent'
    bgSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await flush(15)
    assert.ok(window.localStorage.getItem(OVERLAY_STYLE_STORAGE_KEY)?.includes('translucent'))

    // 3. Clipboard paste while keepAlive is true asks confirmation; cancel keeps current doc, accept replaces
    let confirmCalls = 0
    let confirmResult = false
    Object.defineProperty(globalThis, 'confirm', {
      value: () => {
        confirmCalls++
        return confirmResult
      },
      configurable: true,
      writable: true,
    })

    const dispatchPaste = (file: File, target: EventTarget = document) => {
      const ev = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(ev, 'clipboardData', {
        value: { files: [file], items: [] },
        configurable: true,
      })
      target.dispatchEvent(ev)
      return ev
    }

    // Paste inside an <input> must be ignored
    const tempInput = document.createElement('input')
    document.body.append(tempInput)
    tempInput.focus()
    dispatchPaste(new File(['img'], 'ignored.png', { type: 'image/png' }), tempInput)
    await flush(15)
    assert.equal(confirmCalls, 0)
    assert.deepEqual(parsedFiles, ['shot1.png'])
    tempInput.remove()

    // Paste on document with keepAlive=true and confirm=false -> rejected
    confirmResult = false
    dispatchPaste(new File(['img'], 'shot2.png', { type: 'image/png' }))
    await flush(15)
    assert.equal(confirmCalls, 1)
    assert.deepEqual(parsedFiles, ['shot1.png'])

    // Paste on document with keepAlive=true and confirm=true -> replaces document
    confirmResult = true
    dispatchPaste(new File(['img'], 'shot2.png', { type: 'image/png' }))
    await flush(25)
    assert.equal(confirmCalls, 2)
    assert.deepEqual(parsedFiles, ['shot1.png', 'shot2.png'])

    // Paste on document with keepAlive=false (no translations yet) -> replaces immediately without confirm
    dispatchPaste(new File(['img'], 'shot3.png', { type: 'image/png' }))
    await flush(25)
    assert.equal(confirmCalls, 2)
    assert.deepEqual(parsedFiles, ['shot1.png', 'shot2.png', 'shot3.png'])

    // Remount Documents -> persisted overlayStyle is restored from localStorage
    render(null, container)
    await flush(15)
    render(
      <Provider>
        <Documents images={true} active={true} parse={mockImageParse} />
      </Provider>,
      container,
    )
    await flush(20)
    await loadViaInput('shot4.png')
    const translateBtn2 = [...container.querySelectorAll('button.primary')].find((b) =>
      /Translate all/i.test(b.textContent ?? ''),
    ) as HTMLButtonElement
    translateBtn2.click()
    await flush(30)
    const overlayTab2 = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Overlay',
    ) as HTMLButtonElement
    overlayTab2.click()
    await flush(20)
    const restoredBg = container.querySelector(
      'select[aria-label="Background mode"]',
    ) as HTMLSelectElement
    assert.equal(restoredBg.value, 'translucent')

    HTMLAnchorElement.prototype.click = origAnchorClick
    render(null, container)
    await flush(15)
  } finally {
    if (prevImage) Object.defineProperty(globalThis, 'Image', prevImage)
    if (prevConfirm) Object.defineProperty(globalThis, 'confirm', prevConfirm)
    if (prevCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', prevCreateObjectURL)
    if (prevRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', prevRevokeObjectURL)
    chromeEnv.restore()
    await dom.restore()
  }
})
