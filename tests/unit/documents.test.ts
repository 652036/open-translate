import test from 'node:test'
import assert from 'node:assert/strict'
import { decode, plainDocument } from '../../src/documents/plain'
import { htmlExport, MAX_ROWS } from '../../src/documents/model'
import { pdfParagraphs, pdfRows } from '../../src/documents/pdf'
import { addTextLayer } from '../../src/documents/pdf-layer'
import { PDFDocument } from 'pdf-lib'
import { labelPalette } from '../../src/documents/palette'
import { labelWords } from '../../src/documents/vision'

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
    ['Notes', 'See ⟦0⟧this⟦1⟧ or ⟦2⟧.'],
  )
  const out = doc.serialize(['笔记', '参见⟦0⟧这里⟦1⟧或⟦2⟧。'], 'only', 'zh-CN')
  assert.equal(
    out.content,
    source
      .replace('Notes', '笔记')
      .replace('See [this', '参见[这里')
      .replace(' or ', '或')
      .replace(code + '.', code + '。'),
  )
})
test('Markdown scanner merges wrapped paragraphs, translates GFM tables, preserves nested prefixes and skips multi-line comments', () => {
  const source = [
    'First line of a wrapped',
    'paragraph across two lines.',
    '',
    '<!--',
    'Hidden comment line',
    'Still inside comment',
    '-->',
    '',
    '    indentedCode()',
    '',
    '| Feature | Count | Notes |',
    '| --- | :---: | --- |',
    '| Tables | 42 | Keep `a|b` intact |',
    '',
    '> > Nested quote',
    '> > continues here.',
    '> - List inside quote',
    '- [x] Completed task',
    '- [ ] Pending task',
    '',
    'Read [Rust](https://en.wikipedia.org/wiki/Rust_(programming_language)) and [nested](https://example.com/a(b(c))d).',
    '',
    '![Diagram](https://example.com/fig_(1).png)',
    '',
  ].join('\n')
  const doc = plainDocument(source, 'md')
  assert.deepEqual(
    doc.rows.map((r) => r.source),
    [
      'First line of a wrapped paragraph across two lines.',
      'Feature',
      'Count',
      'Notes',
      'Tables',
      'Keep ⟦0⟧ intact',
      'Nested quote continues here.',
      'List inside quote',
      'Completed task',
      'Pending task',
      'Read ⟦0⟧Rust⟦1⟧ and ⟦2⟧nested⟦3⟧.',
    ],
  )
  const translated = [
    '跨两行的折行段落。',
    '功能',
    '数量',
    '说明',
    '表格',
    '保持 ⟦0⟧ 完整',
    '嵌套引用继续。',
    '引用中的列表',
    '已完成任务',
    '待办任务',
    '阅读 ⟦0⟧Rust 语言⟦1⟧ 和 ⟦2⟧嵌套链接⟦3⟧。',
  ]
  const only = doc.serialize(translated, 'only', 'zh-CN').content
  assert.equal(
    only,
    [
      '跨两行的折行段落。',
      '',
      '<!--',
      'Hidden comment line',
      'Still inside comment',
      '-->',
      '',
      '    indentedCode()',
      '',
      '| 功能 | 数量 | 说明 |',
      '| --- | :---: | --- |',
      '| 表格 | 42 | 保持 `a|b` 完整 |',
      '',
      '> > 嵌套引用继续。',
      '> - 引用中的列表',
      '- [x] 已完成任务',
      '- [ ] 待办任务',
      '',
      '阅读 [Rust 语言](https://en.wikipedia.org/wiki/Rust_(programming_language)) 和 [嵌套链接](https://example.com/a(b(c))d)。',
      '',
      '![Diagram](https://example.com/fig_(1).png)',
      '',
    ].join('\n'),
  )
  const dual = doc.serialize(translated, 'dual', 'zh-CN').content
  assert.equal(
    dual,
    [
      'First line of a wrapped',
      'paragraph across two lines.  ',
      '跨两行的折行段落。',
      '',
      '<!--',
      'Hidden comment line',
      'Still inside comment',
      '-->',
      '',
      '    indentedCode()',
      '',
      '| Feature<br>功能 | Count<br>数量 | Notes<br>说明 |',
      '| --- | :---: | --- |',
      '| Tables<br>表格 | 42 | Keep `a|b` intact<br>保持 `a|b` 完整 |',
      '',
      '> > Nested quote',
      '> > continues here.  ',
      '> > 嵌套引用继续。',
      '> - List inside quote  ',
      '>   引用中的列表',
      '- [x] Completed task  ',
      '  已完成任务',
      '- [ ] Pending task  ',
      '  待办任务',
      '',
      'Read [Rust](https://en.wikipedia.org/wiki/Rust_(programming_language)) and [nested](https://example.com/a(b(c))d).  ',
      '阅读 [Rust 语言](https://en.wikipedia.org/wiki/Rust_(programming_language)) 和 [嵌套链接](https://example.com/a(b(c))d)。',
      '',
      '![Diagram](https://example.com/fig_(1).png)',
      '',
    ].join('\n'),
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
