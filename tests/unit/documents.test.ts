import test from 'node:test'
import assert from 'node:assert/strict'
import { assDocument } from '../../src/documents/ass'
import { decode, plainDocument, plainDocumentAsync } from '../../src/documents/plain'
import { markdownDocument, markdownDocumentAsync, protectMarkdown } from '../../src/documents/markdown'
import {
  asText,
  createRowLimiter,
  htmlExport,
  MAX_ROW_CHARS,
  MAX_ROWS,
  MAX_TOTAL_CHARS,
  toBlob,
} from '../../src/documents/model'
import { bookDocument } from '../../src/documents/books'
import { fileType, parseFile, transferredFile } from '../../src/documents/index'
import { pdfParagraphs, pdfRows } from '../../src/documents/pdf'
import { addTextLayer } from '../../src/documents/pdf-layer'
import { PDFDocument } from 'pdf-lib'
import { labelPalette } from '../../src/documents/palette'
import { imageDocument, labelWords, Recognizer, type OCRLanguage } from '../../src/documents/vision'
import type { Worker } from 'tesseract.js'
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
    backgroundRgb: [17, 49, 55],
    foregroundRgb: [255, 249, 239],
  })
  data.set(Array.from({ length: 160 }, () => [235, 235, 235, 255]).flat())
  const lightFallback = labelPalette({ width: 16, height: 10, data }, 1, 1, 11, 8)
  assert.equal(lightFallback.foreground, '#000')
  assert.deepEqual(lightFallback.foregroundRgb, [0, 0, 0])
  assert.deepEqual(lightFallback.backgroundRgb, [235, 235, 235])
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
    '',
    'See [Wiki](https://example.org/Foo_(bar)) and [Nested](https://example.org/a_(b_(c)) "Title (1)").',
    '',
    'Run ``outer `inner` code`` and ```triple ``double`` end``` here.',
    '',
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
      '',
      '参见[维基](https://example.org/Foo_(bar))和[嵌套](https://example.org/a_(b_(c)) "Title (1)")。',
      '',
      '在这里运行 ``outer `inner` code`` 和 ```triple ``double`` end```。',
      '',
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

test('PDF extraction tracks directional paragraph margins for 1.5em and 2.5em indents and pdfRows bounds', () => {
  const line = (str: string, x: number, y: number, width = 260, height = 12) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    hasEOL: true,
  })
  const viewport = {
    width: 600,
    height: 800,
    convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
  }

  // Two consecutive paragraphs with 1.5em (18pt at 12pt height) first-line indents.
  const indent15 = [
    line('First paragraph starts here', 90, 700, 242),
    line('and wraps back to the body margin.', 72, 685, 260),
    line('Second paragraph also indented', 90, 670, 242),
    line('continues on the body margin.', 72, 655, 260),
  ]
  assert.deepEqual(pdfParagraphs(indent15), [
    'First paragraph starts here and wraps back to the body margin.',
    'Second paragraph also indented continues on the body margin.',
  ])
  const rows15 = pdfRows(indent15, viewport, 1)
  assert.equal(rows15.length, 2)
  assert.ok(rows15[0].box && rows15[1].box)
  assert.ok(
    rows15[0].box.y + rows15[0].box.height < rows15[1].box.y,
    'expected non-overlapping bounding boxes for consecutive 1.5em paragraphs',
  )
  assert.ok(Math.abs(rows15[0].box.x - 72 / 600) < 1e-6)
  assert.ok(Math.abs(rows15[1].box.x - 72 / 600) < 1e-6)

  // Paragraphs with 2.5em (30pt at 12pt height) first-line indents must not orphan line 1.
  const indent25 = [
    line('Deeply indented opening line', 102, 700, 230),
    line('returns to the body margin cleanly', 72, 685, 260),
    line('and keeps a third body line.', 72, 670, 220),
    line('Next deeply indented paragraph', 102, 655, 230),
    line('also stays intact.', 72, 640, 180),
  ]
  assert.deepEqual(pdfParagraphs(indent25), [
    'Deeply indented opening line returns to the body margin cleanly and keeps a third body line.',
    'Next deeply indented paragraph also stays intact.',
  ])
  const rows25 = pdfRows(indent25, viewport, 1)
  assert.equal(rows25.length, 2)
  assert.equal(rows25[0].lines?.length, 3)
  assert.ok(rows25[0].box && rows25[1].box)
  assert.ok(Math.abs(rows25[0].box.x - 72 / 600) < 1e-6)
  assert.ok(Math.abs(rows25[0].box.x + rows25[0].box.width - 332 / 600) < 1e-6)
  assert.ok(rows25[0].box.y + rows25[0].box.height < rows25[1].box.y)

  // Abrupt leftward shifts exceeding 3.5x height still start a new paragraph.
  const abrupt = [
    line('Centered caption', 220, 700, 120),
    line('Body text at the left margin.', 72, 685, 260),
  ]
  assert.deepEqual(pdfParagraphs(abrupt), ['Centered caption', 'Body text at the left margin.'])
})

test('PDF extraction rejoins Unicode hyphens across scripts while preserving hard compound hyphens', () => {
  const line = (str: string, y: number, x = 72, height = 12) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    width: 240,
    height,
    hasEOL: true,
  })
  const items = [
    // English ASCII hyphen (U+002D) + German ASCII hyphen
    line('An inter-', 700),
    line('national Über-', 685),
    line('setzung in practice.', 670),
    // Spanish Unicode hyphen (U+2010) and accented continuation
    line('La comunica\u2010', 620),
    line('ción en espa\u2010', 605),
    line('ñol funciona.', 590),
    // German non-breaking hyphen (U+2011)
    line('Die Grö\u2011', 540),
    line('ße stimmt.', 525),
    // Cyrillic soft hyphen (U+00AD)
    line('Точный пере\u00ad', 475),
    line('вод текста.', 460),
    // Hard hyphens preserved before uppercase letters or digits
    line('Supports non-', 410),
    line('ASCII and UTF-', 395),
    line('8 text.', 380),
  ]
  assert.deepEqual(pdfParagraphs(items), [
    'An international Übersetzung in practice.',
    'La comunicación en español funciona.',
    'Die Größe stimmt.',
    'Точный перевод текста.',
    'Supports non-ASCII and UTF-8 text.',
  ])
})

test('PDF extraction joins wrapped CJK lines without extra spaces around CJK and full-width punctuation', () => {
  const line = (str: string, y: number, x = 72, height = 12) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    width: 240,
    height,
    hasEOL: true,
  })
  const items = [
    // Chinese full-width comma, closing book mark, period, and opening bracket on next line
    line('今天天气很好，', 700),
    line('我们阅读《自然笔记》', 685),
    line('（修订版）。', 670),
    line('确实很有收获。', 655),
    // Japanese ideographic comma and closing corner bracket
    line('「こんにちは」、', 605),
    line('世界と挨拶する。', 590),
    // English curly quotes keep normal inter-line spacing
    line('He said “hello”', 540),
    line('and waved.', 525),
  ]
  assert.deepEqual(pdfParagraphs(items), [
    '今天天气很好，我们阅读《自然笔记》（修订版）。确实很有收获。',
    '「こんにちは」、世界と挨拶する。',
    'He said “hello” and waved.',
  ])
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

test('PDF extraction keeps source order on dense rows of disjoint cells', () => {
  const items = Array.from({ length: 6000 }, (_, i) => ({
    str: 'Cell' + i,
    transform: [1, 0, 0, 1, i * 40, 100],
    width: 10,
    height: 10,
    hasEOL: true,
  }))
  assert.deepEqual(
    pdfParagraphs(items),
    items.map((item) => item.str),
  )
})

