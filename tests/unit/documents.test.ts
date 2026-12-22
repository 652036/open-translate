import test from 'node:test'
import assert from 'node:assert/strict'
import { decode, plainDocument } from '../../src/documents/plain'
import { markdownDocument } from '../../src/documents/markdown'
import {
  createRowLimiter,
  htmlExport,
  MAX_ROW_CHARS,
  MAX_ROWS,
  MAX_TOTAL_CHARS,
  toBlob,
} from '../../src/documents/model'
import { bookDocument } from '../../src/documents/books'
import { fileType, transferredFile } from '../../src/documents/index'
import { pdfParagraphs, pdfRows } from '../../src/documents/pdf'
import { addTextLayer } from '../../src/documents/pdf-layer'
import { PDFDocument } from 'pdf-lib'
import { labelPalette } from '../../src/documents/palette'
import { imageDocument, labelWords } from '../../src/documents/vision'
import { strToU8, zipSync } from 'fflate'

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
test('Markdown dual-mode ATX headings repeat hash prefixes for levels 1 through 6 without indented code blocks', () => {
  const source = [
    '# Heading one',
    '## Heading two',
    '### Heading three',
    '#### Heading four',
    '##### Heading five',
    '###### Heading six',
    '> ### Quoted heading',
    '## Closed heading ##',
    '',
  ].join('\n')
  const doc = markdownDocument(source, 'markdown')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'Heading one',
      'Heading two',
      'Heading three',
      'Heading four',
      'Heading five',
      'Heading six',
      'Quoted heading',
      'Closed heading',
    ],
  )
  const translations = [
    '标题一',
    '标题二',
    '标题三',
    '标题四',
    '标题五',
    '标题六',
    '引用标题',
    '闭合标题',
  ]
  const dual = doc.serialize(translations, 'dual', 'zh-CN')
  assert.equal(dual.mime, 'text/markdown;charset=utf-8')
  assert.equal(dual.extension, 'markdown')
  assert.equal(
    dual.content,
    [
      '# Heading one',
      '# 标题一',
      '## Heading two',
      '## 标题二',
      '### Heading three',
      '### 标题三',
      '#### Heading four',
      '#### 标题四',
      '##### Heading five',
      '##### 标题五',
      '###### Heading six',
      '###### 标题六',
      '> ### Quoted heading',
      '> ### 引用标题',
      '## Closed heading ##',
      '## 闭合标题 ##',
      '',
    ].join('\n'),
  )
  for (const line of (dual.content as string).split('\n')) {
    assert.ok(!/^ {4,}/.test(line), `unexpected 4-space indented line: ${JSON.stringify(line)}`)
  }
  const only = doc.serialize(translations, 'only', 'zh-CN')
  assert.equal(
    only.content,
    [
      '# 标题一',
      '## 标题二',
      '### 标题三',
      '#### 标题四',
      '##### 标题五',
      '###### 标题六',
      '> ### 引用标题',
      '## 闭合标题 ##',
      '',
    ].join('\n'),
  )
})
test('Markdown parses piped-table-only files and preserves escaped pipes and code spans in cells', () => {
  const source = [
    '| Feature | Details |',
    '| :--- | ---: |',
    '| Escaped pipe | Use a \\| b safely |',
    '| Code span | Call `a | b` or ``c | `d` `` now |',
    '| 123 | `only_code` |',
    '',
  ].join('\n')
  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    ['Feature', 'Details', 'Escaped pipe', 'Use a ⟦0⟧ b safely', 'Code span', 'Call ⟦0⟧ or ⟦1⟧ now'],
  )
  const translations = ['特性', '详情', '转义竖线', '安全使用 a ⟦0⟧ b', '代码段', '现在调用 ⟦0⟧ 或 ⟦1⟧']
  const only = doc.serialize(translations, 'only', 'zh-CN')
  assert.equal(
    only.content,
    [
      '| 特性 | 详情 |',
      '| :--- | ---: |',
      '| 转义竖线 | 安全使用 a \\| b |',
      '| 代码段 | 现在调用 `a | b` 或 ``c | `d` `` |',
      '| 123 | `only_code` |',
      '',
    ].join('\n'),
  )
  const dual = doc.serialize(translations, 'dual', 'zh-CN')
  assert.equal(
    dual.content,
    [
      '| Feature<br>特性 | Details<br>详情 |',
      '| :--- | ---: |',
      '| Escaped pipe<br>转义竖线 | Use a \\| b safely<br>安全使用 a \\| b |',
      '| Code span<br>代码段 | Call `a | b` or ``c | `d` `` now<br>现在调用 `a | b` 或 ``c | `d` `` |',
      '| 123 | `only_code` |',
      '',
    ].join('\n'),
  )
})
test('Markdown keeps pipeless GFM table delimiters immediately after the header row in dual mode', () => {
  const source = [
    'Term | Meaning',
    '--- | ---',
    'Alpha | First letter',
    'Beta | Second letter',
    '',
  ].join('\n')
  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    ['Term', 'Meaning', 'Alpha', 'First letter', 'Beta', 'Second letter'],
  )
  const translations = ['术语', '含义', '阿尔法', '第一个字母', '贝塔', '第二个字母']
  const dual = doc.serialize(translations, 'dual', 'zh-CN')
  assert.equal(
    dual.content,
    [
      'Term<br>术语 | Meaning<br>含义',
      '--- | ---',
      'Alpha<br>阿尔法 | First letter<br>第一个字母',
      'Beta<br>贝塔 | Second letter<br>第二个字母',
      '',
    ].join('\n'),
  )
  const only = doc.serialize(translations, 'only', 'zh-CN')
  assert.equal(
    only.content,
    ['术语 | 含义', '--- | ---', '阿尔法 | 第一个字母', '贝塔 | 第二个字母', ''].join('\n'),
  )
})
test('Markdown inline scanner protects reference links, balanced parenthesized URLs, multi-backtick code, HTML tags and markers', () => {
  const source = [
    'Read [the guide][arch-doc] and ![diagram][arch-img].',
    'See [Wiki](https://example.org/Foo_(bar)) and [Nested](https://example.org/a_(b_(c)) "Title (1)").',
    'Run ``outer `inner` code`` and ```triple ``double`` end``` here.',
    'Keep <span title="a > b">HTML</span>, <!-- note -->, <https://example.org>, and ⟦0⟧ intact.',
    '',
    '[arch-doc]: https://example.org/arch',
    '[arch-img]: https://example.org/arch.png',
    '',
  ].join('\n')
  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'Read [the guide⟦0⟧ and ![diagram⟦1⟧.',
      'See [Wiki⟦0⟧ and [Nested⟦1⟧.',
      'Run ⟦0⟧ and ⟦1⟧ here.',
      'Keep ⟦0⟧HTML⟦1⟧, ⟦2⟧, ⟦3⟧, and ⟦4⟧ intact.',
    ],
  )
  const out = doc.serialize(
    [
      '阅读[指南⟦0⟧和![图表⟦1⟧。',
      '参见[维基⟦0⟧和[嵌套⟦1⟧。',
      '在这里运行 ⟦0⟧ 和 ⟦1⟧。',
      '保持 ⟦0⟧HTML⟦1⟧、⟦2⟧、⟦3⟧ 和 ⟦4⟧ 完整。',
    ],
    'only',
    'zh-CN',
  )
  assert.equal(
    out.content,
    [
      '阅读[指南][arch-doc]和![图表][arch-img]。',
      '参见[维基](https://example.org/Foo_(bar))和[嵌套](https://example.org/a_(b_(c)) "Title (1)")。',
      '在这里运行 ``outer `inner` code`` 和 ```triple ``double`` end```。',
      '保持 <span title="a > b">HTML</span>、<!-- note -->、<https://example.org> 和 ⟦0⟧ 完整。',
      '',
      '[arch-doc]: https://example.org/arch',
      '[arch-img]: https://example.org/arch.png',
      '',
    ].join('\n'),
  )
})
test('Markdown preserves front matter, fenced/indented code, multi-line HTML comments, link defs, and CRLF verbatim', () => {
  const source = [
    '---',
    'title: Docs',
    '---',
    '<!--',
    'Multi-line HTML comment',
    '-->',
    '    indentedCode()',
    '````md',
    '```',
    'still inside four-backtick fence',
    '````',
    'Visible paragraph.',
    '[ref]: https://example.org/ref',
    '',
  ].join('\r\n')
  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    ['Visible paragraph.'],
  )
  const dual = doc.serialize(['可见段落。'], 'dual', 'zh-CN')
  assert.equal(dual.content, source.replace('Visible paragraph.', 'Visible paragraph.  \r\n可见段落。'))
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

test('createRowLimiter enforces row count, per-row length, total length, and non-empty constraints', () => {
  assert.throws(() => createRowLimiter().finish(), /noText/)
  const single = createRowLimiter()
  assert.throws(() => single.add('a'.repeat(MAX_ROW_CHARS + 1)), /large/)
  const total = createRowLimiter()
  const chunk = 'a'.repeat(20000)
  for (let i = 0; i < 100; i++) total.add(chunk)
  assert.throws(() => total.add('x'), /large/)
  const count = createRowLimiter()
  for (let i = 0; i < MAX_ROWS; i++) count.add('a')
  assert.throws(() => count.add('a'), /large/)
})

test('plainDocument rejects 500k-line input, oversized single rows, and total char caps early', () => {
  const huge = 'Hello world from a very large document line.\n'.repeat(500_000)
  const startHeap = process.memoryUsage().heapUsed
  const started = performance.now()
  assert.throws(() => plainDocument(huge, 'txt'), /large/)
  const elapsedMs = performance.now() - started
  const heapDeltaMb = (process.memoryUsage().heapUsed - startHeap) / (1024 * 1024)
  assert.ok(elapsedMs < 1000, `expected early rejection, took ${elapsedMs.toFixed(1)}ms`)
  assert.ok(heapDeltaMb < 100, `expected bounded heap delta, grew by ${heapDeltaMb.toFixed(1)}MB`)

  assert.throws(() => plainDocument('a'.repeat(MAX_ROW_CHARS + 1), 'txt'), /large/)
  assert.throws(() => plainDocument('# ' + 'a'.repeat(MAX_ROW_CHARS + 1), 'md'), /large/)
  const longLine = 'word '.repeat(5000).trim() // 25,000 chars
  assert.throws(
    () =>
      plainDocument((longLine + '\n').repeat(Math.ceil(MAX_TOTAL_CHARS / longLine.length) + 1), 'txt'),
    /large/,
  )
  assert.throws(
    () =>
      plainDocument((longLine + '\n').repeat(Math.ceil(MAX_TOTAL_CHARS / longLine.length) + 1), 'md'),
    /large/,
  )

  const hugeMd = 'Hello world from a very large Markdown document line.\n'.repeat(500_000)
  const mdStartHeap = process.memoryUsage().heapUsed
  const mdStarted = performance.now()
  assert.throws(() => markdownDocument(hugeMd, 'md'), /large/)
  const mdElapsedMs = performance.now() - mdStarted
  const mdHeapDeltaMb = (process.memoryUsage().heapUsed - mdStartHeap) / (1024 * 1024)
  assert.ok(mdElapsedMs < 1000, `expected early Markdown rejection, took ${mdElapsedMs.toFixed(1)}ms`)
  assert.ok(
    mdHeapDeltaMb < 100,
    `expected bounded Markdown heap delta, grew by ${mdHeapDeltaMb.toFixed(1)}MB`,
  )

  const hugeTable = '| Col A | Col B |\n| --- | --- |\n' + '| Hello | World |\n'.repeat(10_000)
  assert.throws(() => markdownDocument(hugeTable, 'md'), /large/)
})

function withFakeXmlGlobals<T>(fn: (parsedCount: () => number) => Promise<T>): Promise<T> {
  const prevParser = globalThis.DOMParser
  const prevSerializer = globalThis.XMLSerializer
  let parsed = 0
  class FakeNode {
    ownerDocument: FakeDoc
    namespaceURI = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    prefix = 'w'
    textContent: string
    children: FakeNode[] = []
    constructor(
      public tag: string,
      doc: FakeDoc,
      text = '',
    ) {
      this.ownerDocument = doc
      this.textContent = text
    }
    getElementsByTagNameNS(_ns: string, name: string): FakeNode[] {
      const out: FakeNode[] = []
      for (const child of this.children) {
        if (child.tag === name) out.push(child)
        out.push(...child.getElementsByTagNameNS(_ns, name))
      }
      return out
    }
    append(...nodes: FakeNode[]) {
      this.children.push(...nodes)
    }
  }
  class FakeDoc {
    paragraphs: FakeNode[] = []
    constructor(raw: string) {
      parsed++
      for (const match of raw.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)) {
        const p = new FakeNode('p', this)
        for (const t of match[1].matchAll(/<w:t>([\s\S]*?)<\/w:t>/g)) {
          p.children.push(new FakeNode('t', this, t[1]))
        }
        this.paragraphs.push(p)
      }
    }
    getElementsByTagName(name: string) {
      return name === 'parsererror' ? [] : []
    }
    getElementsByTagNameNS(_ns: string, name: string) {
      if (name === 'p') return this.paragraphs
      if (name === 't') return this.paragraphs.flatMap((p) => p.children)
      return []
    }
    createElementNS(_ns: string, qualified: string) {
      const tag = qualified.includes(':') ? qualified.split(':')[1] : qualified
      return new FakeNode(tag, this)
    }
    serialize() {
      const render = (node: FakeNode): string => {
        if (node.tag === 'br') return '<w:br/>'
        if (node.tag === 't') return `<w:t>${node.textContent}</w:t>`
        return `<w:${node.tag}>${node.children.map(render).join('')}</w:${node.tag}>`
      }
      return `<w:document>${this.paragraphs.map(render).join('')}</w:document>`
    }
  }
  ;(globalThis as Record<string, unknown>).DOMParser = class {
    parseFromString(raw: string) {
      return new FakeDoc(raw)
    }
  }
  ;(globalThis as Record<string, unknown>).XMLSerializer = class {
    serializeToString(doc: FakeDoc) {
      return doc.serialize()
    }
  }
  return fn(() => parsed).finally(() => {
    globalThis.DOMParser = prevParser
    globalThis.XMLSerializer = prevSerializer
  })
}

