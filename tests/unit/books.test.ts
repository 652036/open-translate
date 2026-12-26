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

  test('PPTX adapter extracts slides followed by speaker notes in deterministic numeric order', async () => {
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
      ['Second slide', 'Tenth slide', 'Second speaker note', 'Tenth speaker note'],
    )

    const translations = ['第二页', '第十页', '第二页备注', '第十页备注']
    const dualZip = unzipSync(
      (await model.serialize(translations, 'dual', 'zh-CN')).content as Uint8Array,
    )
    assert.match(strFromU8(dualZip['ppt/slides/slide2.xml']), /Second slide.*第二页/)
    assert.match(
      strFromU8(dualZip['ppt/notesSlides/notesSlide2.xml']),
      /Second speaker note.*第二页备注/,
    )
    assert.match(
      strFromU8(dualZip['ppt/notesSlides/notesSlide10.xml']),
      /Tenth speaker note.*第十页备注/,
    )

    const onlyZip = unzipSync(
      (await model.serialize(translations, 'only', 'zh-CN')).content as Uint8Array,
    )
    assert.match(strFromU8(onlyZip['ppt/notesSlides/notesSlide2.xml']), /第二页备注/)
    assert.doesNotMatch(strFromU8(onlyZip['ppt/notesSlides/notesSlide2.xml']), /Second speaker note/)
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
})