test('PDF extraction keeps inline superscripts and subscripts inside host paragraphs and preserves body lineHeight', () => {
  const item = (str: string, x: number, y: number, width: number, height = 12, hasEOL = false) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    hasEOL,
  })
  const viewport = {
    width: 612,
    height: 792,
    convertToViewportPoint: (x: number, y: number) => [x, 792 - y],
  }

  // Two-line 12pt paragraph with a 6pt inline superscript (even when hasEOL is set around it).
  const superscriptItems = [
    item('Recent climate models show rapid warming', 72, 700, 210, 12, true),
    item('1', 282, 705, 4, 6, true),
    item('across polar regions', 289, 700, 105, 12, true),
    item('over the past three decades of observation.', 72, 685, 220, 12, true),
  ]
  assert.deepEqual(pdfParagraphs(superscriptItems), [
    'Recent climate models show rapid warming1 across polar regions over the past three decades of observation.',
  ])
  const supRows = pdfRows(superscriptItems, viewport, 1)
  assert.equal(supRows.length, 1)
  assert.ok(supRows[0].box?.lineHeight)
  assert.ok(
    Math.abs(supRows[0].box.lineHeight - 12 / 792) < 1e-4,
    `expected ~${(12 / 792).toFixed(4)} body lineHeight, got ${supRows[0].box.lineHeight}`,
  )

  // Inline chemical subscript stays attached to its host sentence and keeps 12pt body lineHeight.
  const subscriptItems = [
    item('Liquid H', 72, 620, 46, 12, false),
    item('2', 118, 617, 5, 7, false),
    item('O absorbs infrared radiation', 123, 620, 145, 12, true),
    item('throughout the lower atmosphere.', 72, 605, 170, 12, true),
  ]
  assert.deepEqual(pdfParagraphs(subscriptItems), [
    'Liquid H2O absorbs infrared radiation throughout the lower atmosphere.',
  ])
  const subRows = pdfRows(subscriptItems, viewport, 1)
  assert.equal(subRows.length, 1)
  assert.ok(subRows[0].box?.lineHeight)
  assert.ok(Math.abs(subRows[0].box.lineHeight - 12 / 792) < 1e-4)

  // Leading footnote superscript before body text adopts the body baseline and font height.
  const leadingSup = [
    item('2', 72, 545, 4, 6, false),
    item('Footnote explanation continues on the body baseline.', 79, 540, 260, 12, true),
  ]
  assert.deepEqual(pdfParagraphs(leadingSup), ['2 Footnote explanation continues on the body baseline.'])
  const leadRows = pdfRows(leadingSup, viewport, 1)
  assert.equal(leadRows.length, 1)
  assert.ok(Math.abs(leadRows[0].box!.lineHeight! - 12 / 792) < 1e-4)
})

test('PDF extraction assembles logical and visual RTL lines and tracks right margins symmetrically', () => {
  const item = (
    str: string,
    x: number,
    y: number,
    width: number,
    height = 12,
    hasEOL = false,
    dir?: string,
  ) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    hasEOL,
    ...(dir ? { dir } : {}),
  })

  // Four-word Arabic line emitted in logical RTL order (decreasing x) without explicit dir.
  const logicalRtl = [
    item('الذكاء', 450, 700, 48),
    item('الاصطناعي', 376, 700, 68),
    item('يغير', 340, 700, 30),
    item('العالم.', 290, 700, 44, 12, true),
  ]
  assert.deepEqual(pdfParagraphs(logicalRtl), ['الذكاء الاصطناعي يغير العالم.'])

  // Same Arabic line emitted with explicit dir: 'rtl'.
  const explicitRtl = logicalRtl.map((w) => ({ ...w, dir: 'rtl' }))
  assert.deepEqual(pdfParagraphs(explicitRtl), ['الذكاء الاصطناعي يغير العالم.'])

  // Same Arabic line emitted in visual order (increasing x).
  const visualRtl = [...logicalRtl].reverse().map((w, i, arr) => ({
    ...w,
    hasEOL: i === arr.length - 1,
  }))
  assert.deepEqual(pdfParagraphs(visualRtl), ['الذكاء الاصطناعي يغير العالم.'])

  // RTL paragraphs with 1.5em right-edge first-line indents and short last lines.
  const rtlParagraphs = [
    // Paragraph 1: line 1 indented 18pt inward from right margin 520 (right = 502)
    item('تبدأ الفقرة الأولى هنا مع مسافة بادئة', 260, 700, 242, 12, true, 'rtl'),
    // Line 2 returns to right margin 520 (left = 260, right = 520)
    item('وتعود السطور التالية إلى الهامش الأيمن', 260, 685, 260, 12, true, 'rtl'),
    // Short final line aligned to right margin 520 (left = 410, right = 520)
    item('بشكل طبيعي.', 410, 670, 110, 12, true, 'rtl'),
    // Paragraph 2: line 1 indented 18pt inward from right margin 520 (right = 502)
    item('الفقرة الثانية تبدأ أيضا بمسافة بادئة', 260, 655, 242, 12, true, 'rtl'),
    // Line 2 returns to right margin 520
    item('وتستمر على الهامش الأيمن الكامل.', 280, 640, 240, 12, true, 'rtl'),
  ]
  assert.deepEqual(pdfParagraphs(rtlParagraphs), [
    'تبدأ الفقرة الأولى هنا مع مسافة بادئة وتعود السطور التالية إلى الهامش الأيمن بشكل طبيعي.',
    'الفقرة الثانية تبدأ أيضا بمسافة بادئة وتستمر على الهامش الأيمن الكامل.',
  ])
})

test('PDF extraction reads three-column, asymmetric 30/70, and RTL multi-column pages cleanly', () => {
  const line = (str: string, x: number, y: number, width: number, height = 11, dir?: string) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    hasEOL: true,
    ...(dir ? { dir } : {}),
  })

  // Three-column page with 9 interleaved lines and a full-width section heading.
  const threeCol = [
    line('Quarterly Research Digest', 30, 720, 540, 20),
    line('First column opens with', 30, 680, 160),
    line('Second column explains the', 220, 680, 160),
    line('Third column summarizes key', 410, 680, 160),
    line('background context about', 30, 665, 155),
    line('experimental design and', 220, 665, 155),
    line('findings for practitioners', 410, 665, 155),
    line('the regional survey.', 30, 650, 120),
    line('sampling protocol.', 220, 650, 115),
    line('in the field.', 410, 650, 95),
    line('Conclusion and outlook', 30, 610, 540, 18),
  ]
  assert.deepEqual(pdfParagraphs(threeCol), [
    'Quarterly Research Digest',
    'First column opens with background context about the regional survey.',
    'Second column explains the experimental design and sampling protocol.',
    'Third column summarizes key findings for practitioners in the field.',
    'Conclusion and outlook',
  ])

  // Asymmetric 30/70 two-column page (narrow left sidebar + wide right prose).
  const asymmetric = [
    line('Sidebar highlights', 30, 680, 148),
    line('Main article prose occupies seventy percent of the page', 210, 680, 355),
    line('summarize key facts', 30, 665, 145),
    line('width and continues across the midpoint without ever', 210, 665, 350),
    line('for quick review.', 30, 650, 110),
    line('colliding with the narrow sidebar on the left.', 210, 650, 290),
  ]
  assert.deepEqual(pdfParagraphs(asymmetric), [
    'Sidebar highlights summarize key facts for quick review.',
    'Main article prose occupies seventy percent of the page width and continues across the midpoint without ever colliding with the narrow sidebar on the left.',
  ])

  // RTL two-column page reads right column before left column.
  const rtlTwoCol = [
    line('العمود الأيسر يكمل النقاش', 40, 680, 200, 11, 'rtl'),
    line('العمود الأيمن يبدأ المقال', 320, 680, 200, 11, 'rtl'),
    line('بتفاصيل إضافية مهمة حول', 40, 665, 200, 11, 'rtl'),
    line('بمقدمة واضحة تشرح أهداف', 320, 665, 200, 11, 'rtl'),
    line('النتائج النهائية.', 120, 650, 120, 11, 'rtl'),
    line('الدراسة الحالية.', 400, 650, 120, 11, 'rtl'),
  ]
  assert.deepEqual(pdfParagraphs(rtlTwoCol), [
    'العمود الأيمن يبدأ المقال بمقدمة واضحة تشرح أهداف الدراسة الحالية.',
    'العمود الأيسر يكمل النقاش بتفاصيل إضافية مهمة حول النتائج النهائية.',
  ])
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

