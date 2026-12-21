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
