import test from 'node:test'
import assert from 'node:assert/strict'
import { decode, plainDocument } from '../../src/documents/plain'
import { htmlExport, MAX_ROWS } from '../../src/documents/model'
import { pdfParagraphs, pdfRows } from '../../src/documents/pdf'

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
})