test('plainDocument bounds heap on non-translatable Markdown and blank-line floods', () => {
  const fencedMd = 'Intro paragraph\n```\n' + 'x\n'.repeat(1_000_000) + '```\nOutro paragraph\n'
  const mdStartHeap = process.memoryUsage().heapUsed
  const mdDoc = plainDocument(fencedMd, 'md')
  const mdHeapDeltaMb = (process.memoryUsage().heapUsed - mdStartHeap) / (1024 * 1024)
  assert.deepEqual(
    mdDoc.rows.map((r) => r.source),
    ['Intro paragraph', 'Outro paragraph'],
  )
  assert.ok(
    mdHeapDeltaMb < 40,
    `expected bounded heap for fenced Markdown flood, grew by ${mdHeapDeltaMb.toFixed(1)}MB`,
  )
  const mdOnly = mdDoc.serialize(['引言段落', '结语段落'], 'only', 'zh-CN')
  assert.equal(
    mdOnly.content,
    fencedMd.replace('Intro paragraph', '引言段落').replace('Outro paragraph', '结语段落'),
  )
  const mdDual = mdDoc.serialize(['引言段落', ''], 'dual', 'zh-CN')
  assert.equal(mdDual.content, fencedMd.replace('Intro paragraph', 'Intro paragraph  \n引言段落'))

  const blankTxt = '  First line\n' + '\n'.repeat(1_000_000) + '  Last line\n'
  const txtStartHeap = process.memoryUsage().heapUsed
  const txtDoc = plainDocument(blankTxt, 'txt')
  const txtHeapDeltaMb = (process.memoryUsage().heapUsed - txtStartHeap) / (1024 * 1024)
  assert.deepEqual(
    txtDoc.rows.map((r) => r.source),
    ['First line', 'Last line'],
  )
  assert.ok(
    txtHeapDeltaMb < 40,
    `expected bounded heap for blank-line text flood, grew by ${txtHeapDeltaMb.toFixed(1)}MB`,
  )
  const txtDual = txtDoc.serialize(['第一行', '最后一行'], 'dual', 'zh-CN')
  assert.equal(
    txtDual.content,
    blankTxt
      .replace('  First line', '  First line\n  第一行')
      .replace('  Last line', '  Last line\n  最后一行'),
  )
})

test('plainDocument rejects oversized SRT and VTT files early via streaming scanner', () => {
  const cues = Array.from(
    { length: 200_000 },
    (_, i) => `${i + 1}\n00:00:01,000 --> 00:00:02,000\nHello world\n\n`,
  ).join('')
  for (const [ext, input] of [
    ['srt', cues],
    ['vtt', 'WEBVTT\n\n' + cues.replaceAll(',', '.')],
  ] as const) {
    const startHeap = process.memoryUsage().heapUsed
    const started = performance.now()
    assert.throws(() => plainDocument(input, ext), /large/)
    const elapsedMs = performance.now() - started
    const heapDeltaMb = (process.memoryUsage().heapUsed - startHeap) / (1024 * 1024)
    assert.ok(elapsedMs < 1000, `expected early ${ext} rejection, took ${elapsedMs.toFixed(1)}ms`)
    assert.ok(
      heapDeltaMb < 60,
      `expected bounded heap delta for ${ext}, grew by ${heapDeltaMb.toFixed(1)}MB`,
    )
  }
})

test('plainDocument preserves subtitle edge cases and Markdown dual-mode prefixes', () => {
  const vtt = [
    'WEBVTT',
    '',
    'STYLE',
    '::cue { color: white; }',
    '',
    'REGION',
    'id:top',
    '',
    '00:00:01.000 --> 00:00:02.500',
    'No identifier cue',
    '',
    '00:00:03.000 --> 00:00:04.000',
    '',
    '00:00:05.000 --> 00:00:06.000',
    '123',
    '',
    '00:00:07.000 --> 00:00:08.000',
    'Arrow test',
  ].join('\n')
  const vttDoc = plainDocument(vtt, 'vtt')
  assert.deepEqual(
    vttDoc.rows.map((r) => r.source),
    ['No identifier cue', 'Arrow test'],
  )
  assert.equal(
    vttDoc.serialize(['无编号字幕', 'A --> B\n第二行'], 'only', 'zh-CN').content,
    vtt.replace('No identifier cue', '无编号字幕').replace('Arrow test', 'A → B 第二行'),
  )

  const md = ['# Title', '- Item one', '> Quoted line'].join('\r\n')
  const mdDoc = plainDocument(md, 'markdown')
  assert.equal(
    mdDoc.serialize(['标题', '第一项', '引用行'], 'dual', 'zh-CN').content,
    ['# Title\r\n# 标题', '- Item one  \r\n  第一项', '> Quoted line  \r\n> 引用行'].join('\r\n'),
  )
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

test('Recognizer.read normalizes CJK spacing, wrapped hyphens, and blockless fallback while preserving Hangul and compounds', async () => {
  const canvas = { width: 200, height: 100 } as HTMLCanvasElement
  const readWith = async (lang: OCRLanguage, data: unknown) => {
    const fakeWorker = {
      recognize: async () => ({ data }),
      terminate: async () => {},
    } as unknown as Worker
    const ocr = new Recognizer(lang, async () => fakeWorker)
    try {
      return await ocr.read(canvas, () => {}, new AbortController().signal)
    } finally {
      await ocr.close()
    }
  }

  const zhRows = await readWith('chi_sim', {
    text: '',
    blocks: [
      {
        paragraphs: [
          {
            text: '今 天 天 气 很 好 ，\n明 天 下 雨 。',
            bbox: { x0: 20, y0: 10, x1: 180, y1: 60 },
            lines: [
              { text: '今 天 天 气 很 好 ，', bbox: { x0: 20, y0: 10, x1: 180, y1: 30 } },
              { text: '明 天 下 雨 。', bbox: { x0: 20, y0: 35, x1: 120, y1: 60 } },
            ],
          },
        ],
      },
    ],
  })
  assert.equal(zhRows.length, 1)
  assert.equal(zhRows[0].source, '今天天气很好，明天下雨。')
  assert.deepEqual(zhRows[0].box, { x: 0.1, y: 0.1, width: 0.8, height: 0.5 })
  assert.deepEqual(zhRows[0].lines, [
    { text: '今天天气很好，', box: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 } },
    { text: '明天下雨。', box: { x: 0.1, y: 0.35, width: 0.5, height: 0.25 } },
  ])

  const jaRows = await readWith('jpn', {
    text: '',
    blocks: [
      {
        paragraphs: [
          {
            text: '「 月 」 は ど こ で す か ？\nコ ン ピ ュ ー タ ー を 使 う 。',
            bbox: { x0: 10, y0: 10, x1: 190, y1: 50 },
            lines: [
              { text: '「 月 」 は ど こ で す か ？', bbox: { x0: 10, y0: 10, x1: 190, y1: 28 } },
              { text: 'コ ン ピ ュ ー タ ー を 使 う 。', bbox: { x0: 10, y0: 30, x1: 190, y1: 50 } },
            ],
          },
        ],
      },
    ],
  })
  assert.equal(jaRows[0].source, '「月」はどこですか？コンピューターを使う。')
  assert.deepEqual(
    jaRows[0].lines?.map((line) => line.text),
    ['「月」はどこですか？', 'コンピューターを使う。'],
  )

  const mixedRows = await readWith('chi_sim', {
    text: '',
    blocks: [
      {
        paragraphs: [
          {
            text: '使 用 OpenAI API 进 行\n快 速 翻 译 （ v2 ） 。',
            bbox: { x0: 0, y0: 0, x1: 200, y1: 50 },
            lines: [
              { text: '使 用 OpenAI API 进 行', bbox: { x0: 0, y0: 0, x1: 200, y1: 25 } },
              { text: '快 速 翻 译 （ v2 ） 。', bbox: { x0: 0, y0: 25, x1: 200, y1: 50 } },
            ],
          },
        ],
      },
    ],
  })
  assert.equal(mixedRows[0].source, '使用 OpenAI API 进行快速翻译（ v2 ）。')
  assert.deepEqual(
    mixedRows[0].lines?.map((line) => line.text),
    ['使用 OpenAI API 进行', '快速翻译（ v2 ）。'],
  )

  const koRows = await readWith('kor', {
    text: '',
    blocks: [
      {
        paragraphs: [
          {
            text: '오늘 날씨가\n매우 좋습니다.',
            bbox: { x0: 0, y0: 0, x1: 200, y1: 50 },
            lines: [
              { text: '오늘 날씨가', bbox: { x0: 0, y0: 0, x1: 200, y1: 25 } },
              { text: '매우 좋습니다.', bbox: { x0: 0, y0: 25, x1: 200, y1: 50 } },
            ],
          },
        ],
      },
    ],
  })
  assert.equal(koRows[0].source, '오늘 날씨가 매우 좋습니다.')
  assert.deepEqual(
    koRows[0].lines?.map((line) => line.text),
    ['오늘 날씨가', '매우 좋습니다.'],
  )

  const enRows = await readWith('eng', {
    text: '',
    blocks: [
      {
        paragraphs: [
          {
            text: 'An inter-\nnational standard for docu-\nments.',
            bbox: { x0: 0, y0: 0, x1: 200, y1: 50 },
            lines: [
              { text: 'An inter-', bbox: { x0: 0, y0: 0, x1: 200, y1: 15 } },
              { text: 'national standard for docu-', bbox: { x0: 0, y0: 15, x1: 200, y1: 30 } },
              { text: 'ments.', bbox: { x0: 0, y0: 30, x1: 200, y1: 50 } },
            ],
          },
          {
            text: 'A well-known Mid-\nCentury range 1990-\n2000 and -\nitem.',
            bbox: { x0: 0, y0: 50, x1: 200, y1: 100 },
            lines: [
              { text: 'A well-known Mid-', bbox: { x0: 0, y0: 50, x1: 200, y1: 65 } },
              { text: 'Century range 1990-', bbox: { x0: 0, y0: 65, x1: 200, y1: 80 } },
              { text: '2000 and -', bbox: { x0: 0, y0: 80, x1: 200, y1: 90 } },
              { text: 'item.', bbox: { x0: 0, y0: 90, x1: 200, y1: 100 } },
            ],
          },
        ],
      },
    ],
  })
  assert.equal(enRows[0].source, 'An international standard for documents.')
  assert.equal(enRows[1].source, 'A well-known Mid- Century range 1990- 2000 and - item.')

  const fallbackCjk = await readWith('chi_sim', {
    text: '今 天 天 气 很 好\n明 天 下 雨',
    blocks: [],
  })
  assert.deepEqual(fallbackCjk, [{ source: '今天天气很好明天下雨' }])

  const fallbackLatin = await readWith('eng', {
    text: 'An inter-\nnational standard.',
    blocks: [],
  })
  assert.deepEqual(fallbackLatin, [{ source: 'An international standard.' }])
})

test('Markdown omits multiline comments even after prose, keeps mixed newlines and skips untouched cells', () => {
  const source =
    'Before\r\nDraft <!-- internal notes\n~~~\nprivate\n-->\rAfter\n| Label | Value |\r\n| -- | -- |\n| 12 | World |\r'
  const doc = plainDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    ['Before', 'After', 'Label', 'Value', 'World'],
  )
  assert.equal(doc.serialize([], 'dual', 'zh-CN').content, source)
  assert.equal(
    doc.serialize(['前', '', '', '', '世界|你好'], 'only', 'zh-CN').content,
    source.replace('Before', '前').replace('World', '世界\\|你好'),
  )
})