test('bookDocument streams ZIP unpack/pack, yields to event loop, enforces incremental caps, and honors AbortSignal', async () => {
  await withFakeXmlGlobals(async (parsedCount) => {
    const padding = new Uint8Array(600 * 1024)
    for (let i = 0; i < padding.length; i++) padding[i] = (i * 31) & 0xff
    const archive = zipSync({
      'word/document.xml': strToU8('<w:document><w:p><w:t>Hello book</w:t></w:p></w:document>'),
      'word/media/pad.bin': [padding, { level: 0 }],
    })

    let timerFired = false
    const timer = setTimeout(() => {
      timerFired = true
    }, 0)
    const model = await bookDocument(archive, 'docx')
    clearTimeout(timer)
    assert.equal(timerFired, true, 'expected chunked unzip to yield to the event loop')
    assert.deepEqual(
      model.rows.map((r) => r.source),
      ['Hello book'],
    )

    let exportTimerFired = false
    const exportTimer = setTimeout(() => {
      exportTimerFired = true
    }, 0)
    const exported = await model.serialize(['你好书本'], 'only', 'zh-CN')
    clearTimeout(exportTimer)
    assert.equal(exportTimerFired, true, 'expected chunked zip to yield to the event loop')
    assert.ok(exported.content instanceof Uint8Array)

    const reopened = await bookDocument(exported.content, 'docx')
    assert.deepEqual(
      reopened.rows.map((r) => r.source),
      ['你好书本'],
    )

    // Local headers alone do not prove the current document includes a part.
    const partial = archive.slice(0, -22)
    await assert.rejects(() => bookDocument(partial, 'docx'), /invalid/)
    const stale = archive.slice()
    const nameOffset = Buffer.from(stale).lastIndexOf('word/media/pad.bin')
    assert.ok(nameOffset > 0)
    stale.set(strToU8('word/media/old.bin'), nameOffset)
    await assert.rejects(() => bookDocument(stale, 'docx'), /invalid/)

    const abortUnpack = new AbortController()
    abortUnpack.abort()
    await assert.rejects(() => bookDocument(archive, 'docx', abortUnpack.signal), /cancelled/)

    const abortPack = new AbortController()
    abortPack.abort()
    await assert.rejects(
      async () => model.serialize(['你好书本'], 'only', 'zh-CN', abortPack.signal),
      /cancelled/,
    )

    const beforeOversized = parsedCount()
    const oversizedRowArchive = zipSync({
      'word/document.xml': strToU8(
        `<w:document><w:p><w:t>${'a'.repeat(MAX_ROW_CHARS + 1)}</w:t></w:p></w:document>`,
      ),
      'word/footnotes.xml': strToU8('<w:document><w:p><w:t>Never reached</w:t></w:p></w:document>'),
    })
    await assert.rejects(() => bookDocument(oversizedRowArchive, 'docx'), /large/)
    assert.equal(
      parsedCount() - beforeOversized,
      1,
      'expected chapter loop to abort before parsing subsequent XML parts',
    )

    const beforeTotalCap = parsedCount()
    const bigPara = `<w:p><w:t>${'w'.repeat(25000)}</w:t></w:p>`.repeat(81) // 2,025,000 chars
    const totalCapArchive = zipSync({
      'word/document.xml': strToU8(`<w:document>${bigPara}</w:document>`),
      'word/endnotes.xml': strToU8('<w:document><w:p><w:t>Never reached</w:t></w:p></w:document>'),
    })
    await assert.rejects(() => bookDocument(totalCapArchive, 'docx'), /large/)
    assert.equal(
      parsedCount() - beforeTotalCap,
      1,
      'expected total character cap to reject before parsing subsequent XML parts',
    )

    const badPath = zipSync({ '../evil.xml': strToU8('<a/>') })
    await assert.rejects(() => bookDocument(badPath, 'docx'), /invalid/)
    const macroArchive = zipSync({
      'word/document.xml': strToU8('<w:document><w:p><w:t>Hi</w:t></w:p></w:document>'),
      'word/vbaProject.bin': strToU8('macro'),
    })
    await assert.rejects(() => bookDocument(macroArchive, 'docx'), /invalid/)
    await assert.rejects(() => bookDocument(strToU8('not a zip'), 'docx'), /invalid/)
  })
})

