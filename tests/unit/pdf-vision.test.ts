import assert from 'node:assert/strict'
import test from 'node:test'
import { installChromeFake } from './helpers/chrome'
import { installHappyDOM } from './helpers/happy-dom'

// Minimal valid 1x1 baseline JPEG bytes for pdf-lib embedJpg
const TINY_JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
  0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07,
  0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12, 0x13, 0x0f, 0x14,
  0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20, 0x22, 0x2c, 0x23, 0x1c,
  0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27, 0x39, 0x3d, 0x38, 0x32, 0x3c,
  0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0xff,
  0xc4, 0x00, 0xb5, 0x10, 0x00, 0x02, 0x01, 0x03, 0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00,
  0x00, 0x01, 0x7d, 0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51,
  0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1,
  0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a,
  0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73,
  0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93,
  0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2,
  0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca,
  0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8,
  0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xff, 0xda, 0x00, 0x08, 0x01,
  0x01, 0x00, 0x00, 0x3f, 0x00, 0x7b, 0x94, 0x11, 0x00, 0x00, 0x00, 0x00, 0xff, 0xd9,
])

function installCanvasStub(doc: Document) {
  const filledTexts: string[] = []
  const origCreate = doc.createElement.bind(doc)
  doc.createElement = ((tag: string) => {
    const el = origCreate(tag)
    if (tag.toLowerCase() === 'canvas') {
      const canvas = el as HTMLCanvasElement
      let font = '500 12px sans-serif'
      const ctx = {
        get font() {
          return font
        },
        set font(v: string) {
          font = v
        },
        fillStyle: '#fff',
        textBaseline: 'alphabetic',
        direction: 'ltr',
        textAlign: 'start',
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        fillRect() {},
        drawImage() {},
        getImageData(_x: number, _y: number, w: number, h: number) {
          const width = Math.max(1, Math.min(w || 16, 64))
          const height = Math.max(1, Math.min(h || 16, 64))
          return {
            width,
            height,
            data: new Uint8ClampedArray(width * height * 4).fill(240),
          }
        },
        measureText(text: string) {
          const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(font)
          const size = sizeMatch ? Number(sizeMatch[1]) : 12
          return { width: text.length * size * 0.6 }
        },
        fillText(text: string) {
          filledTexts.push(text)
        },
      }
      Object.assign(canvas, {
        getContext: () => ctx,
        toDataURL: (mime = 'image/png') => `data:${mime};base64,MOCK`,
        toBlob: (cb: (blob: Blob | null) => void, mime = 'image/jpeg') => {
          cb(new Blob([TINY_JPEG], { type: mime }))
        },
      })
    }
    return el
  }) as typeof doc.createElement
  return { filledTexts }
}