// Charge these short synchronous scans for CPU time, excluding time descheduled
// while other test files run. Retain the same bounds for both Node versions.
function parserCpuMs() {
  const { user, system } = process.threadCpuUsage?.() ?? process.cpuUsage()
  return (user + system) / 1000
}

test('protectMarkdown and parseTableRow stay linear on repeated unclosed ]( tokens and distinct backtick runs', () => {
  // 28,998 chars of repeated unclosed `](a` sequences
  const unclosedLinks = '](a'.repeat(9666)
  assert.equal(unclosedLinks.length, 28998)
  const linkStart = parserCpuMs()
  const maskedLinks = protectMarkdown(unclosedLinks)
  const linkElapsedMs = parserCpuMs() - linkStart
  assert.equal(maskedLinks.source, unclosedLinks)
  assert.ok(
    linkElapsedMs < 20,
    `expected unclosed ]( scan under 20ms, took ${linkElapsedMs.toFixed(2)}ms`,
  )

  // Unclosed `](a` chain with a single closing `)` at the end: only the final `](a)` is valid
  const trailingClosed = '](a'.repeat(5000) + ')'
  const trailingStart = parserCpuMs()
  const maskedTrailing = protectMarkdown(trailingClosed)
  const trailingElapsedMs = parserCpuMs() - trailingStart
  assert.equal(maskedTrailing.source, '](a'.repeat(4999) + '⟦0⟧')
  assert.equal(maskedTrailing.restore(maskedTrailing.source), trailingClosed)
  assert.ok(
    trailingElapsedMs < 20,
    `expected trailing-closed ]( scan under 20ms, took ${trailingElapsedMs.toFixed(2)}ms`,
  )

  // Unclosed parenthesized titles `](a (` with a single trailing `)` stay linear
  const unclosedTitles = '](a ('.repeat(4000) + ')'
  const titleStart = parserCpuMs()
  const maskedTitles = protectMarkdown(unclosedTitles)
  const titleElapsedMs = parserCpuMs() - titleStart
  assert.equal(maskedTitles.source, unclosedTitles)
  assert.ok(
    titleElapsedMs < 20,
    `expected unclosed title scan under 20ms, took ${titleElapsedMs.toFixed(2)}ms`,
  )

  // ~28,919 chars of distinct unclosed backtick runs (` a `` a ``` a ...)
  const parts: string[] = []
  let totalLen = 0
  for (let n = 1; totalLen + n + 2 <= 28919; n++) {
    const chunk = '`'.repeat(n) + ' a'
    parts.push(chunk)
    totalLen += chunk.length
  }
  const distinctTicks = parts.join('')
  assert.ok(distinctTicks.length >= 28500 && distinctTicks.length <= 28919)

  const tickStart = parserCpuMs()
  const maskedTicks = protectMarkdown(distinctTicks)
  const tickElapsedMs = parserCpuMs() - tickStart
  assert.equal(maskedTicks.source, distinctTicks)
  assert.ok(
    tickElapsedMs < 10,
    `expected distinct backtick scan under 10ms, took ${tickElapsedMs.toFixed(2)}ms`,
  )

  // Exercise parseTableRow with distinct unclosed backtick runs in a GFM table cell
  const tableMd = `| Col A | Col B |\n| --- | --- |\n| Hello | ${distinctTicks} |\n`
  const tableStart = parserCpuMs()
  const tableDoc = markdownDocument(tableMd, 'md')
  const tableElapsedMs = parserCpuMs() - tableStart
  assert.equal(tableDoc.rows.length, 4)
  assert.equal(tableDoc.rows[3].source, distinctTicks)
  assert.ok(
    tableElapsedMs < 10,
    `expected table distinct backtick scan under 10ms, took ${tableElapsedMs.toFixed(2)}ms`,
  )
})

test('plainDocument rejects oversized single-line txt/ass/lrc and blank-line-free srt/vtt early while preserving borderline lines', () => {
  // 19 MiB single-line .txt (flat string as produced by decode())
  const hugeTxt = Buffer.from('Hello world '.repeat(1_661_000)).toString('utf8')
  assert.ok(hugeTxt.length > 19 * 1024 * 1024)
  const txtStart = parserCpuMs()
  assert.throws(() => plainDocument(hugeTxt, 'txt'), /large/)
  const txtElapsedMs = parserCpuMs() - txtStart
  assert.ok(
    txtElapsedMs < 50,
    `expected 19 MiB single-line .txt rejection under 50ms, took ${txtElapsedMs.toFixed(2)}ms`,
  )

  // 20 MiB blank-line-free .srt
  const srtLine = 'Hello world from a very long subtitle line.\n'
  const hugeSrt = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n' + srtLine.repeat(480_000)).toString(
    'utf8',
  )
  assert.ok(hugeSrt.length > 20 * 1024 * 1024)
  const srtStart = parserCpuMs()
  assert.throws(() => plainDocument(hugeSrt, 'srt'), /large/)
  const srtElapsedMs = parserCpuMs() - srtStart
  assert.ok(
    srtElapsedMs < 50,
    `expected 20 MiB blank-line-free .srt rejection under 50ms, took ${srtElapsedMs.toFixed(2)}ms`,
  )

  // Oversized blank-line-free .vtt, single-line .ass, and single-line .lrc
  const hugeVtt = Buffer.from(
    'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n' + srtLine.repeat(480_000),
  ).toString('utf8')
  const vttStart = parserCpuMs()
  assert.throws(() => plainDocument(hugeVtt, 'vtt'), /large/)
  assert.ok(parserCpuMs() - vttStart < 50, 'expected oversized .vtt rejection under 50ms')

  const hugeAss = '[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,' + 'a'.repeat(1_000_000)
  const assStart = parserCpuMs()
  assert.throws(() => plainDocument(hugeAss, 'ass'), /large/)
  assert.ok(parserCpuMs() - assStart < 50, 'expected oversized .ass rejection under 50ms')

  const hugeLrc = '[00:01.00]' + 'a'.repeat(1_000_000)
  const lrcStart = parserCpuMs()
  assert.throws(() => plainDocument(hugeLrc, 'lrc'), /large/)
  assert.ok(parserCpuMs() - lrcStart < 50, 'expected oversized .lrc rejection under 50ms')

  // Borderline line: raw length > MAX_ROW_CHARS, but whitespace trimming or tag masking brings it below MAX_ROW_CHARS
  const paddedTxt = ' '.repeat(MAX_ROW_CHARS + 500) + 'Hello world'
  const paddedDoc = plainDocument(paddedTxt, 'txt')
  assert.deepEqual(
    paddedDoc.rows.map((r) => r.source),
    ['Hello world'],
  )

  const taggedTxt = `<span data="${'x'.repeat(MAX_ROW_CHARS + 500)}">Hello</span>`
  const taggedDoc = plainDocument(taggedTxt, 'txt')
  assert.deepEqual(
    taggedDoc.rows.map((r) => r.source),
    ['⟦0⟧Hello⟦1⟧'],
  )
  assert.equal(
    taggedDoc.serialize(['⟦0⟧你好⟦1⟧'], 'only', 'zh-CN').content,
    taggedTxt.replace('Hello', '你好'),
  )
})

