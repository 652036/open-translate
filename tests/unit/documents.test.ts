import test from 'node:test'
import assert from 'node:assert/strict'
import { decode, plainDocument } from '../../src/documents/plain'
import { htmlExport, MAX_ROWS, replacePageRows } from '../../src/documents/model'
import { pageImageCoverage, pdfParagraphs, pdfRows, shouldAutoOCR } from '../../src/documents/pdf'
import { addTextLayer } from '../../src/documents/pdf-layer'
import { PDFDocument } from 'pdf-lib'
import { labelPalette } from '../../src/documents/palette'
import { drawLabels, formatOCRError, labelWords, ocrLanguages } from '../../src/documents/vision'
import { accepted, fetchWithSafeRedirects, imageExtensions } from '../../src/documents/index'
import { defaultOCRLanguage } from '../../src/shared/ocr'
import { normalizeSettings } from '../../src/shared/settings'
import { codeOf, explain } from '../../src/shared/errors'

test('image and PDF overlays respect dark backgrounds and CJK punctuation', () => {
  const paper = [17, 49, 55, 255]
  const ink = [255, 249, 239, 255]
  const data = new Uint8ClampedArray(
    Array.from({ length: 160 }, (_, i) => (i % 5 === 0 && i > 16 && i < 144 ? ink : paper)).flat(),
  )
  assert.deepEqual(labelPalette({ width: 16, height: 10, data }, 0, 1, 16, 8), {
    background: 'rgb(17,49,55)',
    foreground: 'rgb(255,249,239)',
  })
  data.set(Array.from({ length: 160 }, () => [235, 235, 235, 255]).flat())
  assert.equal(labelPalette({ width: 16, height: 10, data }, 1, 1, 11, 8).foreground, '#000')
  for (const text of [
    '风吹起了《自然笔记》，月亮只有一个。',
    '「月」はどこですか？',
    'Café in the city.',
  ]) {
    const parts = labelWords(text)
    assert.equal(parts.join(''), text)
    assert.ok(parts.every((part) => !/^[》」。？，]/u.test(part) && !/[《「]$/u.test(part)))
  }
})