test('vision Recognizer, imageDocument, drawLabels, and overlayImage cover OCR, CJK balancing, RTL, and errors', async () => {
  const dom = installHappyDOM()
  const chromeEnv = installChromeFake()
  const prevBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  const prevImage = Object.getOwnPropertyDescriptor(globalThis, 'Image')

  try {
    const { filledTexts } = installCanvasStub(document)
    const { Recognizer, imageDocument, drawLabels, overlayImage } =
      await import('../../src/documents/vision')

    let terminated = 0
    const makeWorker = async (_lang: string, onProgress: (n: number) => void) => {
      onProgress(0.5)
      return {
        async recognize() {
          return {
            data: {
              text: 'Hello OCR world',
              blocks: [
                {
                  paragraphs: [
                    {
                      text: 'Hello OCR world',
                      bbox: { x0: 10, y0: 20, x1: 190, y1: 60 },
                      lines: [{ text: 'Hello OCR world', bbox: { x0: 10, y0: 20, x1: 190, y1: 60 } }],
                    },
                  ],
                },
              ],
            },
          }
        },
        async terminate() {
          terminated++
        },
      } as never
    }

    // 1. Recognizer success + fallback text + abort + error
    const canvas = document.createElement('canvas')
    canvas.width = 200
    canvas.height = 100
    const ocr = new Recognizer('eng', makeWorker)
    const rows = await ocr.read(canvas, () => {}, new AbortController().signal)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].source, 'Hello OCR world')
    assert.equal(rows[0].box?.x, 0.05)
    await ocr.close()
    assert.equal(terminated, 1)

    // Fallback to data.text when blocks empty
    const ocrFallback = new Recognizer(
      'eng',
      async () =>
        ({
          async recognize() {
            return { data: { text: 'Plain fallback words', blocks: [] } }
          },
          async terminate() {},
        }) as never,
    )
    const fallbackRows = await ocrFallback.read(canvas, () => {}, new AbortController().signal)
    assert.equal(fallbackRows[0].source, 'Plain fallback words')
    await ocrFallback.close()

    // Error -> 'ocr'
    const ocrErr = new Recognizer(
      'eng',
      async () =>
        ({
          async recognize() {
            throw new Error('wasm crash')
          },
          async terminate() {},
        }) as never,
    )
    await assert.rejects(() => ocrErr.read(canvas, () => {}, new AbortController().signal), /ocr/)
    await ocrErr.close()

    // 2. imageDocument success & >48MP large image error
    let bitmapDims = { width: 400, height: 300 }
    Object.defineProperty(globalThis, 'createImageBitmap', {
      value: async () => ({
        ...bitmapDims,
        close() {},
      }),
      configurable: true,
      writable: true,
    })

    const imgDoc = await imageDocument(
      new Blob(['img']),
      'eng',
      () => {},
      new AbortController().signal,
      makeWorker,
    )
    assert.equal(imgDoc.pages, 1)
    assert.equal(imgDoc.rows.length, 1)
    assert.ok((await imgDoc.image?.(1))?.startsWith('data:image/png'))
    const serialized = await imgDoc.serialize(['你好世界'], 'dual', 'zh-CN')
    assert.ok(String(serialized.content).includes('你好世界'))

    bitmapDims = { width: 8000, height: 8000 }
    await assert.rejects(
      () => imageDocument(new Blob(['huge']), 'eng', () => {}, new AbortController().signal, makeWorker),
      /large/,
    )

    // 3. drawLabels (PDF + CJK line balancing + RTL + empty value search index) & overlayImage
    const searchLines: Array<{ text: string; box: unknown }> = []
    drawLabels(
      canvas,
      [
        {
          source: 'A long Chinese sentence that wraps across multiple lines for balancing',
          box: { x: 0.05, y: 0.05, width: 0.45, height: 0.4, lineHeight: 0.14 },
        },
        {
          source: 'RTL sample',
          box: { x: 0.55, y: 0.05, width: 0.4, height: 0.25 },
        },
        {
          source: 'Untranslated original',
          box: { x: 0.05, y: 0.6, width: 0.4, height: 0.2 },
        },
      ],
      ['这是一段用于测试中文换行均衡渲染效果的示例译文内容。', 'مرحبا بالعالم', ''],
      true,
      searchLines as never,
    )
    assert.ok(filledTexts.length >= 2)
    assert.ok(searchLines.some((s) => s.text === 'Untranslated original'))

    Object.defineProperty(globalThis, 'Image', {
      value: class FakeImage {
        src = ''
        width = 200
        height = 100
        async decode() {}
      },
      configurable: true,
      writable: true,
    })
    const overlaid = await overlayImage(
      'data:image/png;base64,AAA',
      [{ source: 'Hello', box: { x: 0.1, y: 0.1, width: 0.5, height: 0.2 } }],
      ['你好'],
      false,
    )
    assert.ok(overlaid.startsWith('data:image/png'))
  } finally {
    if (prevBitmap) Object.defineProperty(globalThis, 'createImageBitmap', prevBitmap)
    else delete (globalThis as Record<string, unknown>).createImageBitmap
    if (prevImage) Object.defineProperty(globalThis, 'Image', prevImage)
    chromeEnv.restore()
    await dom.restore()
  }
})

