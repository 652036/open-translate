import test from 'node:test'
import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { decode, plainDocument } from '../../src/documents/plain'
import { asText, htmlExport, MAX_ROWS } from '../../src/documents/model'
import { bookDocument } from '../../src/documents/books'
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

// Lightweight XML DOM shim for running bookDocument() unit tests in Node.js without external deps.
function installXmlShim() {
  if (typeof globalThis.DOMParser !== 'undefined') return
  const decodeEntities = (s: string) =>
    s
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&')
  const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const escapeAttr = (s: string) => escapeXml(s).replace(/"/g, '&quot;')

  class XmlNode {
    nodeType: number
    ownerDocument: XmlDoc
    parentNode: XmlNode | null = null
    childNodes: XmlNode[] = []
    constructor(nodeType: number, ownerDocument: XmlDoc) {
      this.nodeType = nodeType
      this.ownerDocument = ownerDocument
    }
    get firstChild(): XmlNode | null {
      return this.childNodes[0] ?? null
    }
    get nextSibling(): XmlNode | null {
      if (!this.parentNode) return null
      const idx = this.parentNode.childNodes.indexOf(this)
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
    }
    appendChild(child: XmlNode) {
      if (child.parentNode) child.parentNode.removeChild(child)
      child.parentNode = this
      this.childNodes.push(child)
      return child
    }
    insertBefore(child: XmlNode, ref: XmlNode | null) {
      if (!ref) return this.appendChild(child)
      if (child.parentNode) child.parentNode.removeChild(child)
      const idx = this.childNodes.indexOf(ref)
      if (idx < 0) return this.appendChild(child)
      child.parentNode = this
      this.childNodes.splice(idx, 0, child)
      return child
    }
    removeChild(child: XmlNode) {
      const idx = this.childNodes.indexOf(child)
      if (idx >= 0) {
        this.childNodes.splice(idx, 1)
        child.parentNode = null
      }
      return child
    }
    get textContent(): string {
      return this.childNodes.map((c) => c.textContent).join('')
    }
    set textContent(value: string) {
      for (const c of this.childNodes) c.parentNode = null
      this.childNodes = []
      if (value) this.appendChild(new XmlText(value, this.ownerDocument))
    }
    cloneNode(deep = false): XmlNode {
      throw new Error(`cloneNode(${deep}) not implemented`)
    }
  }

  class XmlText extends XmlNode {
    data: string
    constructor(data: string, ownerDocument: XmlDoc) {
      super(3, ownerDocument)
      this.data = data
    }
    override get textContent() {
      return this.data
    }
    override set textContent(value: string) {
      this.data = value
    }
    override cloneNode() {
      return new XmlText(this.data, this.ownerDocument)
    }
  }

  class XmlElement extends XmlNode {
    nodeName: string
    localName: string
    prefix: string | null
    namespaceURI: string | null
    attrs: Array<{ name: string; value: string; ns: string | null }> = []
    constructor(ns: string | null, qname: string, ownerDocument: XmlDoc) {
      super(1, ownerDocument)
      this.namespaceURI = ns
      this.nodeName = qname
      const colon = qname.indexOf(':')
      this.prefix = colon >= 0 ? qname.slice(0, colon) : null
      this.localName = colon >= 0 ? qname.slice(colon + 1) : qname
    }
    get attributes() {
      return this.attrs
    }
    getAttribute(name: string) {
      return this.attrs.find((a) => a.name === name)?.value ?? null
    }
    hasAttribute(name: string) {
      return this.attrs.some((a) => a.name === name)
    }
    setAttribute(name: string, value: string) {
      const existing = this.attrs.find((a) => a.name === name)
      if (existing) existing.value = value
      else this.attrs.push({ name, value, ns: null })
    }
    setAttributeNS(ns: string | null, name: string, value: string) {
      const existing = this.attrs.find((a) => a.name === name)
      if (existing) {
        existing.value = value
        existing.ns = ns
      } else {
        this.attrs.push({ name, value, ns })
      }
    }
    matchesSelector(selector: string) {
      return selector
        .split(',')
        .map((s) => s.trim())
        .some((part) => {
          if (part.startsWith('.')) {
            const cls = this.getAttribute('class') ?? ''
            return cls.split(/\s+/).includes(part.slice(1))
          }
          if (part.startsWith('[') && part.endsWith(']')) {
            const inner = part.slice(1, -1)
            const [k, v] = inner.split('=')
            return v !== undefined ? this.getAttribute(k) === v : this.hasAttribute(k)
          }
          return this.localName.toLowerCase() === part.toLowerCase()
        })
    }
    closest(selector: string): XmlElement | null {
      let cur: XmlNode | null = this
      while (cur instanceof XmlElement) {
        if (cur.matchesSelector(selector)) return cur
        cur = cur.parentNode
      }
      return null
    }
    querySelectorAll(selector: string): XmlElement[] {
      const out: XmlElement[] = []
      const walk = (node: XmlNode) => {
        for (const c of node.childNodes) {
          if (c instanceof XmlElement) {
            if (c.matchesSelector(selector)) out.push(c)
            walk(c)
          }
        }
      }
      walk(this)
      return out
    }
    querySelector(selector: string): XmlElement | null {
      return this.querySelectorAll(selector)[0] ?? null
    }
    getElementsByTagNameNS(_ns: string, name: string): XmlElement[] {
      const out: XmlElement[] = []
      const walk = (node: XmlNode) => {
        for (const c of node.childNodes) {
          if (c instanceof XmlElement) {
            if (c.localName === name) out.push(c)
            walk(c)
          }
        }
      }
      walk(this)
      return out
    }
    override cloneNode(deep = false): XmlElement {
      const copy = new XmlElement(this.namespaceURI, this.nodeName, this.ownerDocument)
      copy.attrs = this.attrs.map((a) => ({ ...a }))
      if (deep) {
        for (const c of this.childNodes) copy.appendChild(c.cloneNode(true))
      }
      return copy
    }
  }

  class XmlDoc extends XmlNode {
    documentElement: XmlElement | null = null
    constructor() {
      super(9, null as unknown as XmlDoc)
      this.ownerDocument = this
    }
    createElementNS(ns: string | null, qname: string) {
      return new XmlElement(ns, qname, this)
    }
    createTextNode(data: string) {
      return new XmlText(data, this)
    }
    getElementsByTagName(name: string) {
      return this.documentElement ? this.documentElement.getElementsByTagNameNS('*', name) : []
    }
    getElementsByTagNameNS(ns: string, name: string) {
      if (!this.documentElement) return []
      const out: XmlElement[] = []
      if (this.documentElement.localName === name) out.push(this.documentElement)
      return [...out, ...this.documentElement.getElementsByTagNameNS(ns, name)]
    }
    querySelectorAll(selector: string) {
      return this.documentElement ? this.documentElement.querySelectorAll(selector) : []
    }
  }

  function parseXml(input: string): XmlDoc {
    const doc = new XmlDoc()
    const nsStack: Array<Record<string, string>> = [{ xml: 'http://www.w3.org/XML/1998/namespace' }]
    const elStack: XmlElement[] = []
    const tagRe = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<\/([^\s>]+)\s*>|<([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g
    for (const m of input.matchAll(tagRe)) {
      if (m[0].startsWith('<?') || m[0].startsWith('<!--')) continue
      if (m[1]) {
        elStack.pop()
        nsStack.pop()
      } else if (m[2]) {
        const qname = m[2]
        const rawAttrs = m[3] ?? ''
        const selfClosing = m[4] === '/'
        const nsMap = { ...nsStack.at(-1)! }
        const attrs: Array<{ name: string; value: string; ns: string | null }> = []
        for (const am of rawAttrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
          const name = am[1]
          const value = decodeEntities(am[2] ?? am[3] ?? '')
          if (name === 'xmlns') nsMap[''] = value
          else if (name.startsWith('xmlns:')) nsMap[name.slice(6)] = value
          attrs.push({ name, value, ns: null })
        }
        const colon = qname.indexOf(':')
        const prefix = colon >= 0 ? qname.slice(0, colon) : ''
        const ns = nsMap[prefix] ?? null
        const el = new XmlElement(ns, qname, doc)
        el.attrs = attrs
        const parent = elStack.at(-1)
        if (parent) parent.appendChild(el)
        else {
          doc.documentElement = el
          doc.appendChild(el)
        }
        if (!selfClosing) {
          elStack.push(el)
          nsStack.push(nsMap)
        }
      } else if (m[5] !== undefined) {
        const parent = elStack.at(-1)
        if (parent) parent.appendChild(new XmlText(decodeEntities(m[5]), doc))
      }
    }
    return doc
  }

  function serializeNode(node: XmlNode): string {
    if (node instanceof XmlText) return escapeXml(node.data)
    if (node instanceof XmlDoc) return node.documentElement ? serializeNode(node.documentElement) : ''
    if (node instanceof XmlElement) {
      const attrs = node.attrs.map((a) => ` ${a.name}="${escapeAttr(a.value)}"`).join('')
      if (!node.childNodes.length) return `<${node.nodeName}${attrs}/>`
      return `<${node.nodeName}${attrs}>${node.childNodes.map(serializeNode).join('')}</${node.nodeName}>`
    }
    return ''
  }

  ;(globalThis as unknown as Record<string, unknown>).DOMParser = class {
    parseFromString(str: string) {
      return parseXml(str)
    }
  }
  ;(globalThis as unknown as Record<string, unknown>).XMLSerializer = class {
    serializeToString(node: XmlNode) {
      return serializeNode(node)
    }
  }
}

function makeArchive(entries: Record<string, string>) {
  return zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)])))
}