for (const ext of ['srt', 'vtt']) {
  test(ext + ' roundtrip preserves identifiers, metadata, line endings, timestamps and tags', () => {
    const header = ext === 'vtt' ? 'WEBVTT\r\n\r\nNOTE source test\r\n\r\n' : ''
    const a = ext === 'vtt' ? '00:01.100 --> 00:03.500 line:90%' : '00:00:01,100 --> 00:00:03,500'
    const b = ext === 'vtt' ? '00:04.000 --> 00:05.900' : '00:00:04,000 --> 00:00:05,900'
    const src =
      header + 'first\r\n' + a + '\r\n<i>Hello</i>\r\nworld!\r\n\r\n2\r\n' + b + '\r\nSecond line\r\n'
    const doc = plainDocument(src, ext)
    assert.equal(
      doc.rows[0].label,
      ext === 'vtt' ? '00:01.100 → 00:03.500' : '00:00:01,100 → 00:00:03,500',
    )
    assert.deepEqual(
      doc.rows.map((r) => r.source),
      ['⟦0⟧Hello⟦1⟧ world!', 'Second line'],
    )
    const out = doc.serialize(['⟦0⟧你好⟦1⟧ 世界！', '第二句'], 'dual', 'zh-CN')
    assert.equal(
      out.content,
      src
        .replace('world!', 'world!\r\n<i>你好</i> 世界！')
        .replace('Second line', 'Second line\r\n第二句'),
    )
    const only = doc.serialize(['你好', ''], 'only', 'zh-CN')
    assert.equal(only.content, src.replace('<i>Hello</i>\r\nworld!', '你好'))
    assert.equal(plainDocument(out.content as string, ext).rows.length, 2)
  })
}
test('ASS and LRC keep timing and render bilingual speech using format-specific separators', () => {
  const timed = 'Dialogue: 0,0:00:04.10,0:00:09.50,Default,,0,0,0,,'
  const a = plainDocument('[Events]\n' + timed + 'Hello, world!', 'ass')
  assert.equal(
    a.serialize(['你好！'], 'dual', 'zh-CN').content,
    '[Events]\n' + timed + 'Hello, world!\\N你好！',
  )
  const lrc = plainDocument('[ar:Band]\n[01:11.01][02:12.02]Rain', 'lrc')
  assert.equal(
    lrc.serialize(['雨'], 'dual', 'zh-CN').content,
    '[ar:Band]\n[01:11.01][02:12.02]Rain / 雨',
  )
})
test('Markdown protects link targets, inline code, front matter and fenced code', () => {
  const code = String.fromCharCode(96)
  const source = [
    '---',
    'title: test',
    '---',
    '# Notes',
    'See [this](https://a.test) or ' + code + 'run()' + code + '.',
    '~~~js',
    'let x = 2',
    '~~~',
    '',
  ].join('\n')
  const doc = plainDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    ['Notes', 'See [this⟦0⟧ or ⟦1⟧.'],
  )
  const out = doc.serialize(['笔记', '参见[这里⟦0⟧或⟦1⟧。'], 'only', 'zh-CN')
  assert.equal(
    out.content,
    source
      .replace('Notes', '笔记')
      .replace('See [this', '参见[这里')
      .replace(' or ', '或')
      .replace(code + '.', code + '。'),
  )
})
test('plain text maintains whitespace and UTF-16LE is decoded', () => {
  const src = decode(Uint8Array.from(Buffer.from('\uFEFF  Hello\n\n  World\n', 'utf16le')))
  const doc = plainDocument(src, 'txt')
  assert.equal(
    doc.serialize(['你好', '世界'], 'dual', 'zh-CN').content,
    '  Hello\n  你好\n\n  World\n  世界\n',
  )
  assert.throws(() => plainDocument('9\n123', 'txt'), /noText/)
  assert.throws(() => plainDocument('Hello\n'.repeat(MAX_ROWS + 1), 'txt'), /large/)
})
test('HTML export never treats filename, source or translation as HTML', () => {
  const html = htmlExport(
    '<script>alert(1)</script>',
    [{ source: '<img onerror=alert()>' }],
    ['</p><iframe>'],
    'dual',
    'zh-CN',
  ).content
  assert.doesNotMatch(html, /<script|<img|<iframe/)
  assert.match(html, /&lt;iframe&gt;/)
})
test('PDF extraction combines wrapped lines and separates headings, columns and hyphenation', () => {
  const word = (str: string, x: number, y: number, height = 12) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    height,
    width: 100,
    hasEOL: true,
  })
  const words = [
    word('A heading', 12, 508, 20),
    word('A para-', 12, 475),
    word('graph in two lines.', 12, 460),
    word('Another column', 220, 506),
    word('第二', 220, 464),
    word('段落。', 220, 448),
  ]
  assert.deepEqual(pdfParagraphs(words), [
    'A heading',
    'A paragraph in two lines.',
    'Another column',
    '第二段落。',
  ])
})
test('PDF text geometry is normalized, accounts for the viewport and clips off-page rectangles', () => {
  const viewport = {
    width: 100,
    height: 200,
    convertToViewportPoint: (x: number, y: number) => [x, 200 - y],
  }
  const item = {
    str: 'Sentence',
    transform: [10, 0, 0, 10, -5, 180],
    height: 10,
    width: 90,
    hasEOL: true,
  }
  const [first, second] = pdfRows([item, { ...item, transform: [10, 0, 0, 10, 165, 140] }], viewport, 4)
  assert.equal(first.section, 4)
  assert.equal(first.box?.x, 0)
  assert.equal(first.box?.width, 0.85)
  assert.ok(Math.abs(first.box!.y - 0.056) < 0.00001)
  assert.equal(second.box, undefined)
  assert.deepEqual(second.lines, [])
})