test('toBlob constructs binary Blob without copying via Uint8Array.from', async () => {
  const originalFrom = Uint8Array.from
  let fromCalls = 0
  Uint8Array.from = ((...args: Parameters<typeof Uint8Array.from>) => {
    fromCalls++
    return originalFrom.apply(Uint8Array, args)
  }) as typeof Uint8Array.from
  try {
    const raw = new Uint8Array([10, 20, 30, 40, 50])
    const view = raw.subarray(1, 4)
    const blob = toBlob({ content: view, extension: 'pdf', mime: 'application/pdf' })
    assert.equal(fromCalls, 0)
    assert.equal(blob.type, 'application/pdf')
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array([20, 30, 40]))
  } finally {
    Uint8Array.from = originalFrom
  }
})

test('imageDocument clamps extreme aspect ratio canvas dimensions to at least 1 pixel', async () => {
  const prevBitmap = globalThis.createImageBitmap
  const prevDocument = globalThis.document
  const assigned = { width: 0, height: 0, closed: false }
  ;(globalThis as Record<string, unknown>).createImageBitmap = async () => ({
    width: 1,
    height: 40000,
    close() {
      assigned.closed = true
    },
  })
  ;(globalThis as Record<string, unknown>).document = {
    createElement(tag: string) {
      assert.equal(tag, 'canvas')
      let w = 0
      let h = 0
      return {
        get width() {
          return w
        },
        set width(v: number) {
          w = v
          if (v > 0) assigned.width = v
        },
        get height() {
          return h
        },
        set height(v: number) {
          h = v
          if (v > 0) assigned.height = v
        },
        getContext() {
          return {
            fillStyle: '',
            fillRect() {},
            drawImage() {},
          }
        },
      }
    },
  }
  const controller = new AbortController()
  controller.abort()
  try {
    await assert.rejects(
      () => imageDocument(new Blob([new Uint8Array([1])]), 'eng', () => {}, controller.signal),
      /cancelled/,
    )
    assert.ok(assigned.width >= 1, `expected canvas.width >= 1, got ${assigned.width}`)
    assert.ok(assigned.height >= 1, `expected canvas.height >= 1, got ${assigned.height}`)
    assert.equal(assigned.closed, true)
  } finally {
    globalThis.createImageBitmap = prevBitmap
    globalThis.document = prevDocument
  }
})