test('markdownDocumentAsync, plainDocumentAsync, and parseFile yield cooperatively and honor AbortSignal', async () => {
  const bigFencedMd = 'Intro\n```\n' + 'code line\n'.repeat(200_000) + '```\nOutro\n'

  // Pre-aborted signal rejects immediately
  const preAborted = new AbortController()
  preAborted.abort()
  await assert.rejects(() => markdownDocumentAsync(bigFencedMd, 'md', preAborted.signal), /cancelled/)
  await assert.rejects(() => plainDocumentAsync('Hello\n', 'txt', preAborted.signal), /cancelled/)

  // Cooperative yielding allows a queued timer to fire during large Markdown scan
  let timerFired = false
  const timer = setTimeout(() => {
    timerFired = true
  }, 0)
  const mdDoc = await markdownDocumentAsync(bigFencedMd, 'md')
  clearTimeout(timer)
  assert.equal(timerFired, true, 'expected large Markdown scan to yield to the event loop')
  assert.deepEqual(
    mdDoc.rows.map((r) => r.source),
    ['Intro', 'Outro'],
  )

  // Mid-scan cancellation aborts large Markdown parseFile cleanly
  const midAbort = new AbortController()
  const file = new File([bigFencedMd], 'large.md', { type: 'text/markdown' })
  setTimeout(() => midAbort.abort(), 0)
  await assert.rejects(() => parseFile(file, 'eng', () => {}, midAbort.signal), /cancelled/)

  // Mid-scan cancellation aborts large plain-text blank-line flood cleanly
  const bigBlankTxt = 'First\n' + '\n'.repeat(300_000) + 'Last\n'
  const txtAbort = new AbortController()
  const txtFile = new File([bigBlankTxt], 'large.txt', { type: 'text/plain' })
  setTimeout(() => txtAbort.abort(), 0)
  await assert.rejects(() => parseFile(txtFile, 'eng', () => {}, txtAbort.signal), /cancelled/)
})

test('Markdown extracts nested lists, tab-indented items, continuations, wrapped paragraphs, and footnotes without interleaving', () => {
  const source = [
    '- Top-level list item',
    '    - Four-space nested item',
    '\t- Tab-indented nested item',
    '',
    '    Continuation paragraph for the list item.',
    '',
    'First line of a wrapped',
    'paragraph sentence.',
    '',
    '[^1]: Footnote definition text',
    '    with a wrapped continuation line.',
    '',
    '[ref]: https://example.org/ref',
    '',
    '    standaloneIndentedCode()',
    '',
  ].join('\n')

  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'Top-level list item',
      'Four-space nested item',
      'Tab-indented nested item',
      'Continuation paragraph for the list item.',
      'First line of a wrapped paragraph sentence.',
      'Footnote definition text with a wrapped continuation line.',
    ],
  )

  const translations = [
    '顶层列表项',
    '四空格嵌套项',
    '制表符嵌套项',
    '列表项的续行段落。',
    '换行段落句子的第一行和第二行。',
    '带有换行续行的脚注定义文本。',
  ]

  const dual = doc.serialize(translations, 'dual', 'zh-CN')
  assert.equal(
    dual.content,
    [
      '- Top-level list item  ',
      '  顶层列表项',
      '    - Four-space nested item  ',
      '      四空格嵌套项',
      '\t- Tab-indented nested item  ',
      '\t  制表符嵌套项',
      '',
      '    Continuation paragraph for the list item.  ',
      '    列表项的续行段落。',
      '',
      'First line of a wrapped',
      'paragraph sentence.  ',
      '换行段落句子的第一行和第二行。',
      '',
      '[^1]: Footnote definition text',
      '    with a wrapped continuation line.  ',
      '    带有换行续行的脚注定义文本。',
      '',
      '[ref]: https://example.org/ref',
      '',
      '    standaloneIndentedCode()',
      '',
    ].join('\n'),
  )

  const only = doc.serialize(translations, 'only', 'zh-CN')
  assert.equal(
    only.content,
    [
      '- 顶层列表项',
      '    - 四空格嵌套项',
      '\t- 制表符嵌套项',
      '',
      '    列表项的续行段落。',
      '',
      '换行段落句子的第一行和第二行。',
      '',
      '[^1]: 带有换行续行的脚注定义文本。',
      '',
      '[ref]: https://example.org/ref',
      '',
      '    standaloneIndentedCode()',
      '',
    ].join('\n'),
  )
})

test('Markdown handles multi-paragraph footnotes, long labels, task lists, hard line breaks, blockquotes, and indented code', () => {
  const source = [
    '- [x] Completed task item',
    '  with a wrapped line.',
    '',
    '      codeInsideListItem()',
    '',
    '> Quoted first line',
    '> quoted second line.',
    '>',
    '> Second quoted paragraph.',
    '',
    'Line with trailing spaces  ',
    'Next hard-broken line\\',
    'Final line.',
    '',
    '[^long-footnote-label]: First footnote paragraph.',
    '',
    '    Second footnote paragraph.',
    '',
    '        codeInsideFootnote()',
    '',
    'Normal closing paragraph.',
    '',
    '    standaloneCodeAtEnd()',
    '',
  ].join('\r\n')

  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'Completed task item with a wrapped line.',
      'Quoted first line quoted second line.',
      'Second quoted paragraph.',
      'Line with trailing spaces',
      'Next hard-broken line',
      'Final line.',
      'First footnote paragraph.',
      'Second footnote paragraph.',
      'Normal closing paragraph.',
    ],
  )

  const translations = [
    '已完成的任务项及换行内容。',
    '引用第一行和第二行。',
    '第二段引用。',
    '带尾随空格的行',
    '下一个硬换行',
    '最后一行。',
    '第一段脚注。',
    '第二段脚注。',
    '正常结尾段落。',
  ]

  const dual = doc.serialize(translations, 'dual', 'zh-CN')
  assert.equal(
    dual.content,
    [
      '- [x] Completed task item',
      '  with a wrapped line.  ',
      '      已完成的任务项及换行内容。',
      '',
      '      codeInsideListItem()',
      '',
      '> Quoted first line',
      '> quoted second line.  ',
      '> 引用第一行和第二行。',
      '>',
      '> Second quoted paragraph.  ',
      '> 第二段引用。',
      '',
      'Line with trailing spaces  ',
      '带尾随空格的行  ',
      'Next hard-broken line  ',
      '下一个硬换行\\',
      'Final line.  ',
      '最后一行。',
      '',
      '[^long-footnote-label]: First footnote paragraph.  ',
      '    第一段脚注。',
      '',
      '    Second footnote paragraph.  ',
      '    第二段脚注。',
      '',
      '        codeInsideFootnote()',
      '',
      'Normal closing paragraph.  ',
      '正常结尾段落。',
      '',
      '    standaloneCodeAtEnd()',
      '',
    ].join('\r\n'),
  )

  const only = doc.serialize(translations, 'only', 'zh-CN')
  assert.equal(
    only.content,
    [
      '- [x] 已完成的任务项及换行内容。',
      '',
      '      codeInsideListItem()',
      '',
      '> 引用第一行和第二行。',
      '>',
      '> 第二段引用。',
      '',
      '带尾随空格的行  ',
      '下一个硬换行\\',
      '最后一行。',
      '',
      '[^long-footnote-label]: 第一段脚注。',
      '',
      '    第二段脚注。',
      '',
      '        codeInsideFootnote()',
      '',
      '正常结尾段落。',
      '',
      '    standaloneCodeAtEnd()',
      '',
    ].join('\r\n'),
  )
})