test('PDF search maps survive multiple alphabets, supplementary characters and page offsets', async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const source = await PDFDocument.create()
  const page = source.addPage([1200, 800])
  const lines = Array.from({ length: 16 }, (_, i) => ({
    text:
      Array.from({ length: 35 }, (_, n) => String.fromCodePoint(0x4e00 + i * 35 + n)).join('') + '𠮷',
    box: { x: 0.1, y: 0.05 + i * 0.05, width: 0.8, height: 0.015 },
  }))
  addTextLayer(page, lines, 600, 600)
  const task = getDocument({ data: await source.save() })
  try {
    const doc = await task.promise
    const result = await (await doc.getPage(1)).getTextContent()
    const text = result.items.map((item) => ('str' in item ? item.str : '')).join('')
    assert.equal(text, lines.map((line) => line.text).join(''))
    for (const item of result.items) {
      if ('str' in item && item.str) {
        assert.ok(item.transform[4] >= 659.9)
        assert.ok(item.transform[4] + item.width <= 1140.1)
      }
    }
  } finally {
    await task.destroy()
  }
})
test('interleaved two-column PDF prose reads down each column and respects full-width headings', () => {
  const line = (str: string, x: number, y: number, width = 210, height = 11) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    hasEOL: true,
  })
  const columns = (y: number) => [
    line('The train leaves the city', 26, y),
    line('A very distant object', 300, y),
    line('and soon the trees appear', 26, y - 15),
    line('appears to travel with', 300, y - 15),
    line('to move quickly.', 26, y - 30, 145),
    line('the observer.', 300, y - 30, 120),
  ]
  const items = [
    line('Light and distance', 26, 700, 488, 22),
    ...columns(660),
    line('Another view', 26, 580, 488, 22),
    ...columns(540),
  ]
  const expected = [
    'The train leaves the city and soon the trees appear to move quickly.',
    'A very distant object appears to travel with the observer.',
  ]
  assert.deepEqual(pdfParagraphs(items), [
    'Light and distance',
    ...expected,
    'Another view',
    ...expected,
  ])
  const table = ['Alpha', 'Bravo', 'Delta'].flatMap((label, i) => [
    line(label, 26, 480 - i * 15, 65),
    line('Value ' + i, 300, 480 - i * 15, 88),
  ])
  assert.deepEqual(
    pdfParagraphs(table),
    table.map((row) => row.str),
  )
})

test('OCR settings persist valid languages including Traditional Chinese and dual packs, with source fallback', () => {
  assert.ok('chi_tra' in ocrLanguages)
  assert.ok('chi_sim+eng' in ocrLanguages)
  assert.ok('chi_tra+eng' in ocrLanguages)
  assert.ok('jpn+eng' in ocrLanguages)
  assert.equal(normalizeSettings({ ocrLanguage: 'chi_tra+eng' }).ocrLanguage, 'chi_tra+eng')
  assert.equal(normalizeSettings({ ocrLanguage: 'invalid_lang' }).ocrLanguage, undefined)
  assert.equal(normalizeSettings({}).ocrLanguage, undefined)
  assert.equal(defaultOCRLanguage('zh-TW'), 'chi_tra')
  assert.equal(defaultOCRLanguage('zh-CN'), 'chi_sim')
  assert.equal(defaultOCRLanguage('ja'), 'jpn')
  assert.equal(defaultOCRLanguage('auto'), 'eng')
  assert.equal(defaultOCRLanguage('ar'), 'eng')
})

test('accepted image formats include gif and avif, and safe redirect fetching enforces hops, schemes, credentials and permissions', async () => {
  assert.ok(imageExtensions.includes('gif'))
  assert.ok(imageExtensions.includes('avif'))
  assert.ok(accepted.includes('.gif'))
  assert.ok(accepted.includes('.avif'))

  const requestedOrigins: string[] = []
  const seenCalls: { url: string; init?: RequestInit }[] = []
  const redirectFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    seenCalls.push({ url, init })
    if (url === 'https://a.example/img') {
      return new Response(null, { status: 301, headers: { Location: 'https://b.example/step2' } })
    }
    if (url === 'https://b.example/step2') {
      return new Response(null, { status: 302, headers: { Location: '/final.avif' } })
    }
    return new Response('ok', { status: 200, headers: { 'Content-Type': 'image/avif' } })
  }
  const ok = await fetchWithSafeRedirects('https://a.example/img', {
    fetchImpl: redirectFetch,
    requestOrigin: async (origin) => {
      requestedOrigins.push(origin)
      return true
    },
  })
  assert.equal(ok.status, 200)
  assert.deepEqual(requestedOrigins, ['https://a.example/*', 'https://b.example/*'])
  assert.ok(seenCalls.every((c) => c.init?.credentials === 'omit' && c.init?.redirect === 'manual'))

  // Reject >3 redirect hops
  let hop = 0
  await assert.rejects(
    () =>
      fetchWithSafeRedirects('https://loop.example/0', {
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { Location: `https://loop.example/${++hop}` } }),
        requestOrigin: async () => true,
      }),
    /network/,
  )

  // Reject non-HTTPS downgrade and non-HTTP(S) schemes and embedded credentials
  for (const target of [
    'http://insecure.example/img.png',
    'file:///etc/passwd',
    'https://user:pass@b.example/img.png',
  ]) {
    await assert.rejects(
      () =>
        fetchWithSafeRedirects('https://a.example/start', {
          fetchImpl: async () => new Response(null, { status: 302, headers: { Location: target } }),
          requestOrigin: async () => true,
        }),
      /invalid/,
    )
  }

  // Reject when redirect host permission is denied
  await assert.rejects(
    () =>
      fetchWithSafeRedirects('https://a.example/start', {
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { Location: 'https://denied.example/img.png' } }),
        requestOrigin: async (origin) => origin === 'https://a.example/*',
      }),
    /permission/,
  )
})