function makeEpub(bodyHtml: string) {
  return makeArchive({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    'OEBPS/content.opf':
      '<package><manifest><item id="c1" href="chapter.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>',
    'OEBPS/chapter.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><body>${bodyHtml}</body></html>`,
  })
}

test('EPUB preserves inline code, math, links, emphasis, breaks, and hides raw markers via Row.display', () => {
  installXmlShim()
  const epub = makeEpub(
    '<p>Run <code>npm test</code> and press <kbd>Enter</kbd> or see <a href="ch2.xhtml"><strong>Chapter 2</strong></a>.</p>' +
      '<p>First line<br/>Second line with <span class="hl">highlight</span> and <span translate="no">KEEP</span>.</p>',
  )
  const doc = bookDocument(epub, 'epub')
  assert.equal(doc.rows.length, 2)
  // Code and kbd are opaque tokens, not raw text in source
  assert.ok(!doc.rows[0].source.includes('npm test'))
  assert.ok(!doc.rows[0].source.includes('Enter'))
  assert.match(doc.rows[0].source, /⟦\d+⟧/)
  // Break inserts spaces so words never fuse
  assert.ok(!doc.rows[1].source.includes('First lineSecond line'))
  assert.ok(!doc.rows[1].source.includes('KEEP'))

  // Row.display, asText(), and htmlExport() hide raw markers
  assert.equal(
    doc.rows[0].display?.(doc.rows[0].source),
    'Run npm test and press Enter or see Chapter 2.',
  )
  assert.equal(
    doc.rows[1].display?.(doc.rows[1].source),
    'First line\nSecond line with highlight and KEEP.',
  )
  const translated = [
    doc.rows[0].source
      .replace('Run', '运行')
      .replace('and press', '并按')
      .replace('or see', '或查看')
      .replace('Chapter 2', '第 2 章'),
    doc.rows[1].source
      .replace('First line', '第一行')
      .replace('Second line with', '第二行含')
      .replace('highlight', '高亮')
      .replace('and', '与'),
  ]
  const txt = asText(doc.rows, translated, 'dual').content as string
  assert.ok(!txt.includes('⟦'), txt)
  assert.ok(txt.includes('运行 npm test 并按 Enter 或查看 第 2 章。'.replace('。', '.')), txt)
  assert.ok(txt.includes('第一行\n第二行含 高亮 与 KEEP.'), txt)
  const html = htmlExport('Book', doc.rows, translated, 'dual', 'zh-CN').content
  assert.ok(!html.includes('⟦'), html)

  // Both only and dual exports preserve code, kbd, non-empty <a href>, <strong>, <br/>, styled <span>, translate="no"
  for (const mode of ['only', 'dual'] as const) {
    const out = doc.serialize(translated, mode, 'zh-CN')
    const xhtml = strFromU8(unzipSync(out.content as Uint8Array)['OEBPS/chapter.xhtml'])
    assert.ok(!xhtml.includes('⟦'), xhtml)
    assert.ok(xhtml.includes('<code>npm test</code>'), xhtml)
    assert.ok(xhtml.includes('<kbd>Enter</kbd>'), xhtml)
    assert.ok(xhtml.includes('<a href="ch2.xhtml"><strong>第 2 章</strong></a>'), xhtml)
    assert.ok(
      xhtml.includes(
        '第一行<br/>第二行含 <span class="hl">高亮</span> 与 <span translate="no">KEEP</span>.',
      ),
      xhtml,
    )
    if (mode === 'dual') {
      assert.ok(xhtml.includes('<span lang="zh-CN" dir="auto">运行 <code>npm test</code>'), xhtml)
      assert.ok(xhtml.includes('<a href="ch2.xhtml"><strong>Chapter 2</strong></a>'), xhtml)
    }
  }
})