test('pdfDocument extracts text, falls back to OCR, renders page previews, exports searchable layoutPdf, and handles errors', async () => {
  const dom = installHappyDOM()
  const chromeEnv = installChromeFake()
  try {
    installCanvasStub(document)
    const { pdfDocument } = await import('../../src/documents/pdf')
    const { Recognizer } = await import('../../src/documents/vision')

    let destroyed = 0
    const makeFakePdfModule = (numPages: number, rejectWith?: Error) => ({
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument() {
        return {
          promise: rejectWith
            ? Promise.reject(rejectWith)
            : Promise.resolve({
                numPages,
                async getPage(n: number) {
                  return {
                    getViewport({ scale }: { scale: number }) {
                      return {
                        width: 400 * scale,
                        height: 600 * scale,
                        convertToViewportPoint: (x: number, y: number) => [x * scale, (600 - y) * scale],
                      }
                    },
                    async getTextContent() {
                      if (n === 1) {
                        return {
                          items: [
                            {
                              str: 'Hello PDF page one.',
                              transform: [12, 0, 0, 12, 40, 500],
                              width: 150,
                              height: 12,
                              hasEOL: true,
                            },
                          ],
                        }
                      }
                      // Page 2 has no embedded text -> triggers OCR fallback
                      return { items: [] }
                    },
                    render() {
                      return { promise: Promise.resolve() }
                    },
                    cleanup() {},
                  }
                },
              }),
          async destroy() {
            destroyed++
          },
        }
      },
    })

    const makeRecognizer = () =>
      new Recognizer(
        'eng',
        async () =>
          ({
            async recognize() {
              return {
                data: {
                  text: 'Scanned page two text',
                  blocks: [
                    {
                      paragraphs: [
                        {
                          text: 'Scanned page two text',
                          bbox: { x0: 20, y0: 30, x1: 300, y1: 80 },
                          lines: [
                            { text: 'Scanned page two text', bbox: { x0: 20, y0: 30, x1: 300, y1: 80 } },
                          ],
                        },
                      ],
                    },
                  ],
                },
              }
            },
            async terminate() {},
          }) as never,
      )

    const progresses: number[] = []
    const doc = await pdfDocument(
      new Uint8Array([1, 2, 3]),
      'eng',
      (p) => progresses.push(p),
      new AbortController().signal,
      false,
      {
        loadPdf: async () => makeFakePdfModule(2) as never,
        makeRecognizer,
      },
    )

    assert.equal(doc.pages, 2)
    assert.equal(doc.rows.length, 2)
    assert.equal(doc.rows[0].source, 'Hello PDF page one.')
    assert.equal(doc.rows[1].source, 'Scanned page two text')

    // Page image preview & text serialization
    const previewUrl = await doc.image?.(1)
    assert.ok(previewUrl?.startsWith('data:image/jpeg'))
    const textOut = await doc.serialize(['你好第一页', '扫描第二页'], 'dual', 'zh-CN')
    assert.ok(String(textOut.content).includes('你好第一页'))

    // Searchable dual-mode layoutPdf export
    const pdfOut = await doc.layoutPdf?.(
      ['你好第一页', '扫描第二页'],
      'dual',
      () => {},
      new AbortController().signal,
      true,
    )
    assert.equal(pdfOut?.extension, 'pdf')
    assert.ok(pdfOut && pdfOut.content instanceof Uint8Array && pdfOut.content.byteLength > 100)

    // Only-mode non-searchable layoutPdf export
    const onlyOut = await doc.layoutPdf?.(
      ['你好第一页', ''],
      'only',
      () => {},
      new AbortController().signal,
      false,
    )
    assert.equal(onlyOut?.extension, 'pdf')

    doc.dispose?.()
    doc.dispose?.()
    // PDF.js teardown is queued once after active renders unwind.
    await Promise.resolve()
    assert.equal(destroyed, 1)

    // Error paths: >500 pages -> 'large', PasswordException -> 'encrypted', aborted -> 'cancelled'
    await assert.rejects(
      () =>
        pdfDocument(new Uint8Array([1]), 'eng', () => {}, new AbortController().signal, false, {
          loadPdf: async () => makeFakePdfModule(501) as never,
          makeRecognizer,
        }),
      /large/,
    )

    const pwErr = new Error('password')
    pwErr.name = 'PasswordException'
    await assert.rejects(
      () =>
        pdfDocument(new Uint8Array([1]), 'eng', () => {}, new AbortController().signal, false, {
          loadPdf: async () => makeFakePdfModule(1, pwErr) as never,
          makeRecognizer,
        }),
      /encrypted/,
    )

    const aborted = new AbortController()
    aborted.abort()
    await assert.rejects(
      () =>
        pdfDocument(new Uint8Array([1]), 'eng', () => {}, aborted.signal, false, {
          loadPdf: async () => makeFakePdfModule(1) as never,
          makeRecognizer,
        }),
      /cancelled/,
    )
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('drawLabels skips getImageData when unneeded, samples bounded regions before painting, and uses willReadFrequently', async () => {
  const dom = installHappyDOM()
  const prevImage = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  try {
    const { drawLabels, overlayImage } = await import('../../src/documents/vision')
    const { labelPalette } = await import('../../src/documents/palette')

    const width = 400
    const height = 200
    const pixels = new Uint8ClampedArray(width * height * 4)
    // Paint top half light beige [240, 230, 210], bottom half dark navy [20, 30, 50]
    for (let y = 0; y < height; y++) {
      const color = y < 100 ? [240, 230, 210] : [20, 30, 50]
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4
        pixels[idx] = color[0]
        pixels[idx + 1] = color[1]
        pixels[idx + 2] = color[2]
        pixels[idx + 3] = 255
      }
    }

    const contextOptions: unknown[] = []
    const getImageDataCalls: Array<{ x: number; y: number; w: number; h: number }> = []
    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = []
    const fillTextCalls: Array<{ text: string; fillStyle: string }> = []
    let mutatingPainted = false

    const origCreate = document.createElement.bind(document)
    const makeCanvas = () => {
      const canvas = origCreate('canvas') as HTMLCanvasElement
      canvas.width = width
      canvas.height = height
      let font = '500 12px sans-serif'
      let fillStyle = '#fff'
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
        strokeStyle: '#000',
        globalAlpha: 1,
        lineJoin: 'miter',
        lineWidth: 1,
        textBaseline: 'alphabetic',
        direction: 'ltr',
        textAlign: 'start',
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        drawImage() {},
        fillRect(x: number, y: number, w: number, h: number) {
          fillRectCalls.push({ x, y, w, h, fillStyle })
          // Mutate backing pixels when painting so sampling-after-painting would be detected
          if (mutatingPainted) {
            for (let py = Math.max(0, Math.floor(y)); py < Math.min(height, Math.ceil(y + h)); py++) {
              for (let px = Math.max(0, Math.floor(x)); px < Math.min(width, Math.ceil(x + w)); px++) {
                const idx = (py * width + px) * 4
                pixels[idx] = 255
                pixels[idx + 1] = 0
                pixels[idx + 2] = 255
              }
            }
          }
        },
        getImageData(sx: number, sy: number, sw: number, sh: number) {
          getImageDataCalls.push({ x: sx, y: sy, w: sw, h: sh })
          const out = new Uint8ClampedArray(sw * sh * 4)
          for (let row = 0; row < sh; row++) {
            const srcStart = ((sy + row) * width + sx) * 4
            out.set(pixels.subarray(srcStart, srcStart + sw * 4), row * sw * 4)
          }
          return { width: sw, height: sh, data: out }
        },
        measureText(text: string) {
          return { width: text.length * 8 }
        },
        fillText(text: string) {
          fillTextCalls.push({ text, fillStyle })
        },
      }
      Object.assign(canvas, {
        getContext: (_type: string, opts?: unknown) => {
          contextOptions.push(opts)
          return ctx
        },
        toDataURL: () => 'data:image/png;base64,OK',
      })
      return canvas
    }

    const canvas = makeCanvas()
    const rows = [
      { source: 'Top row', box: { x: 0.1, y: 0.1, width: 0.3, height: 0.2 } },
      { source: 'Bottom row', box: { x: 0.1, y: 0.6, width: 0.3, height: 0.2 } },
    ]

    // 1. No active translated rows -> zero getImageData calls, returns false, preserves search index
    const searchIndex: Array<{ text: string; box: unknown }> = []
    assert.equal(drawLabels(canvas, rows, ['', '   '], true, searchIndex as never), false)
    assert.equal(getImageDataCalls.length, 0)
    assert.equal(searchIndex.length, 2)

    // 2. All rows muted -> zero getImageData calls, returns false
    assert.equal(
      drawLabels(canvas, rows, ['译文一', '译文二'], true, undefined, { muted: new Set([0, 1]) }),
      false,
    )
    assert.equal(getImageDataCalls.length, 0)

    // 3. Custom backgroundColor & textColor -> zero getImageData calls, returns true
    assert.equal(
      drawLabels(canvas, rows, ['译文一', ''], true, undefined, {
        style: { backgroundColor: '#112233', textColor: '#ffffff' },
      }),
      true,
    )
    assert.equal(getImageDataCalls.length, 0)
    assert.deepEqual(contextOptions.at(-1), { willReadFrequently: true })
    assert.equal(fillRectCalls.at(-1)?.fillStyle, '#112233')
    assert.equal(fillTextCalls.at(-1)?.fillStyle, '#ffffff')

    // 4. Palette sampling reads only bounded per-row regions (with 1px vertical margin) before painting
    fillRectCalls.length = 0
    fillTextCalls.length = 0
    mutatingPainted = true
    const overlapRows = [
      { source: 'Row A', box: { x: 0.1, y: 0.1, width: 0.25, height: 0.2 } },
      { source: 'Row B', box: { x: 0.15, y: 0.15, width: 0.25, height: 0.2 } },
    ]
    const expectedA = labelPalette({ width, height, data: pixels.slice() }, 40, 20, 100, 40)
    const expectedB = labelPalette({ width, height, data: pixels.slice() }, 60, 30, 100, 40)
    assert.equal(drawLabels(canvas, overlapRows, ['甲', '乙'], true), true)
    assert.equal(getImageDataCalls.length, 2)
    assert.deepEqual(getImageDataCalls[0], { x: 40, y: 19, w: 100, h: 43 })
    assert.deepEqual(getImageDataCalls[1], { x: 60, y: 29, w: 100, h: 43 })
    assert.equal(fillRectCalls[0].fillStyle, expectedA.background)
    assert.equal(fillRectCalls[1].fillStyle, expectedB.background)

    // 5. overlayImage requests willReadFrequently: true
    contextOptions.length = 0
    document.createElement = ((tag: string) =>
      tag.toLowerCase() === 'canvas' ? makeCanvas() : origCreate(tag)) as typeof document.createElement
    Object.defineProperty(globalThis, 'Image', {
      value: class FakeImage {
        src = ''
        width = width
        height = height
        async decode() {}
      },
      configurable: true,
      writable: true,
    })
    await overlayImage('data:image/png;base64,AAA', [], [])
    assert.deepEqual(contextOptions[0], { willReadFrequently: true })
  } finally {
    if (prevImage) Object.defineProperty(globalThis, 'Image', prevImage)
    await dom.restore()
  }
})

test('layoutPdf reuses embedded source PDFImage on unchanged dual-mode pages and halves JPEG budget usage', async () => {
  const dom = installHappyDOM()
  const { PDFDocument, PDFPage } = await import('pdf-lib')
  const origEmbedJpg = PDFDocument.prototype.embedJpg
  const origDrawImage = PDFPage.prototype.drawImage
  try {
    const { layoutPdf } = await import('../../src/documents/pdf')
    let toBlobCalls = 0
    let embedJpgCalls = 0
    const drawnImages: unknown[] = []

    const origCreate = document.createElement.bind(document)
    document.createElement = ((tag: string) => {
      const el = origCreate(tag)
      if (tag.toLowerCase() === 'canvas') {
        const ctx = {
          font: '500 12px sans-serif',
          fillStyle: '#fff',
          textBaseline: 'alphabetic',
          direction: 'ltr',
          textAlign: 'start',
          save() {},
          restore() {},
          beginPath() {},
          rect() {},
          clip() {},
          fillRect() {},
          getImageData(_x: number, _y: number, w: number, h: number) {
            return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(240) }
          },
          measureText(text: string) {
            return { width: text.length * 8 }
          },
          fillText() {},
        }
        Object.assign(el, {
          getContext: () => ctx,
          toBlob: (cb: (blob: Blob | null) => void) => {
            toBlobCalls++
            // Simulate a 45 MB JPEG size while still providing valid TINY_JPEG bytes
            const blob = {
              size: 45 * 1024 * 1024,
              arrayBuffer: async () => TINY_JPEG.slice().buffer,
            } as unknown as Blob
            cb(blob)
          },
        })
      }
      return el
    }) as typeof document.createElement

    PDFDocument.prototype.embedJpg = async function (bytes) {
      embedJpgCalls++
      return origEmbedJpg.call(this, bytes)
    }
    PDFPage.prototype.drawImage = function (image, opts) {
      drawnImages.push(image)
      return origDrawImage.call(this, image, opts)
    }

    const fakeDoc = {
      numPages: 2,
      async getPage() {
        return {
          getViewport: ({ scale }: { scale: number }) => ({ width: 400 * scale, height: 600 * scale }),
          render: () => ({ promise: Promise.resolve(), cancel() {} }),
          cleanup() {},
        }
      },
    } as never

    // Page 1 is untranslated (45 MB once), Page 2 is muted (45 MB once) => 90 MB total <= 120 MB budget
    const rows = [
      { source: 'Page 1 untranslated', section: 1, box: { x: 0.1, y: 0.1, width: 0.4, height: 0.1 } },
      { source: 'Page 2 muted', section: 2, box: { x: 0.1, y: 0.1, width: 0.4, height: 0.1 } },
    ]
    const out = await layoutPdf(
      fakeDoc,
      rows,
      ['', '已静音'],
      'dual',
      () => {},
      new AbortController().signal,
      false,
      { muted: new Set([1]) },
    )
    assert.ok(out.content instanceof Uint8Array && out.content.byteLength > 100)
    assert.equal(toBlobCalls, 2, 'Each unchanged dual-mode page must encode JPEG only once')
    assert.equal(embedJpgCalls, 2)
    assert.equal(drawnImages.length, 4)
    assert.equal(drawnImages[0], drawnImages[1], 'Page 1 must reuse the same PDFImage on both halves')
    assert.equal(drawnImages[2], drawnImages[3], 'Page 2 must reuse the same PDFImage on both halves')

    // Page 1 translated (2 * 45 MB = 90 MB) + Page 2 unchanged (45 MB) => 135 MB > 120 MB -> 'large'
    toBlobCalls = 0
    await assert.rejects(
      () =>
        layoutPdf(
          fakeDoc,
          rows,
          ['已翻译第一页', ''],
          'dual',
          () => {},
          new AbortController().signal,
          false,
        ),
      /large/,
    )
    assert.equal(toBlobCalls, 3)
  } finally {
    PDFDocument.prototype.embedJpg = origEmbedJpg
    PDFPage.prototype.drawImage = origDrawImage
    await dom.restore()
  }
})