test('Markdown splits long runs of wrapped prose at the row limit without losing source lines', () => {
  const line = 'One line of soft-wrapped prose. '.repeat(500).trimEnd()
  const input = [line, line, line].join('\r\n')
  const doc = plainDocument(input, 'md')
  assert.ok(doc.rows.length > 1)
  assert.ok(doc.rows.every((r) => r.source.length <= MAX_ROW_CHARS))
  assert.equal(doc.rows.map((r) => r.source).join(' '), [line, line, line].join(' '))
})

test('Markdown masks inline and display LaTeX math while preserving currency amounts and escapes', () => {
  const source = [
    'Use $E = mc^2$ and $\\alpha + \\beta = \\gamma$ in physics.',
    '',
    'Inline display $$a^2 + b^2 = c^2$$ stays intact.',
    '',
    '$$',
    '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
    '$$',
    '',
    '$$\\sum_{i=1}^n i = \\frac{n(n+1)}{2}$$',
    '',
    '$$ \\begin{aligned}',
    'x &= 1 \\\\',
    'y &= 2',
    '\\end{aligned} $$',
    '',
    'Costs $5 and $10 today.',
    '',
    'Range is $5-$10 or $20/$30.',
    '',
    'Escaped \\$5 and \\$x$ stay literal.',
    '',
    'It costs $100 and satisfies $x + y = 1$.',
    '',
    'Unclosed $x + y stays readable.',
    '',
  ].join('\n')

  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'Use ⟦0⟧ and ⟦1⟧ in physics.',
      'Inline display ⟦0⟧ stays intact.',
      'Costs $5 and $10 today.',
      'Range is $5-$10 or $20/$30.',
      'Escaped \\$5 and \\$x$ stay literal.',
      'It costs $100 and satisfies ⟦0⟧.',
      'Unclosed $x + y stays readable.',
    ],
  )

  const translations = [
    '在物理学中使用 ⟦0⟧ 和 ⟦1⟧。',
    '行内公式 ⟦0⟧ 保持不变。',
    '今天花费 $5 和 $10。',
    '范围是 $5-$10 或 $20/$30。',
    '转义的 \\$5 和 \\$x$ 保持原样。',
    '它花费 $100 且满足 ⟦0⟧。',
    '未闭合的 $x + y 仍然可读。',
  ]

  const only = doc.serialize(translations, 'only', 'zh-CN')
  assert.equal(
    only.content,
    [
      '在物理学中使用 $E = mc^2$ 和 $\\alpha + \\beta = \\gamma$。',
      '',
      '行内公式 $$a^2 + b^2 = c^2$$ 保持不变。',
      '',
      '$$',
      '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
      '$$',
      '',
      '$$\\sum_{i=1}^n i = \\frac{n(n+1)}{2}$$',
      '',
      '$$ \\begin{aligned}',
      'x &= 1 \\\\',
      'y &= 2',
      '\\end{aligned} $$',
      '',
      '今天花费 $5 和 $10。',
      '',
      '范围是 $5-$10 或 $20/$30。',
      '',
      '转义的 \\$5 和 \\$x$ 保持原样。',
      '',
      '它花费 $100 且满足 $x + y = 1$。',
      '',
      '未闭合的 $x + y 仍然可读。',
      '',
    ].join('\n'),
  )

  const dual = doc.serialize(translations, 'dual', 'zh-CN').content as string
  assert.ok(
    dual.includes(
      'Use $E = mc^2$ and $\\alpha + \\beta = \\gamma$ in physics.  \n在物理学中使用 $E = mc^2$ 和 $\\alpha + \\beta = \\gamma$。',
    ),
  )
  assert.ok(dual.includes('$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$'))
  assert.ok(dual.includes('Costs $5 and $10 today.  \n今天花费 $5 和 $10。'))
})

test('Markdown masks inline HTML code/raw elements and skips CommonMark type-1 HTML raw blocks', () => {
  const source = [
    'Call <code class="ts">const value = 42</code> and <pre>raw()</pre> with <style>.a { color: red; }</style> and <script>run()</script>.',
    '',
    'Keep <span>visible prose</span> translatable and unclosed <code>open tag harmless.',
    '',
    '<pre>',
    'function greet(name) {',
    '  return "Hello " + name',
    '}',
    '</pre>',
    '',
    '<script type="module">',
    'console.log("do not translate")',
    '</script>',
    '',
    '<style>',
    '.banner { content: "keep raw"; }',
    '</style>',
    '',
    '<textarea rows="3">',
    'Raw textarea body stays untouched.',
    '</textarea>',
    '',
    '<style>.inline-block { color: blue; }</style>',
    '',
    'Trailing paragraph.',
    '',
  ].join('\n')

  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'Call ⟦0⟧ and ⟦1⟧ with ⟦2⟧ and ⟦3⟧.',
      'Keep ⟦0⟧visible prose⟦1⟧ translatable and unclosed ⟦2⟧open tag harmless.',
      'Trailing paragraph.',
    ],
  )

  const translations = [
    '调用 ⟦0⟧ 和 ⟦1⟧ 以及 ⟦2⟧ 和 ⟦3⟧。',
    '保持 ⟦0⟧可见文本⟦1⟧ 可翻译，且未闭合的 ⟦2⟧开放标签无害。',
    '结尾段落。',
  ]

  const only = doc.serialize(translations, 'only', 'zh-CN')
  assert.equal(
    only.content,
    [
      '调用 <code class="ts">const value = 42</code> 和 <pre>raw()</pre> 以及 <style>.a { color: red; }</style> 和 <script>run()</script>。',
      '',
      '保持 <span>可见文本</span> 可翻译，且未闭合的 <code>开放标签无害。',
      '',
      '<pre>',
      'function greet(name) {',
      '  return "Hello " + name',
      '}',
      '</pre>',
      '',
      '<script type="module">',
      'console.log("do not translate")',
      '</script>',
      '',
      '<style>',
      '.banner { content: "keep raw"; }',
      '</style>',
      '',
      '<textarea rows="3">',
      'Raw textarea body stays untouched.',
      '</textarea>',
      '',
      '<style>.inline-block { color: blue; }</style>',
      '',
      '结尾段落。',
      '',
    ].join('\n'),
  )

  const dual = doc.serialize(translations, 'dual', 'zh-CN').content as string
  assert.ok(
    dual.includes(
      'Call <code class="ts">const value = 42</code> and <pre>raw()</pre> with <style>.a { color: red; }</style> and <script>run()</script>.  \n调用 <code class="ts">const value = 42</code> 和 <pre>raw()</pre> 以及 <style>.a { color: red; }</style> 和 <script>run()</script>。',
    ),
  )
  assert.ok(dual.includes('<textarea rows="3">\nRaw textarea body stays untouched.\n</textarea>'))
  assert.ok(dual.includes('Trailing paragraph.  \n结尾段落。'))
})