test('DOCX merges adjacent identical runs, prevents bold bleed, and preserves hyperlinks, breaks, and xml:space', () => {
  installXmlShim()
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const xml =
    `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>` +
    // Fragmented identical runs should merge to 0 markers
    `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Hel</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>lo world</w:t></w:r></w:p>` +
    // Bold lead-in + plain body + line break + tab + hyperlink
    `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>` +
    `<w:r><w:rPr><w:b/></w:rPr><w:t>Note:</w:t></w:r>` +
    `<w:r><w:t xml:space="preserve"> First line</w:t><w:br/><w:t>Second</w:t><w:tab/><w:t>item </w:t></w:r>` +
    `<w:hyperlink r:id="rId1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>Click here</w:t></w:r></w:hyperlink>` +
    `</w:p></w:body></w:document>`

  const doc = bookDocument(makeArchive({ 'word/document.xml': xml }), 'docx')
  assert.equal(doc.rows.length, 2)
  // Row 0 merged identical italic runs -> no markers needed
  assert.equal(doc.rows[0].source, 'Hello world')
  // Row 1 has no fused words across <w:br/> or <w:tab/>
  assert.ok(!doc.rows[1].source.includes('First lineSecond'))
  assert.ok(!doc.rows[1].source.includes('Seconditem'))
  assert.equal(doc.rows[1].display?.(doc.rows[1].source), 'Note: First line\nSecond\titem Click here')

  const translated = [
    '你好世界',
    doc.rows[1].source
      .replace('Note:', '注意：')
      .replace('First line', '第一行')
      .replace('Second', '第二')
      .replace('item', '项')
      .replace('Click here', '点击这里'),
  ]

  for (const mode of ['only', 'dual'] as const) {
    const out = doc.serialize(translated, mode, 'zh-CN')
    const outXml = strFromU8(unzipSync(out.content as Uint8Array)['word/document.xml'])
    assert.ok(!outXml.includes('⟦'), outXml)
    // Italic rPr cloned onto translated run
    assert.ok(outXml.includes('<w:r><w:rPr><w:i/></w:rPr><w:t>你好世界</w:t></w:r>'), outXml)
    // Paragraph properties preserved
    assert.ok(outXml.includes('<w:pPr><w:jc w:val="left"/></w:pPr>'), outXml)
    // Bold lead-in confined to 注意：, not bleeding onto 第一行
    assert.ok(outXml.includes('<w:r><w:rPr><w:b/></w:rPr><w:t>注意：</w:t></w:r>'), outXml)
    assert.ok(outXml.includes('<w:r><w:t xml:space="preserve"> 第一行</w:t></w:r>'), outXml)
    // Line break and tab preserved
    assert.ok(outXml.includes('<w:br/>'), outXml)
    assert.ok(outXml.includes('<w:tab/>'), outXml)
    // Hyperlink target and label preserved
    assert.ok(
      outXml.includes(
        '<w:hyperlink r:id="rId1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>点击这里</w:t></w:r></w:hyperlink>',
      ),
      outXml,
    )
  }
})

