import { describe, test, afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { installDOMFake } from './helpers/dom'
import { installChromeFake } from './helpers/chrome'
import { bookDocument } from '../../src/documents/books'
import { fileType, parseFile, transferredFile } from '../../src/documents/index'
import { checkRows, MAX_BYTES, MAX_ROWS } from '../../src/documents/model'

const originalFetch = globalThis.fetch

function makeZip(entries: Record<string, string>) {
  const input: Record<string, Uint8Array> = {}
  for (const [name, content] of Object.entries(entries)) input[name] = strToU8(content)
  return zipSync(input)
}

function makeEpub(
  chapterXhtml: string,
  extra: Record<string, string> = {},
  chapterHref = 'chapter 1.xhtml',
) {
  const chapterKey = 'OEBPS/' + chapterHref
  const encodedHref = encodeURI(chapterHref)
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
    'OEBPS/content.opf': `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="ch1" href="${encodedHref}" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`,
    [chapterKey]: chapterXhtml,
    ...extra,
  })
}

describe('books, documents index, and checkRows', async () => {
  let dom: ReturnType<typeof installDOMFake> | undefined
  let chromeEnv: ReturnType<typeof installChromeFake> | undefined

  beforeEach(() => {
    dom = installDOMFake()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    chromeEnv?.restore()
    chromeEnv = undefined
    dom?.restore()
    dom = undefined
  })

  test('bookDocument parses EPUB with standard named entities, preserves XXE guard, and rejects URL-encoded DRM', async () => {
    const xhtml = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body>
    <p>Caf&eacute;&nbsp;&mdash; &ldquo;hello&hellip;&rdquo; &copy; 2026</p>
    <nav><p>Skip navigation</p></nav>
  </body>
</html>`
    const model = await bookDocument(makeEpub(xhtml), 'epub')
    assert.equal(model.rows.length, 1)
    assert.equal(model.rows[0].source, 'Café — “hello…” © 2026')

    // Dual and only serialization roundtrip
    const dual = await model.serialize(['咖啡馆 —— “你好……” © 2026'], 'dual', 'zh-CN')
    const unzippedDual = unzipSync(dual.content as Uint8Array)
    const serializedChapter = strFromU8(unzippedDual['OEBPS/chapter 1.xhtml'])
    assert.match(serializedChapter, /lang="zh-CN"/)
    assert.match(serializedChapter, /咖啡馆/)

    const only = await model.serialize(['仅译文'], 'only', 'zh-CN')
    const unzippedOnly = unzipSync(only.content as Uint8Array)
    const onlyChapter = strFromU8(unzippedOnly['OEBPS/chapter 1.xhtml'])
    assert.match(onlyChapter, /仅译文/)
    assert.doesNotMatch(onlyChapter, /Café/)

    // XXE <!ENTITY guard remains enforced
    const xxeEpub = makeEpub(
      `<?xml version="1.0"?><!DOCTYPE html [<!ENTITY xxe "secret">]><html xmlns="http://www.w3.org/1999/xhtml"><body><p>&xxe;</p></body></html>`,
    )
    await assert.rejects(() => bookDocument(xxeEpub, 'epub'), /invalid/)

    // URL-encoded CipherReference URI in encryption.xml rejects encrypted chapter
    const encryptedEpub = makeEpub(xhtml, {
      'META-INF/encryption.xml': `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:CipherData>
      <enc:CipherReference URI="OEBPS/chapter%201.xhtml"/>
    </enc:CipherData>
  </enc:EncryptedData>
</encryption>`,
    })
    await assert.rejects(() => bookDocument(encryptedEpub, 'epub'), /encrypted/)
  })

  test('bookDocument retains outer DOCX paragraph text alongside nested text boxes', async () => {
    const docx = makeZip({
      'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>Outer paragraph text</w:t></w:r>
      <w:r>
        <w:drawing>
          <w:txbxContent>
            <w:p><w:r><w:t>Nested text box content</w:t></w:r></w:p>
          </w:txbxContent>
        </w:drawing>
      </w:r>
    </w:p>
  </w:body>
</w:document>`,
    })
    const model = await bookDocument(docx, 'docx')
    assert.deepEqual(
      model.rows.map((r) => r.source),
      ['Outer paragraph text', 'Nested text box content'],
    )

    const out = await model.serialize(['外层段落文本', '嵌套文本框内容'], 'only', 'zh-CN')
    const updatedXml = strFromU8(unzipSync(out.content as Uint8Array)['word/document.xml'])
    assert.match(updatedXml, /外层段落文本/)
    assert.match(updatedXml, /嵌套文本框内容/)
    assert.doesNotMatch(updatedXml, /Outer paragraph text/)
    assert.doesNotMatch(updatedXml, /Nested text box content/)
  })

  test('bookDocument handles PPTX, XLSX, and rejects unsafe ZIP entries and macros', async () => {
    const pptx = makeZip({
      'ppt/slides/slide1.xml': `<?xml version="1.0"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:p><a:r><a:t>Slide title</a:t></a:r><a:endParaRPr/></a:p>
</p:sld>`,
    })
    const pptxModel = await bookDocument(pptx, 'pptx')
    assert.deepEqual(
      pptxModel.rows.map((r) => r.source),
      ['Slide title'],
    )
    const pptxDual = strFromU8(
      unzipSync((await pptxModel.serialize(['幻灯片标题'], 'dual', 'zh-CN')).content as Uint8Array)[
        'ppt/slides/slide1.xml'
      ],
    )
    assert.match(pptxDual, /Slide title/)
    assert.match(pptxDual, /幻灯片标题/)

    const xlsx = makeZip({
      'xl/sharedStrings.xml': `<?xml version="1.0"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Quarterly report</t></si>
</sst>`,
    })
    const xlsxModel = await bookDocument(xlsx, 'xlsx')
    assert.deepEqual(
      xlsxModel.rows.map((r) => r.source),
      ['Quarterly report'],
    )
    const xlsxDual = strFromU8(
      unzipSync((await xlsxModel.serialize(['季度报告'], 'dual', 'zh-CN')).content as Uint8Array)[
        'xl/sharedStrings.xml'
      ],
    )
    assert.match(xlsxDual, /Quarterly report\n季度报告/)

    // Reject path traversal and VBA macros
    await assert.rejects(() => bookDocument(makeZip({ '../evil.xml': '<x/>' }), 'docx'), /invalid/)
    await assert.rejects(
      () =>
        bookDocument(
          makeZip({
            'word/document.xml':
              '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
            'word/vbaProject.bin': 'macro',
          }),
          'docx',
        ),
      /invalid/,
    )
  })

  test('bookDocument yields cooperatively and cancels mid-parse and mid-export on 5ms timer', async () => {
    const chapterCount = 60
    const bodyParagraphs = Array.from(
      { length: 25 },
      (_, i) => `<p>Chapter paragraph number ${i + 1} with sample translatable text.</p>`,
    ).join('\n')
    const entries: Record<string, string> = {
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
    }
    const manifestItems: string[] = []
    const spineItems: string[] = []
    for (let i = 1; i <= chapterCount; i++) {
      const id = `ch${i}`
      const href = `ch${i}.xhtml`
      manifestItems.push(`<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`)
      spineItems.push(`<itemref idref="${id}"/>`)
      entries[`OEBPS/${href}`] = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body>${bodyParagraphs}</body></html>`
    }
    entries['OEBPS/content.opf'] = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>${manifestItems.join('')}</manifest>
  <spine>${spineItems.join('')}</spine>
</package>`
    const largeEpub = makeZip(entries)

    // Mid-parse cancellation
    const origParse = DOMParser.prototype.parseFromString
    let parseCalls = 0
    DOMParser.prototype.parseFromString = function (...args) {
      parseCalls++
      return origParse.apply(this, args)
    }
    const parseController = new AbortController()
    const parseTimer = setTimeout(() => parseController.abort(), 5)
    try {
      await assert.rejects(() => bookDocument(largeEpub, 'epub', parseController.signal), /cancelled/)
    } finally {
      clearTimeout(parseTimer)
      DOMParser.prototype.parseFromString = origParse
    }
    // 2 metadata XML files (container.xml + content.opf) + chapters parsed before abort
    assert.ok(
      parseCalls < chapterCount + 2,
      `expected parse to abort before all chapters, got ${parseCalls} parse calls`,
    )

    // Parse cleanly, then test mid-export cancellation
    const model = await bookDocument(largeEpub, 'epub')
    assert.equal(model.rows.length, chapterCount * 25)

    let exportParseCalls = 0
    DOMParser.prototype.parseFromString = function (...args) {
      exportParseCalls++
      return origParse.apply(this, args)
    }
    const exportController = new AbortController()
    const exportTimer = setTimeout(() => exportController.abort(), 5)
    try {
      const translations = model.rows.map((_, i) => `译文段落 ${i + 1}`)
      await assert.rejects(
        async () => await model.serialize(translations, 'dual', 'zh-CN', exportController.signal),
        /cancelled/,
      )
    } finally {
      clearTimeout(exportTimer)
      DOMParser.prototype.parseFromString = origParse
    }
    assert.ok(
      exportParseCalls < chapterCount,
      `expected export to abort during XML serialization, got ${exportParseCalls} parse calls`,
    )
    model.dispose?.()
  })

  test('bookDocument resolves EPUB paths with literal %, #, and ? characters safely', async () => {
    const chapter = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Special path content</p></body></html>`

    // Literal % in item@href
    const percentEpub = makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
      'OEBPS/content.opf': `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="ch1" href="chapter_100%_final.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`,
      'OEBPS/chapter_100%_final.xhtml': chapter,
    })
    const percentModel = await bookDocument(percentEpub, 'epub')
    assert.deepEqual(
      percentModel.rows.map((r) => r.source),
      ['Special path content'],
    )
    const percentOut = await percentModel.serialize(['特殊路径内容'], 'only', 'zh-CN')
    assert.match(
      strFromU8(unzipSync(percentOut.content as Uint8Array)['OEBPS/chapter_100%_final.xhtml']),
      /特殊路径内容/,
    )

    // Literal # in rootfile@full-path (and combined with literal % in item@href)
    const hashEpub = makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS#1/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
      'OEBPS#1/content.opf': `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="ch1" href="chapter_100%_final.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`,
      'OEBPS#1/chapter_100%_final.xhtml': chapter,
    })
    const hashModel = await bookDocument(hashEpub, 'epub')
    assert.deepEqual(
      hashModel.rows.map((r) => r.source),
      ['Special path content'],
    )
    const hashOut = await hashModel.serialize(['井号路径内容'], 'only', 'zh-CN')
    assert.match(
      strFromU8(unzipSync(hashOut.content as Uint8Array)['OEBPS#1/chapter_100%_final.xhtml']),
      /井号路径内容/,
    )

    // Literal ? in rootfile@full-path
    const queryEpub = makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS?v=1/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
      'OEBPS?v=1/content.opf': `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`,
      'OEBPS?v=1/ch1.xhtml': chapter,
    })
    const queryModel = await bookDocument(queryEpub, 'epub')
    assert.deepEqual(
      queryModel.rows.map((r) => r.source),
      ['Special path content'],
    )
    const queryOut = await queryModel.serialize(['问号路径内容'], 'only', 'zh-CN')
    assert.match(
      strFromU8(unzipSync(queryOut.content as Uint8Array)['OEBPS?v=1/ch1.xhtml']),
      /问号路径内容/,
    )
  })

  test('bookDocument bypasses XHTML entity expansion for OOXML while enforcing XXE guard', async () => {
    const docxWithHtmlEntity = makeZip({
      'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>Caf&eacute;</w:t></w:r></w:p></w:body>
</w:document>`,
    })
    await assert.rejects(() => bookDocument(docxWithHtmlEntity, 'docx'), /invalid/)

    const pptxWithHtmlEntity = makeZip({
      'ppt/slides/slide1.xml': `<?xml version="1.0"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:p><a:r><a:t>Caf&eacute;</a:t></a:r></a:p>
</p:sld>`,
    })
    await assert.rejects(() => bookDocument(pptxWithHtmlEntity, 'pptx'), /invalid/)

    const xlsxWithHtmlEntity = makeZip({
      'xl/sharedStrings.xml': `<?xml version="1.0"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Caf&eacute;</t></si>
</sst>`,
    })
    await assert.rejects(() => bookDocument(xlsxWithHtmlEntity, 'xlsx'), /invalid/)

    // Escaped literal entity text in OOXML is preserved verbatim
    const docxEscaped = makeZip({
      'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>Literal &amp;eacute; text</w:t></w:r></w:p></w:body>
</w:document>`,
    })
    const escapedModel = await bookDocument(docxEscaped, 'docx')
    assert.deepEqual(
      escapedModel.rows.map((r) => r.source),
      ['Literal &eacute; text'],
    )

    // XXE <!ENTITY guard remains enforced for DOCX, PPTX, and XLSX
    const docxXxe = makeZip({
      'word/document.xml': `<?xml version="1.0"?><!DOCTYPE doc [<!ENTITY xxe "secret">]>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body>
</w:document>`,
    })
    await assert.rejects(() => bookDocument(docxXxe, 'docx'), /invalid/)

    const pptxXxe = makeZip({
      'ppt/slides/slide1.xml': `<?xml version="1.0"?><!DOCTYPE sld [<!ENTITY xxe "secret">]>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:p><a:r><a:t>&xxe;</a:t></a:r></a:p>
</p:sld>`,
    })
    await assert.rejects(() => bookDocument(pptxXxe, 'pptx'), /invalid/)

    const xlsxXxe = makeZip({
      'xl/sharedStrings.xml': `<?xml version="1.0"?><!DOCTYPE sst [<!ENTITY xxe "secret">]>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>&xxe;</t></si>
</sst>`,
    })
    await assert.rejects(() => bookDocument(xlsxXxe, 'xlsx'), /invalid/)
  })

  test('bookDocument dispose() is defined, idempotent, and rejects subsequent serialize() calls', async () => {
    const model = await bookDocument(
      makeEpub(
        `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello world</p></body></html>`,
      ),
      'epub',
    )
    assert.equal(typeof model.dispose, 'function')
    model.dispose!()
    // Idempotent second call
    assert.doesNotThrow(() => model.dispose!())
    await assert.rejects(async () => await model.serialize(['你好世界'], 'only', 'zh-CN'), /cancelled/)
  })

  test('EPUB adapter strips ruby readings on extraction, cleans them in only mode, and preserves them in dual mode', async () => {
    const xhtml = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body>
    <p><ruby>東京<rp>(</rp><rt>とうきょう</rt><rp>)</rp></ruby>に<ruby>行<rp>(</rp><rt>い</rt><rp>)</rp></ruby>く。</p>
    <p><ruby>漢字<rt>かんじ</rt></ruby>の<ruby>読<rt>よ</rt></ruby>み<ruby>方<rt>かた</rt></ruby>。</p>
    <p><ruby><rb>東京</rb><rtc><rt>とうきょう</rt></rtc></ruby>タワー</p>
  </body>
</html>`
    const model = await bookDocument(makeEpub(xhtml), 'epub')
    assert.deepEqual(
      model.rows.map((r) => r.source),
      ['東京に行く。', '漢字の読み方。', '東京タワー'],
    )

    const translations = ['Going to Tokyo.', 'How to read kanji.', 'Tokyo Tower']
    const dualOut = await model.serialize(translations, 'dual', 'en')
    const dualChapter = strFromU8(unzipSync(dualOut.content as Uint8Array)['OEBPS/chapter 1.xhtml'])
    assert.match(dualChapter, /<ruby>東京<rp>\(<\/rp><rt>とうきょう<\/rt><rp>\)<\/rp><\/ruby>/)
    assert.match(dualChapter, /<ruby>漢字<rt>かんじ<\/rt><\/ruby>/)
    assert.match(dualChapter, /<rtc><rt>とうきょう<\/rt><\/rtc>/)
    assert.match(dualChapter, /<span lang="en" dir="auto">Going to Tokyo\.<\/span>/)
    assert.match(dualChapter, /<span lang="en" dir="auto">How to read kanji\.<\/span>/)

    const onlyOut = await model.serialize(translations, 'only', 'en')
    const onlyChapter = strFromU8(unzipSync(onlyOut.content as Uint8Array)['OEBPS/chapter 1.xhtml'])
    assert.match(onlyChapter, /Going to Tokyo\./)
    assert.match(onlyChapter, /How to read kanji\./)
    assert.match(onlyChapter, /Tokyo Tower/)
    assert.doesNotMatch(onlyChapter, /とうきょう|かんじ|<rt>|<rp>|<rtc>|<ruby>/)
  })

  test('EPUB adapter extracts parent list items, nested lists, and Calibre-style div paragraphs', async () => {
    const xhtml = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body>
    <div class="chapter">
      <div>Calibre standalone paragraph</div>
      <ul>
        <li><ruby>親<rt>おや</rt></ruby>項目
          <ul>
            <li><ruby>子<rt>こ</rt></ruby>項目</li>
          </ul>
        </li>
      </ul>
    </div>
  </body>
</html>`
    const model = await bookDocument(makeEpub(xhtml), 'epub')
    assert.deepEqual(
      model.rows.map((r) => r.source),
      ['Calibre standalone paragraph', '親項目', '子項目'],
    )

    const translations = ['Calibre 独立段落', 'Parent item', 'Child item']
    const dualOut = await model.serialize(translations, 'dual', 'en')
    const dualChapter = strFromU8(unzipSync(dualOut.content as Uint8Array)['OEBPS/chapter 1.xhtml'])
    const parentSpanIdx = dualChapter.indexOf('<span lang="en" dir="auto">Parent item</span>')
    const nestedUlIdx = dualChapter.indexOf('<ul>', dualChapter.indexOf('<li>'))
    assert.ok(parentSpanIdx > 0, 'parent translation span should exist')
    assert.ok(nestedUlIdx > parentSpanIdx, 'parent translation should appear before nested <ul>')
    assert.match(dualChapter, /<span lang="en" dir="auto">Child item<\/span>/)
    assert.match(dualChapter, /<span lang="en" dir="auto">Calibre 独立段落<\/span>/)

    const onlyOut = await model.serialize(translations, 'only', 'en')
    const onlyChapter = strFromU8(unzipSync(onlyOut.content as Uint8Array)['OEBPS/chapter 1.xhtml'])
    assert.match(onlyChapter, /Calibre 独立段落/)
    assert.match(onlyChapter, /Parent item/)
    assert.match(onlyChapter, /Child item/)
    assert.doesNotMatch(onlyChapter, /おや|こ|<rt>|<ruby>/)
  })

  test('XLSX adapter excludes rPh phonetic runs, writes dual text into visible t nodes, and strips phonetics in only mode', async () => {
    const xlsx = makeZip({
      'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si>
    <t>東京本社</t>
    <rPh sb="0" eb="2"><t>トウキョウ</t></rPh>
    <rPh sb="2" eb="4"><t>ホンシャ</t></rPh>
    <phoneticPr fontId="1"/>
  </si>
  <si>
    <r><rPr><b/></rPr><t>大阪</t></r>
    <r><t>支店</t></r>
    <rPh sb="0" eb="4"><t>オオサカシテン</t></rPh>
    <phoneticPr fontId="1"/>
  </si>
</sst>`,
      'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr">
        <is>
          <t>東京本社</t>
          <rPh sb="0" eb="4"><t>トウキョウホンシャ</t></rPh>
          <phoneticPr fontId="1"/>
        </is>
      </c>
    </row>
  </sheetData>
</worksheet>`,
    })

    const model = await bookDocument(xlsx, 'xlsx')
    assert.deepEqual(
      model.rows.map((r) => r.source),
      ['東京本社', '大阪支店', '東京本社'],
    )

    const translations = ['Tokyo Headquarters', 'Osaka Branch', 'Tokyo Headquarters']
    const dualZip = unzipSync((await model.serialize(translations, 'dual', 'en')).content as Uint8Array)
    const dualShared = strFromU8(dualZip['xl/sharedStrings.xml'])
    const dualSheet = strFromU8(dualZip['xl/worksheets/sheet1.xml'])
    assert.match(dualShared, /<t xml:space="preserve">東京本社\nTokyo Headquarters<\/t>/)
    assert.match(dualShared, /<r><t xml:space="preserve">支店\nOsaka Branch<\/t><\/r>/)
    assert.match(dualShared, /<rPh sb="2" eb="4"><t>ホンシャ<\/t><\/rPh>/)
    assert.doesNotMatch(dualShared, /<rPh[^>]*><t>[^<]*Tokyo Headquarters/)
    assert.match(dualSheet, /<t xml:space="preserve">東京本社\nTokyo Headquarters<\/t>/)
    assert.doesNotMatch(dualSheet, /<rPh[^>]*><t>[^<]*Tokyo Headquarters/)

    const onlyZip = unzipSync((await model.serialize(translations, 'only', 'en')).content as Uint8Array)
    const onlyShared = strFromU8(onlyZip['xl/sharedStrings.xml'])
    const onlySheet = strFromU8(onlyZip['xl/worksheets/sheet1.xml'])
    assert.match(onlyShared, /<t>Tokyo Headquarters<\/t>/)
    assert.match(onlyShared, /<t>Osaka Branch<\/t>/)
    assert.doesNotMatch(onlyShared, /<rPh|<phoneticPr|トウキョウ|オオサカ/)
    assert.match(onlySheet, /<t>Tokyo Headquarters<\/t>/)
    assert.doesNotMatch(onlySheet, /<rPh|<phoneticPr|トウキョウ/)
  })

  test('PPTX adapter sorts slides numerically and keeps speaker notes private', async () => {
    const pptx = makeZip({
      'ppt/notesSlides/notesSlide2.xml': `<?xml version="1.0"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:p><a:r><a:t>Second speaker note</a:t></a:r><a:endParaRPr/></a:p>
</p:notes>`,
      'ppt/slides/slide10.xml': `<?xml version="1.0"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:p><a:r><a:t>Tenth slide</a:t></a:r><a:endParaRPr/></a:p>
</p:sld>`,
      'ppt/slides/slide2.xml': `<?xml version="1.0"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:p><a:r><a:t>Second slide</a:t></a:r><a:endParaRPr/></a:p>
</p:sld>`,
      'ppt/notesSlides/notesSlide10.xml': `<?xml version="1.0"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:p><a:r><a:t>Tenth speaker note</a:t></a:r><a:endParaRPr/></a:p>
</p:notes>`,
    })

    const model = await bookDocument(pptx, 'pptx')
    assert.deepEqual(
      model.rows.map((r) => r.source),
      ['Second slide', 'Tenth slide'],
    )

    const original = unzipSync(pptx)
    for (const mode of ['dual', 'only'] as const) {
      const out = unzipSync(
        (await model.serialize(['第二页', '第十页'], mode, 'zh-CN')).content as Uint8Array,
      )
      assert.match(strFromU8(out['ppt/slides/slide2.xml']), /第二页/)
      assert.match(strFromU8(out['ppt/slides/slide10.xml']), /第十页/)
      for (const path of ['ppt/notesSlides/notesSlide2.xml', 'ppt/notesSlides/notesSlide10.xml']) {
        assert.deepEqual(out[path], original[path])
      }
    }
  })

  test('checkRows enforces empty, MAX_ROWS, per-row length, and total character limits', () => {
    assert.throws(() => checkRows([]), /noText/)
    assert.throws(
      () => checkRows(Array.from({ length: MAX_ROWS + 1 }, () => ({ source: 'a' }))),
      /large/,
    )
    assert.throws(() => checkRows([{ source: 'x'.repeat(30001) }]), /large/)
    // 70 rows * 29000 chars = 2,030,000 > 2,000,000 total character limit
    assert.throws(
      () => checkRows(Array.from({ length: 70 }, () => ({ source: 'x'.repeat(29000) }))),
      /large/,
    )
    assert.doesNotThrow(() => checkRows([{ source: 'Valid text' }]))
  })

  test('parseFile and transferredFile validate limits, permissions, streaming bounds, and MIME types', async () => {
    assert.equal(fileType('Archive.Report.DOCX'), 'docx')

    const controller = new AbortController()
    const noop = () => {}

    // Empty and unsupported files throw invalid
    await assert.rejects(
      () => parseFile(new File([], 'empty.txt'), 'eng', noop, controller.signal),
      /invalid/,
    )
    await assert.rejects(
      () => parseFile(new File(['hi'], 'script.exe'), 'eng', noop, controller.signal),
      /invalid/,
    )

    // Oversized file throws large
    const huge = { name: 'big.txt', size: MAX_BYTES + 1 } as File
    await assert.rejects(() => parseFile(huge, 'eng', noop, controller.signal), /large/)

    // Valid plain text file parses cleanly
    const parsed = await parseFile(new File(['Hello world'], 'note.txt'), 'eng', noop, controller.signal)
    assert.deepEqual(
      parsed.rows.map((r) => r.source),
      ['Hello world'],
    )

    // transferredFile decodes inline base64 data URL
    const inline = await transferredFile({
      kind: 'image',
      name: 'shot.png',
      data: 'data:image/png;base64,' + Buffer.from('PNGDATA').toString('base64'),
    })
    assert.equal(inline.name, 'shot.png')
    assert.equal(inline.type, 'image/png')
    assert.equal(await inline.text(), 'PNGDATA')

    // Rejects non-HTTP and credentialed URLs
    await assert.rejects(
      () => transferredFile({ kind: 'pdf', name: 'a.pdf', url: 'file:///etc/passwd' }),
      /invalid/,
    )
    await assert.rejects(
      () => transferredFile({ kind: 'pdf', name: 'a.pdf', url: 'https://user:pass@example.com/a.pdf' }),
      /invalid/,
    )

    chromeEnv = installChromeFake()
    // Denied permission throws permission
    chromeEnv.setAllowPermissionRequest(false)
    await assert.rejects(
      () => transferredFile({ kind: 'pdf', name: 'a.pdf', url: 'https://example.com/a.pdf' }),
      /permission/,
    )

    // Allowed permission + MIME validation + Content-Length check + streaming check
    chromeEnv.setAllowPermissionRequest(true)
    globalThis.fetch = (async () =>
      new Response('not an image', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch
    await assert.rejects(
      () => transferredFile({ kind: 'image', name: 'img.png', url: 'https://example.com/img.png' }),
      /invalid/,
    )

    globalThis.fetch = (async () =>
      new Response('tiny', {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(MAX_BYTES + 10) },
      })) as typeof fetch
    await assert.rejects(
      () => transferredFile({ kind: 'image', name: 'img.png', url: 'https://example.com/img.png' }),
      /large/,
    )

    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })) as typeof fetch
    const downloaded = await transferredFile({
      kind: 'image',
      name: 'img.png',
      url: 'https://example.com/img.png',
    })
    assert.equal(downloaded.size, 4)
    assert.equal(downloaded.type, 'image/png')
  })

  test('EPUB adapter parses nav.xhtml and toc.ncx chapter titles and falls back when unmatched', async () => {
    const ch1 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch1</title></head><body><p>First chapter text.</p></body></html>`
    const ch2 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Second chapter text.</p></body></html>`

    // EPUB 3 nav.xhtml
    const epub3 = makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
      'OEBPS/content.opf': `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`,
      'OEBPS/nav.xhtml': `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <body>
    <nav epub:type="toc">
      <ol>
        <li><a href="text/ch1.xhtml#top">Prologue: The Dawn</a></li>
      </ol>
    </nav>
  </body>
</html>`,
      'OEBPS/text/ch1.xhtml': ch1,
      'OEBPS/text/ch2.xhtml': ch2,
    })

    const model3 = await bookDocument(epub3, 'epub')
    assert.equal(model3.rows.length, 2)
    assert.equal(model3.rows[0].section, 1)
    assert.equal(model3.rows[0].sectionTitle, 'Prologue: The Dawn')
    assert.equal(model3.rows[1].section, 2)
    assert.equal(model3.rows[1].sectionTitle, undefined)

    // EPUB 2 toc.ncx
    const epub2 = makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
      'OEBPS/content.opf': `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`,
      'OEBPS/toc.ncx': `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np-1" playOrder="1">
      <navLabel><text>Chapter One: Departure</text></navLabel>
      <content src="ch1.xhtml#start"/>
    </navPoint>
    <navPoint id="np-2" playOrder="2">
      <navLabel><text>Chapter Two: Arrival</text></navLabel>
      <content src="ch2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`,
      'OEBPS/ch1.xhtml': ch1,
      'OEBPS/ch2.xhtml': ch2,
    })

    const model2 = await bookDocument(epub2, 'epub')
    assert.equal(model2.rows[0].sectionTitle, 'Chapter One: Departure')
    assert.equal(model2.rows[1].sectionTitle, 'Chapter Two: Arrival')
  })

  test('EPUB bilingual export supports subtle/accent CSS presets and translation-first ordering in valid XHTML', async () => {
    const xhtml = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body>
    <p>Original sentence.</p>
  </body>
</html>`
    const model = await bookDocument(makeEpub(xhtml), 'epub')

    // Subtle + translation-first (also creates <head> when missing)
    const subtleOut = await model.serialize(['译文句子。'], 'dual', 'zh-CN', undefined, {
      bilingual: { order: 'translation-first', epubStyle: 'subtle' },
    })
    const subtleXml = strFromU8(unzipSync(subtleOut.content as Uint8Array)['OEBPS/chapter 1.xhtml'])
    const parsedSubtle = new DOMParser().parseFromString(subtleXml, 'application/xml')
    assert.equal(parsedSubtle.getElementsByTagName('parsererror').length, 0)
    const stylesSubtle = parsedSubtle.getElementsByTagNameNS('*', 'style')
    assert.equal(stylesSubtle.length, 1)
    assert.match(stylesSubtle[0].textContent ?? '', /\.ot-bilingual-translation/)
    assert.match(stylesSubtle[0].textContent ?? '', /opacity:0\.82/)
    assert.ok(subtleXml.indexOf('译文句子。') < subtleXml.indexOf('Original sentence.'))
    assert.match(subtleXml, /class="ot-bilingual-translation"/)

    // Accent + source-first
    const accentOut = await model.serialize(['译文句子。'], 'dual', 'zh-CN', undefined, {
      bilingual: { order: 'source-first', epubStyle: 'accent' },
    })
    const accentXml = strFromU8(unzipSync(accentOut.content as Uint8Array)['OEBPS/chapter 1.xhtml'])
    const parsedAccent = new DOMParser().parseFromString(accentXml, 'application/xml')
    assert.equal(parsedAccent.getElementsByTagName('parsererror').length, 0)
    assert.match(accentXml, /border-left:2px solid #0d7a68/)
    assert.ok(accentXml.indexOf('Original sentence.') < accentXml.indexOf('译文句子。'))

    // Only mode never injects bilingual stylesheet
    const onlyOut = await model.serialize(['译文句子。'], 'only', 'zh-CN', undefined, {
      bilingual: { order: 'translation-first', epubStyle: 'accent' },
    })
    const onlyXml = strFromU8(unzipSync(onlyOut.content as Uint8Array)['OEBPS/chapter 1.xhtml'])
    assert.doesNotMatch(onlyXml, /data-ot-bilingual/)
  })
})