test('Markdown closes container-scoped fences, math blocks, and HTML raw blocks when exiting blockquotes or lists', () => {
  const source = [
    '> ```js',
    '> const first = 1',
    '',
    'Paragraph after blank-line blockquote exit.',
    '',
    '> ```ts',
    '> const second = 2',
    'Paragraph immediately after unquoted line.',
    '',
    '> > ```py',
    '> > x = 3',
    '> Outer blockquote paragraph.',
    '',
    '> ```js',
    '> const keepBlank = 1',
    '>',
    '> const stillInFence = 2',
    '> ```',
    '> Quoted prose after closed fence.',
    '',
    '> $$',
    '> E = mc^2',
    'Paragraph after blockquoted math exit.',
    '',
    '> <pre>',
    '> raw block line',
    'Paragraph after blockquoted HTML exit.',
    '',
    '- List item',
    '',
    '  ```sh',
    '  echo hi',
    'Paragraph after list-scoped fence exit.',
    '',
  ].join('\n')

  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'Paragraph after blank-line blockquote exit.',
      'Paragraph immediately after unquoted line.',
      'Outer blockquote paragraph.',
      'Quoted prose after closed fence.',
      'Paragraph after blockquoted math exit.',
      'Paragraph after blockquoted HTML exit.',
      'List item',
      'Paragraph after list-scoped fence exit.',
    ],
  )

  const translations = [
    '空行退出引用后的段落。',
    '紧接非引用行后的段落。',
    '外层引用段落。',
    '闭合围栏后的引用正文。',
    '退出引用公式块后的段落。',
    '退出引用 HTML 块后的段落。',
    '列表项',
    '退出列表围栏后的段落。',
  ]

  const dual = doc.serialize(translations, 'dual', 'zh-CN').content as string
  assert.ok(dual.includes('> Outer blockquote paragraph.  \n> 外层引用段落。'))
  assert.ok(dual.includes('> Quoted prose after closed fence.  \n> 闭合围栏后的引用正文。'))
  assert.ok(dual.includes('Paragraph after list-scoped fence exit.  \n退出列表围栏后的段落。'))

  const only = doc.serialize(translations, 'only', 'zh-CN').content as string
  assert.ok(only.includes('> ```js\n> const first = 1\n\n空行退出引用后的段落。'))
  assert.ok(only.includes('> > ```py\n> > x = 3\n> 外层引用段落。'))
})

test('Markdown ignores backtick-quoted and inline-code HTML comment openers in prose and tables', () => {
  const source = [
    'Use `<!--` to open an HTML comment and `-->` to close it.',
    '',
    'This paragraph must still translate.',
    '',
    'Inline <code><!--</code> also stays safe.',
    '',
    '| Token | Meaning |',
    '| --- | --- |',
    '| `<!--` | Comment opener |',
    '| `-->` | Comment closer |',
    '',
    'Keep `<!--` literal, then <!-- secret comment',
    'hidden line',
    '-->',
    'Visible after real comment.',
    '',
  ].join('\n')

  const doc = markdownDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'Use ⟦0⟧ to open an HTML comment and ⟦1⟧ to close it.',
      'This paragraph must still translate.',
      'Inline ⟦0⟧ also stays safe.',
      'Token',
      'Meaning',
      'Comment opener',
      'Comment closer',
      'Visible after real comment.',
    ],
  )

  const translations = [
    '使用 ⟦0⟧ 打开 HTML 注释，使用 ⟦1⟧ 关闭它。',
    '此段落必须仍然翻译。',
    '行内 ⟦0⟧ 也保持安全。',
    '标记',
    '含义',
    '注释开始符',
    '注释结束符',
    '真实注释后的可见内容。',
  ]

  const only = doc.serialize(translations, 'only', 'zh-CN')
  assert.equal(
    only.content,
    [
      '使用 `<!--` 打开 HTML 注释，使用 `-->` 关闭它。',
      '',
      '此段落必须仍然翻译。',
      '',
      '行内 <code><!--</code> 也保持安全。',
      '',
      '| 标记 | 含义 |',
      '| --- | --- |',
      '| `<!--` | 注释开始符 |',
      '| `-->` | 注释结束符 |',
      '',
      'Keep `<!--` literal, then <!-- secret comment',
      'hidden line',
      '-->',
      '真实注释后的可见内容。',
      '',
    ].join('\n'),
  )

  const dual = doc.serialize(translations, 'dual', 'zh-CN').content as string
  assert.ok(dual.includes('| `<!--` | Comment opener<br>注释开始符 |'))
  assert.ok(dual.includes('Visible after real comment.  \n真实注释后的可见内容。'))
})

test('Markdown inline math, HTML raw tag, and comment scanners stay linear on pathological unclosed inputs', () => {
  const unclosedDollars = '$a '.repeat(9666)
  const dollarStart = parserCpuMs()
  const maskedDollars = protectMarkdown(unclosedDollars)
  const dollarMs = parserCpuMs() - dollarStart
  assert.equal(maskedDollars.source, unclosedDollars)
  assert.ok(dollarMs < 20, `expected unclosed $ scan under 20ms, took ${dollarMs.toFixed(2)}ms`)

  const currencyChain = '$10 '.repeat(7000)
  const currencyStart = parserCpuMs()
  const maskedCurrency = protectMarkdown(currencyChain)
  const currencyMs = parserCpuMs() - currencyStart
  assert.equal(maskedCurrency.source, currencyChain)
  assert.ok(currencyMs < 20, `expected currency $ scan under 20ms, took ${currencyMs.toFixed(2)}ms`)

  const unclosedCode = '<code>a '.repeat(3500)
  const codeStart = parserCpuMs()
  const maskedCode = protectMarkdown(unclosedCode)
  const codeMs = parserCpuMs() - codeStart
  assert.equal(maskedCode.restore(maskedCode.source), unclosedCode)
  assert.ok(codeMs < 20, `expected unclosed <code> scan under 20ms, took ${codeMs.toFixed(2)}ms`)

  const unclosedOpenTag = '<code '.repeat(4500)
  const openTagStart = parserCpuMs()
  const maskedOpenTag = protectMarkdown(unclosedOpenTag)
  const openTagMs = parserCpuMs() - openTagStart
  assert.equal(maskedOpenTag.source, unclosedOpenTag)
  assert.ok(openTagMs < 20, `expected unclosed <code scan under 20ms, took ${openTagMs.toFixed(2)}ms`)

  const commentLine = '`<!--` '.repeat(3500) + 'Visible'
  const commentStart = parserCpuMs()
  const commentDoc = markdownDocument(commentLine + '\n\nNext paragraph.\n', 'md')
  const commentMs = parserCpuMs() - commentStart
  assert.equal(commentDoc.rows.length, 2)
  assert.equal(commentDoc.rows[1].source, 'Next paragraph.')
  assert.ok(commentMs < 20, `expected code-span comment scan under 20ms, took ${commentMs.toFixed(2)}ms`)
})

test('ASS skips vector drawing lines, masks inline comments, and normalizes \\h escapes', () => {
  const script = [
    '[Script Info]',
    '; Preserve header verbatim',
    'Title: Fansub Sample',
    'ScriptType: v4.00+',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour',
    'Style: Default,Arial,20,&H00FFFFFF',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Comment: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,Translator comment line',
    'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\pos(100,200)\\p1}m 0 0 l 100 0 100 100 0 100{\\p0}',
    'Dialogue: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,{\\an7\\p2}m 0 0 b 10 10 20 20 30 0',
    'Dialogue: 0,0:00:03.00,0:00:05.00,Default,,0,0,0,,{TL note: keep casual}Hello\\hworld\\Nnext\\nline',
    'Dialogue: 0,0:00:05.00,0:00:07.00,Default,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}Sign\\htitle{}',
    '',
  ].join('\r\n')

  const doc = plainDocument(script, 'ass')
  assert.equal(doc.rows.length, 2)
  assert.equal(doc.rows[0].label, '0:00:03.00 → 0:00:05.00')
  assert.equal(doc.rows[0].source, '⟦0⟧Hello world next line')
  assert.doesNotMatch(doc.rows[0].source, /TL note|\\h|\\N|\\n/)
  assert.equal(doc.rows[1].label, '0:00:05.00 → 0:00:07.00')
  assert.equal(doc.rows[1].source, '⟦0⟧⟦1⟧⟦2⟧Sign title⟦3⟧')
  assert.doesNotMatch(doc.rows[1].source, /\bm\b|\bl\b|\\p1|\\h/)

  // Preview display strips ASS tags, comments, and drawings for readable UI/HTML/TXT output
  assert.equal(doc.rows[0].display?.(doc.rows[0].source), 'Hello world next line')
  assert.equal(doc.rows[1].display?.(doc.rows[1].source), 'Sign title')
  const txtOut = asText(doc.rows, ['⟦0⟧你好世界 下一行', '⟦0⟧⟦1⟧⟦2⟧招牌标题⟦3⟧'], 'dual')
  assert.equal(txtOut.content, 'Hello world next line\n你好世界 下一行\n\nSign title\n招牌标题')
  const htmlOut = htmlExport(
    'ep01.ass',
    doc.rows,
    ['⟦0⟧你好世界 下一行', '⟦0⟧⟦1⟧⟦2⟧招牌标题⟦3⟧'],
    'only',
    'zh-CN',
  )
  assert.doesNotMatch(htmlOut.content, /TL note|\\p1|m 0 0/)
  assert.match(htmlOut.content, /你好世界 下一行/)

  // Translation-only mode restores valid override tags, drawings, and inline comments without empty {}
  const only = doc.serialize(['⟦0⟧你好世界 下一行', '⟦0⟧⟦1⟧⟦2⟧招牌标题⟦3⟧'], 'only', 'zh-CN')
  assert.equal(only.mime, 'text/x-ssa;charset=utf-8')
  assert.equal(only.extension, 'ass')
  assert.equal(
    only.content,
    script
      .replace(
        '{TL note: keep casual}Hello\\hworld\\Nnext\\nline',
        '{TL note: keep casual}你好世界 下一行',
      )
      .replace('{\\p1}m 0 0 l 10 10{\\p0}Sign\\htitle{}', '{\\p1}m 0 0 l 10 10{\\p0}招牌标题'),
  )

  // Bilingual mode keeps original half intact and strips comments, drawings, and \p tags after \N
  const dual = doc.serialize(['⟦0⟧你好世界 下一行', '⟦0⟧⟦1⟧⟦2⟧招牌标题⟦3⟧'], 'dual', 'zh-CN')
  assert.equal(
    dual.content,
    script
      .replace(
        '{TL note: keep casual}Hello\\hworld\\Nnext\\nline',
        '{TL note: keep casual}Hello\\hworld\\Nnext\\nline\\N你好世界 下一行',
      )
      .replace(
        '{\\p1}m 0 0 l 10 10{\\p0}Sign\\htitle{}',
        '{\\p1}m 0 0 l 10 10{\\p0}Sign\\htitle{}\\N招牌标题',
      ),
  )

  // Drawing-only file produces zero translatable rows
  const drawingOnly =
    '[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100{\\p0}\n'
  assert.throws(() => plainDocument(drawingOnly, 'ass'), /noText/)
})