test('PPTX clones <a:rPr>, preserves <a:br/> and <a:hlinkClick>, and inserts before <a:endParaRPr>', () => {
  installXmlShim()
  const p = 'http://schemas.openxmlformats.org/presentationml/2006/main'
  const a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
  const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const slide =
    `<p:sld xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:txBody>` +
    `<a:p><a:r><a:rPr lang="en-US" sz="2800" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Dark </a:t></a:r>` +
    `<a:r><a:rPr lang="en-US" sz="2800" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Title</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>` +
    `<a:p><a:r><a:rPr sz="1600"/><a:t>Line 1</a:t></a:r><a:br/><a:r><a:rPr sz="1600"/><a:t>See </a:t></a:r>` +
    `<a:r><a:rPr sz="1600"><a:hlinkClick r:id="rId2"/></a:rPr><a:t>docs</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>` +
    `</p:txBody></p:sld>`

  const doc = bookDocument(makeArchive({ 'ppt/slides/slide1.xml': slide }), 'pptx')
  assert.equal(doc.rows.length, 2)
  // Merged identical white 28pt runs -> 0 markers
  assert.equal(doc.rows[0].source, 'Dark Title')
  assert.equal(doc.rows[1].display?.(doc.rows[1].source), 'Line 1\nSee docs')

  const translated = [
    '深色标题',
    doc.rows[1].source.replace('Line 1', '第一行').replace('See', '查看').replace('docs', '文档'),
  ]

  for (const mode of ['only', 'dual'] as const) {
    const out = doc.serialize(translated, mode, 'zh-CN')
    const outXml = strFromU8(unzipSync(out.content as Uint8Array)['ppt/slides/slide1.xml'])
    assert.ok(!outXml.includes('⟦'), outXml)
    assert.ok(
      outXml.includes(
        '<a:r><a:rPr lang="en-US" sz="2800" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>深色标题</a:t></a:r><a:endParaRPr lang="en-US"/>',
      ),
      outXml,
    )
    assert.ok(
      outXml.includes(
        '<a:r><a:rPr sz="1600"><a:hlinkClick r:id="rId2"/></a:rPr><a:t>文档</a:t></a:r><a:endParaRPr lang="en-US"/>',
      ),
      outXml,
    )
    // Ensure non-link translated run did not inherit hlinkClick
    assert.ok(
      outXml.includes(
        '<a:r><a:rPr sz="1600"/><a:t>第一行</a:t></a:r><a:br/><a:r><a:rPr sz="1600"/><a:t>查看 </a:t></a:r>',
      ),
      outXml,
    )
  }
})