test('PDF auto-OCR heuristic triggers on sparse text with large raster images but not on digital or illustrated prose pages', () => {
  const OPS = { save: 10, restore: 11, transform: 12, paintImageXObject: 85 }
  const ops = {
    fnArray: [OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore],
    argsArray: [[], [570, 0, 0, 150, 0, 0], ['img0'], []],
  }
  const coverage = pageImageCoverage(ops, 570 * 180, OPS)
  assert.ok(coverage > 0.8)
  assert.equal(shouldAutoOCR([{ source: 'Page 1', section: 1 }], coverage), true)
  assert.equal(shouldAutoOCR([], 0), true)
  assert.equal(shouldAutoOCR([{ source: 'First PDF page', section: 1 }], 0), false)
  assert.equal(
    shouldAutoOCR(
      [
        {
          source:
            'This is a full digital paragraph with plenty of real text content so an illustration does not trigger OCR.',
          section: 1,
        },
      ],
      coverage,
    ),
    false,
  )
})

test('replacePageRows replaces only the active page and preserves translations and errors on other pages', () => {
  const rows = [
    { source: 'P1 A', section: 1 },
    { source: 'P2 old', section: 2 },
    { source: 'P3 A', section: 3 },
  ]
  const values = ['译 P1 A', '译 P2 old', '译 P3 A']
  const errors = { 1: 'old error', 2: 'p3 error' }
  const next = replacePageRows(rows, values, errors, 2, [
    { source: 'P2 OCR 1', section: 2 },
    { source: 'P2 OCR 2', section: 2 },
  ])
  assert.deepEqual(
    next.rows.map((r) => r.source),
    ['P1 A', 'P2 OCR 1', 'P2 OCR 2', 'P3 A'],
  )
  assert.deepEqual(next.values, ['译 P1 A', '', '', '译 P3 A'])
  assert.deepEqual(next.errors, { 3: 'p3 error' })
})

test('drawLabels skips excluded boxes while still painting included boxes', () => {
  const fillTexts: string[] = []
  const fillRects: number[] = []
  const mockCtx = {
    getImageData: () => ({
      width: 100,
      height: 100,
      data: new Uint8ClampedArray(100 * 100 * 4).fill(255),
    }),
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillRect(x: number) {
      fillRects.push(x)
    },
    measureText: (s: string) => ({ width: s.length * 6 }),
    fillText(text: string) {
      fillTexts.push(text)
    },
    font: '',
    fillStyle: '',
    textBaseline: '',
    direction: '',
    textAlign: '',
  }
  const canvas = { width: 100, height: 100, getContext: () => mockCtx } as unknown as HTMLCanvasElement
  const rows = [
    { source: 'Keep me', box: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 } },
    { source: 'Skip me', box: { x: 0.1, y: 0.5, width: 0.8, height: 0.2 }, excluded: true },
  ]
  const search: { text: string; box: { x: number; y: number; width: number; height: number } }[] = []
  drawLabels(canvas, rows, ['保留', '排除'], false, search)
  assert.equal(fillRects.length, 1)
  assert.deepEqual(fillTexts, ['保留'])
  assert.ok(search.some((s) => s.text === 'Skip me'))
})

test('formatOCRError and explain surface specific actionable OCR worker and language causes', () => {
  const langErr = formatOCRError(new Error('Failed to load chi_tra.traineddata.gz (404)'), 'init')
  assert.equal(codeOf(langErr), 'ocrLang')
  assert.match(explain(langErr, 'en'), /language pack.*chi_tra\.traineddata\.gz/i)

  const workerErr = formatOCRError(new Error('WebAssembly.instantiate failed: out of memory'), 'init')
  assert.equal(codeOf(workerErr), 'ocrWorker')
  assert.match(explain(workerErr, 'en'), /engine failed to initialize.*WebAssembly/i)

  const generic = formatOCRError(new Error('Canvas buffer empty'), 'recognize')
  assert.equal(codeOf(generic), 'ocr')
  assert.match(explain(generic, 'zh'), /本地识别失败.*Canvas buffer empty/)
})