test('ASS dual mode strips non-repeatable layout, drawing, and karaoke tags without empty braces while keeping inline styles', () => {
  const source = [
    '[Events]',
    'Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,{\\pos(320,240)\\an8\\fad(200,300)\\i1\\alpha&H80&}Styled {\\move(0,0,10,10)\\org(1,1)\\a6\\fade(255,0,255,0,1,2,3)\\clip(0,0,10,10)\\iclip(1,1,5,5)}word{\\i0}',
    'Dialogue: 0,0:00:04.00,0:00:08.00,Default,,0,0,0,,{\\k40}Ka{\\K30}ra{\\kf20}o{\\ko25}ke{\\kt10} {\\t(0,500,\\fscx120)\\b1}song{\\b0}',
    'Dialogue: 0,0:00:08.00,0:00:10.00,Default,,0,0,0,,{inline note\\an5\\c&H00FF00&}Green {pure comment}text',
  ].join('\n')

  const doc = assDocument(source, 'ass')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    ['⟦0⟧Styled ⟦1⟧word⟦2⟧', '⟦0⟧Ka⟦1⟧ra⟦2⟧o⟦3⟧ke⟦4⟧ ⟦5⟧song⟦6⟧', '⟦0⟧Green ⟦1⟧text'],
  )

  const translations = ['⟦0⟧样式 ⟦1⟧文字⟦2⟧', '⟦0⟧卡⟦1⟧拉⟦2⟧O⟦3⟧K⟦4⟧ ⟦5⟧歌曲⟦6⟧', '⟦0⟧绿色 ⟦1⟧文本']

  const dual = doc.serialize(translations, 'dual', 'zh-CN').content as string
  const lines = dual.split('\n').slice(1)

  const afterLine1 = lines[0].split('\\N')[1]
  assert.equal(afterLine1, '{\\i1\\alpha&H80&}样式 文字{\\i0}')
  assert.doesNotMatch(afterLine1, /\\(?:pos|move|org|an|a\d|fade?|i?clip|p\d|k[fot]?)|\{\}/i)

  const afterLine2 = lines[1].split('\\N')[1]
  assert.equal(afterLine2, '卡拉OK {\\t(0,500,\\fscx120)\\b1}歌曲{\\b0}')
  assert.doesNotMatch(afterLine2, /\\k[fot]?|\{\}/i)

  const afterLine3 = lines[2].split('\\N')[1]
  assert.equal(afterLine3, '{\\c&H00FF00&}绿色 文本')
  assert.doesNotMatch(afterLine3, /inline note|pure comment|\\an5|\{\}/)

  // Translation-only mode restores all original tags and comments intact
  const only = doc.serialize(translations, 'only', 'zh-CN').content as string
  assert.match(only, /\{\\pos\(320,240\)\\an8\\fad\(200,300\)\\i1\\alpha&H80&\}样式/)
  assert.match(only, /\{\\k40\}卡\{\\K30\}拉\{\\kf20\}O\{\\ko25\}K\{\\kt10\}/)
  assert.match(only, /\{inline note\\an5\\c&H00FF00&\}绿色 \{pure comment\}文本/)
})

test('ASS and SSA parse custom [Events] Format headers and serialize with text/x-ssa MIME type across loaders', async () => {
  const ssa = [
    '[Script Info]',
    'ScriptType: v4.00',
    '',
    '[V4 Styles]',
    'Format: Name, Fontname, Fontsize',
    'Style: Default,Arial,20',
    '',
    '[Events]',
    'Format: Style, End, Start, Text',
    'Dialogue: Default,0:00:05.00,0:00:01.00,Hello, from SSA!',
    '',
  ].join('\n')

  for (const ext of ['ass', 'ssa'] as const) {
    const file = new File([ssa], `episode.${ext}`, { type: 'text/plain' })
    const fromIndex = await parseFile(file, 'eng', () => {}, new AbortController().signal)
    const fromPlain = plainDocument(ssa, ext)
    const fromAss = assDocument(ssa, ext)

    for (const model of [fromIndex, fromPlain, fromAss]) {
      assert.equal(model.rows.length, 1)
      assert.equal(model.rows[0].label, '0:00:01.00 → 0:00:05.00')
      assert.equal(model.rows[0].source, 'Hello, from SSA!')
      const out = await model.serialize(['你好，来自 SSA！'], 'dual', 'zh-CN')
      assert.equal(out.mime, 'text/x-ssa;charset=utf-8')
      assert.equal(out.extension, ext)
      assert.equal(out.content, ssa.replace('Hello, from SSA!', 'Hello, from SSA!\\N你好，来自 SSA！'))
    }
  }
})

test('ASS handles an unclosed drawing block and ignores ambiguous event fields', () => {
  const head = '[Events]\nFormat: Start, End, Text\nDialogue: 0,1,'
  assert.throws(() => assDocument(head + '{\\p1}m 0 0 {' + '{'.repeat(10000)), /noText/)
  const dialogue = 'Dialogue: Word, with comma,0,1'
  const bad = '[Events]\nFormat: Text, Start, End\n' + dialogue + '\n'
  const doc = assDocument(bad + head + 'Good, morning')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    ['Good, morning'],
  )
  assert.equal(doc.serialize(['早上好'], 'only', 'zh-CN').content, bad + head + '早上好')
})

test('ASS restores only original overrides and neutralizes instructions in service output', () => {
  const head = '[Events]\nFormat: Start, End, Text\nDialogue: 0,1,'
  const doc = assDocument(head + '{\\i1}Good')
  for (const mode of ['only', 'dual'] as const) {
    const text = doc.serialize(['⟦0⟧好{\\pos(5,6)}\\N\rDialogue: injected'], mode, 'zh-CN')
    assert.ok(String(text.content).endsWith('{\\i1}好｛＼pos(5,6)｝＼N Dialogue: injected'))
  }
})

test('ASS scanning large sections yields and respects cancellation', async () => {
  const controller = new AbortController()
  const text = '[Events]\n' + '; Heading\n'.repeat(10000) + 'Dialogue: 0,0,1,Style,,0,0,0,,Hi'
  const pending = plainDocumentAsync(text, 'ssa', controller.signal)
  controller.abort()
  await assert.rejects(pending, /cancelled/)
  assert.equal((await plainDocumentAsync(text, 'ssa')).rows[0].source, 'Hi')
})