test('fileType handles dotless names and transferredFile enforces MIME types and AbortSignal cancellation', async () => {
  assert.equal(fileType('txt'), '')
  assert.equal(fileType('README'), '')
  assert.equal(fileType('notes.MD'), 'md')
  assert.equal(fileType('archive.tar.docx'), 'docx')

  const prevChrome = globalThis.chrome
  const prevFetch = globalThis.fetch
  ;(globalThis as Record<string, unknown>).chrome = {
    permissions: { request: async () => true },
  }
  try {
    for (const mime of ['image/gif', 'image/avif']) {
      let bodyCancelled = false
      globalThis.fetch = (async () =>
        new Response(
          new ReadableStream({
            cancel() {
              bodyCancelled = true
            },
          }),
          { status: 200, headers: { 'Content-Type': mime } },
        )) as typeof fetch
      await assert.rejects(
        () =>
          transferredFile({
            url: 'https://example.com/pic.gif',
            name: 'pic.gif',
            kind: 'image',
          }),
        /invalid/,
      )
      assert.equal(bodyCancelled, true)
    }

    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'Content-Type': 'image/webp; charset=binary' },
      })) as typeof fetch
    const okFile = await transferredFile({
      url: 'https://example.com/pic.webp',
      name: 'pic.webp',
      kind: 'image',
    })
    assert.equal(okFile.type, 'image/webp')
    assert.equal(okFile.size, 3)

    let fetchSignalAborted = false
    globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          fetchSignalAborted = true
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })) as typeof fetch
    const fetchAbort = new AbortController()
    const fetchPromise = transferredFile(
      { url: 'https://example.com/slow.pdf', name: 'slow.pdf', kind: 'pdf' },
      fetchAbort.signal,
    )
    setTimeout(() => fetchAbort.abort(), 5)
    await assert.rejects(() => fetchPromise, /cancelled/)
    assert.equal(fetchSignalAborted, true)

    let readerCancelled = false
    const streamAbort = new AbortController()
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]))
          },
          pull() {
            return new Promise(() => {})
          },
          cancel() {
            readerCancelled = true
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/plain' } },
      )) as typeof fetch
    const streamPromise = transferredFile(
      { url: 'https://example.com/stream.pdf', name: 'stream.pdf', kind: 'pdf' },
      streamAbort.signal,
    )
    setTimeout(() => streamAbort.abort(), 10)
    await assert.rejects(() => streamPromise, /cancelled/)
    assert.equal(readerCancelled, true)
  } finally {
    globalThis.chrome = prevChrome
    globalThis.fetch = prevFetch
  }
})