test('Marker cap and dropped/corrupted markers fall back cleanly to dominant run style', () => {
  installXmlShim()
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  // 25 differently sized runs (> 40 markers) plus a long dominant bold run
  const manyRuns =
    '<w:r><w:rPr><w:b/></w:rPr><w:t>Dominant bold text spanning many characters </w:t></w:r>' +
    Array.from(
      { length: 25 },
      (_, i) => `<w:r><w:rPr><w:sz w:val="${20 + i}"/></w:rPr><w:t>w${i} </w:t></w:r>`,
    ).join('')
  const simpleStyled =
    '<w:r><w:rPr><w:i/></w:rPr><w:t>Mostly italic sentence </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>'
  const xml = `<w:document xmlns:w="${w}"><w:body><w:p>${manyRuns}</w:p><w:p>${simpleStyled}</w:p></w:body></w:document>`

  const doc = bookDocument(makeArchive({ 'word/document.xml': xml }), 'docx')
  // Paragraph 0 exceeded 40-marker cap -> plain extraction with 0 markers
  assert.ok(!doc.rows[0].source.includes('⟦'), doc.rows[0].source)
  // Paragraph 1 has markers, but provider drops them -> clean fallback to dominant italic style
  assert.ok(doc.rows[1].source.includes('⟦0⟧'), doc.rows[1].source)

  const out = doc.serialize(['全部译文内容', '丢失标记的译文 ⟦0⟧ 粗体'], 'only', 'zh-CN')
  const outXml = strFromU8(unzipSync(out.content as Uint8Array)['word/document.xml'])
  assert.ok(!outXml.includes('⟦'), outXml)
  assert.ok(outXml.includes('<w:r><w:rPr><w:b/></w:rPr><w:t>全部译文内容</w:t></w:r>'), outXml)
  assert.ok(
    outXml.includes(
      '<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">丢失标记的译文  粗体</w:t></w:r>',
    ),
    outXml,
  )
})

test('XLSX extraction and dual-mode newline insertion remain unchanged', () => {
  installXmlShim()
  const xml =
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Product name</t></si></sst>'
  const doc = bookDocument(makeArchive({ 'xl/sharedStrings.xml': xml }), 'xlsx')
  assert.equal(doc.rows.length, 1)
  assert.equal(doc.rows[0].source, 'Product name')
  assert.equal(doc.rows[0].display, undefined)
  const dual = strFromU8(
    unzipSync(doc.serialize(['产品名称'], 'dual', 'zh-CN').content as Uint8Array)[
      'xl/sharedStrings.xml'
    ],
  )
  assert.ok(dual.includes('<t>Product name\n产品名称</t>'), dual)
  const only = strFromU8(
    unzipSync(doc.serialize(['产品名称'], 'only', 'zh-CN').content as Uint8Array)[
      'xl/sharedStrings.xml'
    ],
  )
  assert.ok(only.includes('<t>产品名称</t>'), only)
})