test('pdfDocument and layoutPdf race AbortSignal across getPage, getTextContent, toBlob, arrayBuffer, and output.save, and lifecycle destroys immediately on abort', async () => {
  const dom = installHappyDOM()
  const chromeEnv = installChromeFake()
  const { PDFDocument } = await import('pdf-lib')
  const origSave = PDFDocument.prototype.save
  try {
    const { createPdfLifecycle, layoutPdf, pdfDocument } = await import('../../src/documents/pdf')
    const { Recognizer } = await import('../../src/documents/vision')
    const makeRecognizer = () => new Recognizer('eng', async () => ({}) as never)

    // 1. pdfDocument aborts during doc.getPage
    {
      const pageDeferred = createDeferred<unknown>()
      let destroyed = 0
      const controller = new AbortController()
      const pending = pdfDocument(new Uint8Array([1]), 'eng', () => {}, controller.signal, false, {
        loadPdf: async () =>
          ({
            GlobalWorkerOptions: { workerSrc: '' },
            getDocument: () => ({
              promise: Promise.resolve({
                numPages: 1,
                getPage: () => pageDeferred.promise,
              }),
              async destroy() {
                destroyed++
              },
            }),
          }) as never,
        makeRecognizer,
      })
      await new Promise((r) => setTimeout(r, 10))
      controller.abort()
      await assert.rejects(pending, /cancelled/)
      assert.equal(destroyed, 1)
    }

    // 2. pdfDocument aborts during page.getTextContent
    {
      const textDeferred = createDeferred<unknown>()
      let cleaned = 0
      const controller = new AbortController()
      const pending = pdfDocument(new Uint8Array([1]), 'eng', () => {}, controller.signal, false, {
        loadPdf: async () =>
          ({
            GlobalWorkerOptions: { workerSrc: '' },
            getDocument: () => ({
              promise: Promise.resolve({
                numPages: 1,
                getPage: async () => ({
                  getTextContent: () => textDeferred.promise,
                  cleanup() {
                    cleaned++
                  },
                }),
              }),
              async destroy() {},
            }),
          }) as never,
        makeRecognizer,
      })
      await new Promise((r) => setTimeout(r, 10))
      controller.abort()
      await assert.rejects(pending, /cancelled/)
      assert.equal(cleaned, 1)
    }

    // 3. layoutPdf aborts during doc.getPage
    {
      const pageDeferred = createDeferred<unknown>()
      const controller = new AbortController()
      const pending = layoutPdf(
        { numPages: 1, getPage: () => pageDeferred.promise } as never,
        [],
        [],
        'dual',
        () => {},
        controller.signal,
        false,
      )
      await new Promise((r) => setTimeout(r, 10))
      controller.abort()
      await assert.rejects(pending, /cancelled/)
    }

    // 4. layoutPdf aborts during canvas.toBlob
    {
      const origCreate = document.createElement.bind(document)
      const toBlobStarted = createDeferred<void>()
      document.createElement = ((tag: string) => {
        const el = origCreate(tag)
        if (tag.toLowerCase() === 'canvas') {
          Object.assign(el, {
            getContext: () => ({}),
            toBlob: () => {
              toBlobStarted.resolve()
              // Never invokes callback
            },
          })
        }
        return el
      }) as typeof document.createElement

      const controller = new AbortController()
      const pending = layoutPdf(
        {
          numPages: 1,
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({ width: 200 * scale, height: 300 * scale }),
            render: () => ({ promise: Promise.resolve(), cancel() {} }),
            cleanup() {},
          }),
        } as never,
        [],
        [],
        'dual',
        () => {},
        controller.signal,
        false,
      )
      await toBlobStarted.promise
      controller.abort()
      await assert.rejects(pending, /cancelled/)
      document.createElement = origCreate
    }

    // 5. layoutPdf aborts during jpeg.arrayBuffer
    {
      const origCreate = document.createElement.bind(document)
      const abStarted = createDeferred<void>()
      const abDeferred = createDeferred<ArrayBuffer>()
      document.createElement = ((tag: string) => {
        const el = origCreate(tag)
        if (tag.toLowerCase() === 'canvas') {
          Object.assign(el, {
            getContext: () => ({}),
            toBlob: (cb: (blob: Blob | null) => void) => {
              cb({
                size: 100,
                arrayBuffer: () => {
                  abStarted.resolve()
                  return abDeferred.promise
                },
              } as unknown as Blob)
            },
          })
        }
        return el
      }) as typeof document.createElement

      const controller = new AbortController()
      const pending = layoutPdf(
        {
          numPages: 1,
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({ width: 200 * scale, height: 300 * scale }),
            render: () => ({ promise: Promise.resolve(), cancel() {} }),
            cleanup() {},
          }),
        } as never,
        [],
        [],
        'dual',
        () => {},
        controller.signal,
        false,
      )
      await abStarted.promise
      controller.abort()
      await assert.rejects(pending, /cancelled/)
      document.createElement = origCreate
    }

    // 6. layoutPdf aborts during deferred output.save AND createPdfLifecycle calls destroy() immediately
    {
      installCanvasStub(document)
      const saveStarted = createDeferred<void>()
      const saveDeferred = createDeferred<Uint8Array>()
      PDFDocument.prototype.save = function () {
        saveStarted.resolve()
        return saveDeferred.promise
      }

      let destroyCalls = 0
      const lifecycle = createPdfLifecycle(async () => {
        destroyCalls++
      })
      const fakeDoc = {
        numPages: 1,
        getPage: async () => ({
          getViewport: ({ scale }: { scale: number }) => ({ width: 200 * scale, height: 300 * scale }),
          render: () => ({ promise: Promise.resolve(), cancel() {} }),
          cleanup() {},
        }),
      } as never

      const pending = lifecycle.run((runSignal) =>
        layoutPdf(fakeDoc, [], [], 'dual', () => {}, runSignal, false),
      )
      await saveStarted.promise
      assert.equal(destroyCalls, 0)

      lifecycle.dispose()
      await assert.rejects(pending, /cancelled/)
      await Promise.resolve()
      assert.equal(
        destroyCalls,
        1,
        'createPdfLifecycle must invoke destroy() immediately without waiting on unsettled output.save',
      )

      // Resolving the deferred save later must not cause errors or duplicate destroy() calls
      saveDeferred.resolve(new Uint8Array([1, 2, 3]))
      await Promise.resolve()
      assert.equal(destroyCalls, 1)
    }
  } finally {
    PDFDocument.prototype.save = origSave
    chromeEnv.restore()
    await dom.restore()
  }
})
