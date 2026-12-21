import { setup } from './harness.mjs'
import test from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate'
import assert from 'node:assert/strict'
import { fileUI } from './file-ui.mjs'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { pdfFile, pngFile, books } from './fixtures.mjs'
import { fieldNotes } from './field-notes.mjs'

async function readBackPdf(app, file) {
  return app.evaluate(async (base64) => {
    const { getDocument } = await import(chrome.runtime.getURL('pdf/pdf.min.mjs'))
    const task = getDocument({ data: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) })
    try {
      const doc = await task.promise
      const result = []
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n)
        const viewport = page.getViewport({ scale: 1 })
        const items = (await page.getTextContent()).items.filter((item) => 'str' in item)
        const canvas = document.createElement('canvas')
        canvas.width = viewport.width
        canvas.height = viewport.height
        await page.render({ canvas, viewport }).promise
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
        const digest = await crypto.subtle.digest('SHA-256', pixels.data)
        result.push({
          text: items.map((item) => item.str).join(''),
          ink: Array.from(new Uint8Array(digest)),
          positions: items
            .filter((item) => item.str.trim())
            .map((item) => [item.str, item.transform[4]]),
        })
      }
      return result
    } finally {
      await task.destroy()
    }
  }, file.buffer.toString('base64'))
}

test('SRT parsing stays offline until user action, then bilingual download preserves the timeline', async (t) => {
  const { app, choose, start, calls, download } = await fileUI(t)
  await choose(
    'learn.srt',
    Buffer.from(
      '1\r\n00:00:01,000 --> 00:00:05,000\r\nHello world\r\n\r\n2\r\n00:00:08,000 --> 00:00:09,300\r\nGood night\r\n',
    ),
  )
  assert.equal(calls.length, 0)
  await start()
  assert.equal(calls.length, 2)
  const dual = await download()
  assert.equal(dual.name, 'learn.bilingual.srt')
  assert.equal(
    dual.buffer.toString(),
    '1\r\n00:00:01,000 --> 00:00:05,000\r\nHello world\r\n译文 Hello world\r\n\r\n2\r\n00:00:08,000 --> 00:00:09,300\r\nGood night\r\n译文 Good night\r\n',
  )
  await app.locator('.doc-nav .tabs button').nth(1).click()
  const single = await download()
  assert.equal(single.name, 'learn.zh-CN.srt')
  assert.doesNotMatch(single.buffer.toString(), /\r\nHello world/)
  await app.getByLabel('导出格式').selectOption('html')
  const html = await download()
  assert.match(html.buffer.toString(), /Content-Security-Policy/)
})

test('PDF.js extracts two pages with local preview; per-page and resume process distinct passages', async (t) => {
  const { app, choose, download, calls } = await fileUI(t)
  await choose('research.pdf', await pdfFile())
  await app.locator('.preview img').waitFor()
  assert.ok(await app.locator('.preview img').evaluate((img) => img.naturalWidth > 0))
  assert.equal(calls.length, 0)
  assert.match(await app.locator('.extracted').innerText(), /First PDF page/)
  await app.locator('.doc-run .secondary').click()
  await app.locator('.doc-row .translated').waitFor()
  assert.equal(calls.length, 1)
  await app.getByTitle('下一页').click()
  assert.match(await app.locator('.extracted').innerText(), /Second PDF page/)
  await app.locator('.doc-run .primary').click()
  await app.locator('.doc-row .translated').waitFor()
  assert.equal(calls.length, 2)
  await app.getByRole('button', { name: '译图' }).click()
  await app.locator('.preview a').waitFor()
  assert.match(await app.locator('.preview img').getAttribute('src'), /^data:image\/png/)
  const dual = await download()
  assert.equal(dual.name, 'research.bilingual.pdf')
  const spreads = await PDFDocument.load(dual.buffer)
  assert.equal(spreads.getPageCount(), 2)
  assert.deepEqual(spreads.getPage(0).getSize(), { width: 1100, height: 700 })
  await app.locator('.doc-nav .tabs button').nth(1).click()
  const translated = await download()
  assert.equal(translated.name, 'research.zh-CN.pdf')
  const pages = await PDFDocument.load(translated.buffer)
  assert.deepEqual(pages.getPage(1).getSize(), { width: 550, height: 700 })
  await app.locator('.doc-nav .tabs button').first().click()
  await app.getByLabel('导出格式').selectOption('original')
  const out = await download()
  assert.match(
    out.buffer.toString(),
    /First PDF page\n译文 First PDF page\n\nSecond PDF page\n译文 Second PDF page/,
  )
})

test('bundled Tesseract runs offline, finds text bounds and exports a translated PNG', async (t) => {
  const { app, ctx, choose, start, calls } = await fileUI(t)
  const other = []
  ctx.on('request', (r) => {
    if (r.url().startsWith('http') && !r.url().startsWith('https://translate.googleapis.com/'))
      other.push(r.url())
  })
  await choose('sign.png', pngFile())
  assert.equal(calls.length, 0)
  assert.deepEqual(other, [])
  assert.match(await app.locator('.extracted').innerText(), /Hello World/i)
  await start()
  await app.getByRole('button', { name: '译图' }).click()
  const [out] = await Promise.all([app.waitForEvent('download'), app.locator('.preview a').click()])
  const data = await readFile(await out.path())
  assert.equal(data.subarray(1, 4).toString(), 'PNG')
  assert.deepEqual(other, [])
})
test('EPUB, DOCX, PPTX and XLSX re-open after bilingual and translation-only export', async (t) => {
  const { app, choose, start, download, close, calls } = await fileUI(t)
  for (const { ext, path, source, data } of books()) {
    await choose('book.' + ext, data)
    assert.equal(await app.locator('.doc-row p').first().textContent(), source)
    await start()
    const out = await download()
    assert.equal(out.name, 'book.bilingual.' + ext)
    const files = unzipSync(out.buffer)
    const xml = strFromU8(files[path])
    assert.ok(xml.includes('译文 ' + source), xml)
    if (ext === 'epub') {
      assert.equal(Object.keys(files)[0], 'mimetype')
      assert.match(xml, /hidden code/)
      assert.equal(strFromU8(files['OEBPS/stylesheet.css']), 'p{color:black}')
    }
    await app.locator('.doc-nav .tabs button').nth(1).click()
    const only = await download()
    const single = strFromU8(unzipSync(only.buffer)[path])
    assert.ok(single.includes('译文 ' + source))
    assert.ok(!single.includes('<w:br') && !single.includes('<a:br'))
    await app.locator('.doc-nav .tabs button').first().click()
    await close()
    await choose('again.' + ext, only.buffer)
    assert.equal(await app.locator('.doc-row p').first().textContent(), '译文 ' + source)
    await close()
  }
  assert.equal(calls.length, 4)
  assert.ok(!calls.some((c) => c.text.includes('hidden code')))
})
test('scanned pages get a searchable OCR layer on the source and translated sides', async (t) => {
  const { app, choose, start, download, calls } = await fileUI(t)
  const doc = await PDFDocument.create()
  const image = await doc.embedPng(pngFile())
  const page = doc.addPage([570, 150])
  page.drawImage(image, { x: 0, y: 0, width: 570, height: 150 })
  const buffer = Buffer.from(await doc.save())
  await choose('scan.pdf', buffer)
  assert.match(await app.locator('.extracted').innerText(), /Hello World/i)
  assert.equal(calls.length, 0)
  await start()
  assert.equal(calls.length, 1)
  const result = await download()
  assert.equal(result.name, 'scan.bilingual.pdf')
  const pdf = await PDFDocument.load(result.buffer)
  assert.deepEqual(pdf.getPage(0).getSize(), { width: 1140, height: 150 })
  const [pageText] = await readBackPdf(app, result)
  assert.match(pageText.text, /Hello World.*译文.*Hello World/i)
  assert.ok(pageText.positions.find(([text, x]) => text.includes('译文') && x > 570))
})

test('searchable PDFs keep original and translation separate and image-only export draws identical pixels', async (t) => {
  const { app, choose, download, start, stub } = await fileUI(t)
  stub((text) => (text.startsWith('First') ? '开译第一页' : '第二页内容'))
  await choose('study.pdf', await pdfFile())
  await start()
  const spread = await readBackPdf(app, await download())
  assert.match(spread[0].text, /First PDF page.*开译第一页/)
  assert.match(spread[1].text, /Second PDF page.*第二页内容/)
  assert.ok(spread[0].positions.find(([text, x]) => text.includes('开译') && x > 550))
  await app.locator('.doc-nav .tabs button').nth(1).click()
  const only = await readBackPdf(app, await download())
  assert.deepEqual(
    only.map((page) => page.text),
    ['开译第一页', '第二页内容'],
  )
  await app.getByLabel('导出格式').selectOption('raster')
  const images = await readBackPdf(app, await download())
  assert.deepEqual(
    images.map((page) => page.text),
    ['', ''],
  )
  assert.deepEqual(
    images.map((page) => page.ink),
    only.map((page) => page.ink),
  )
})
test('illustrated PDF sample keeps the two reading columns and the two language panels separate', async (t) => {
  const { app, choose, start, download, stub, calls } = await fileUI(t)
  const data = await fieldNotes()
  await choose('FieldNotes.pdf', data)
  const translations = {
    'Field Notes': '自然笔记',
    'Night sky': '夜空',
    Parallax: '视差',
    'Why the Moon follows us': '月亮为什么总跟着我们？',
    'On the train, nearby trees seem to fly past the window. The Moon, however, seems to follow us all the way home.':
      '坐火车时，近处的树木从窗外飞掠而过，月亮却仿佛一路陪着我们回家。',
    'The Moon is about 384,000 kilometers away. Even a long train journey barely changes the angle at which we see it.':
      '月球距地球约 38.4 万公里。即使乘火车远行，我们看月亮的角度也几乎不变。',
    'Astronomers use this effect to measure the distance to stars.':
      '天文学家用同样的原理测量恒星的距离。',
  }
  const passages = await app.locator('.doc-row p:first-of-type').allTextContents()
  assert.equal(passages.length, 7)
  assert.match(passages[3], /^On the train,.*home\.$/)
  assert.match(passages[5], /^The Moon is about.*see it\.$/)
  for (const passage of passages) assert.ok(translations[passage], passage)
  stub((text) => translations[text])
  await start()
  assert.equal(calls.length, 7)
  const file = await download()
  const [page] = await readBackPdf(app, file)
  assert.ok(page.positions.find(([text, x]) => text.includes('Field') && x < 532))
  assert.ok(page.positions.find(([text, x]) => text.includes('自然笔记') && x > 532))
  assert.match(page.text, /恒星的距离/)
  await writeFile('test-results/FieldNotes.pdf', data)
  await writeFile('test-results/FieldNotes.bilingual.pdf', file.buffer)
})

test('timed captions can be corrected locally without losing tags or sending another request', async (t) => {
  const { app, choose, download, calls, save } = await fileUI(t)
  await choose(
    'words.vtt',
    Buffer.from('WEBVTT\n\nfirst\n00:01.500 --> 00:03.250 line:90%\n<i>Great</i> news!\n'),
  )
  assert.equal(await app.locator('.timecode').textContent(), '00:01.500 → 00:03.250')
  await app.getByTitle('校对译文').click()
  const edit = app.getByRole('textbox', { name: '校对译文' })
  await edit.fill('好消息！')
  await app.getByText('保存校对').click()
  await app.getByText(/标记不完整/).waitFor()
  assert.ok(await edit.isVisible())
  await edit.fill('⟦0⟧好⟦1⟧消息！')
  await edit.press('Control+Enter')
  await app.locator('.translated').waitFor()
  await save({ provider: 'mymemory' })
  await app.locator('.service-link').filter({ hasText: 'MyMemory' }).waitFor()
  const result = await download()
  assert.equal(
    result.buffer.toString(),
    'WEBVTT\n\nfirst\n00:01.500 --> 00:03.250 line:90%\n<i>Great</i> news!\n<i>好</i>消息！\n',
  )
  assert.equal(calls.length, 0)
})
test('popup capture uses the selected rectangle and one-time local OCR handoff', async (t) => {
  const { site, popup, ctx, base, calls, worker } = await setup(t)
  const { page } = await site('<div>Test capture</div>')
  await page.setViewportSize({ width: 1140, height: 300 })
  // An automatically opened popup has no activeTab grant. Stub the OS screenshot only.
  await worker.evaluate(
    (data) => {
      chrome.tabs.captureVisibleTab = async () => data
    },
    'data:image/png;base64,' + pngFile().toString('base64'),
  )
  const click = await popup()
  await click('nav button:nth-child(3)', true)
  await page.bringToFront()
  await page.waitForFunction(
    () => document.elementFromPoint(60, 60)?.getAttribute('data-open-translate') === 'controls',
  )
  await page.mouse.move(25, 38)
  await page.mouse.down()
  await page.mouse.move(810, 255, { steps: 8 })
  const [result] = await Promise.all([ctx.waitForEvent('page', { timeout: 6000 }), page.mouse.up()])
  await result.waitForURL((url) => url.href.startsWith(base + 'app.html#documents'), { timeout: 7000 })
  await result.locator('.extracted').waitFor({ timeout: 18000 })
  assert.match(await result.locator('.extracted').innerText(), /Hello World/i)
  assert.equal(calls.length, 0)
  const dimensions = await result
    .locator('.preview img')
    .evaluate((img) => [img.naturalWidth, img.naturalHeight])
  assert.ok(Math.abs(dimensions[0] / dimensions[1] - 785 / 217) < 0.03)
  assert.deepEqual(
    await worker.evaluate(async () =>
      Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('file:')),
    ),
    [],
  )
  await result.locator('.ocr-panel summary').click()
  await result.locator('.ocr-panel button').click()
  await result.locator('.extracted').waitFor({ timeout: 18000 })
  assert.match(await result.locator('.extracted').innerText(), /Hello World/i)
  assert.equal(calls.length, 0)
})

test('PDF page-range parsing, range translation, persistent overlay preview, and scoped layout export', async (t) => {
  const { app, choose, download, close, calls } = await fileUI(t)
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  for (let n = 1; n <= 5; n++) {
    const page = pdf.addPage([550, 700])
    page.drawText(`Page ${n} text`, { font, size: 24, x: 55, y: 600 })
  }
  const fivePagePdf = Buffer.from(await pdf.save())

  // Invalid page range shows inline error before parsing.
  const preRange = app.getByLabel('PDF 页码范围')
  await preRange.fill('99')
  await app.locator('input[type=file]').first().setInputFiles({
    name: 'five.pdf',
    buffer: fivePagePdf,
    mimeType: 'application/pdf',
  })
  await app.locator('.warning[role=alert]').waitFor({ timeout: 10000 })
  assert.ok((await app.locator('.field-error').count()) >= 1)
  await app.getByRole('button', { name: '移除文件' }).click()

  // Valid range 2-4 loads only pages 2, 3, and 4.
  await app.getByLabel('PDF 页码范围').fill('2-4')
  await choose('five.pdf', fivePagePdf)
  await app.locator('.preview img').waitFor()
  assert.match(await app.locator('.extracted').innerText(), /Page 2 text/)
  assert.equal(await app.getByLabel('跳转到页码').inputValue(), '2')
  assert.match(await app.locator('.page-total').innerText(), /3\/5/)

  // Direct jump to page 4.
  const jump = app.getByLabel('跳转到页码')
  await jump.fill('4')
  await jump.press('Enter')
  assert.match(await app.locator('.extracted').innerText(), /Page 4 text/)

  // Translate only pages 2 and 4 via range translation.
  await app.getByLabel('翻译页码范围').fill('2, 4')
  await app.getByRole('button', { name: '翻译范围' }).click()
  await app.locator('.doc-row .translated').waitFor()
  assert.deepEqual(calls.map((c) => c.text).sort(), ['Page 2 text', 'Page 4 text'])

  // Enable Overlay on page 4, turn to untranslated page 3 (fallback without resetting toggle), then to translated page 2.
  await app.getByRole('button', { name: '译图' }).click()
  await app.locator('.preview a').waitFor()
  assert.match(await app.locator('.preview img').getAttribute('src'), /^data:image\/png/)

  await app.getByTitle('上一页').click()
  assert.match(await app.locator('.extracted').innerText(), /Page 3 text/)
  assert.equal(await app.getByRole('button', { name: '译图' }).getAttribute('aria-pressed'), 'true')
  await app.waitForFunction(() =>
    document.querySelector('.preview img')?.getAttribute('src')?.startsWith('data:image/jpeg'),
  )
  assert.equal(await app.locator('.preview a').count(), 0)

  await app.getByTitle('上一页').click()
  assert.match(await app.locator('.extracted').innerText(), /Page 2 text/)
  assert.equal(await app.getByRole('button', { name: '译图' }).getAttribute('aria-pressed'), 'true')
  await app.locator('.preview a').waitFor()
  assert.match(await app.locator('.preview img').getAttribute('src'), /^data:image\/png/)

  // Scoped PDF exports: current page (1 page), range 2,4 (2 pages), all loaded (3 pages, not 5).
  await app.getByLabel('导出范围').selectOption('page')
  const onePage = await PDFDocument.load((await download()).buffer)
  assert.equal(onePage.getPageCount(), 1)

  await app.getByLabel('导出范围').selectOption('range')
  await app.getByLabel('导出页码范围').fill('2, 4')
  const twoPages = await PDFDocument.load((await download()).buffer)
  assert.equal(twoPages.getPageCount(), 2)

  await app.getByLabel('导出范围').selectOption('all')
  const allLoaded = await PDFDocument.load((await download()).buffer)
  assert.equal(allLoaded.getPageCount(), 3)

  // Loading a new document resets view to source and page cursor to first loaded page.
  await close()
  await choose('fresh.pdf', await pdfFile())
  await app.locator('.preview img').waitFor()
  assert.equal(await app.getByLabel('跳转到页码').inputValue(), '1')
  assert.match(await app.locator('.preview img').getAttribute('src'), /^data:image\/jpeg/)
})

test('EPUB, PPTX, XLSX, and DOCX expose section labels, section selector, jump, and segment search', async (t) => {
  const { app, choose, close } = await fileUI(t)
  const pack = (entries) =>
    Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)]))))

  const multiEpub = pack({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    'OEBPS/content.opf':
      '<package><manifest><item id="c1" href="c1.xhtml"/><item id="c2" href="c2.xhtml"/><item id="c3" href="c3.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine></package>',
    'OEBPS/c1.xhtml':
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Introduction</h1><p>Alpha opening paragraph.</p></body></html>',
    'OEBPS/c2.xhtml':
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Methods</h1><p>Beta experiment details.</p></body></html>',
    'OEBPS/c3.xhtml':
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Conclusion</h1><p>Gamma unique finding.</p></body></html>',
  })
  await choose('book.epub', multiEpub)
  const sectionSelect = app.getByLabel('选择章节')
  assert.deepEqual(await sectionSelect.locator('option').allTextContents(), [
    '1. Introduction',
    '2. Methods',
    '3. Conclusion',
  ])
  // Paginates by chapter rather than 24-row slice (chapter 1 has only 2 rows).
  assert.equal(await app.locator('.doc-row').count(), 2)
  await sectionSelect.selectOption('3')
  assert.match(await app.locator('.extracted').innerText(), /Gamma unique finding/)
  // Search jumps back to chapter 2.
  await app.getByLabel('搜索段落').fill('Beta experiment')
  assert.match(await app.locator('.extracted').innerText(), /Beta experiment details/)
  assert.equal(await sectionSelect.inputValue(), '2')
  await close()

  const multiXlsx = pack({
    'xl/workbook.xml':
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Revenue" sheetId="1" r:id="rId1"/><sheet name="Costs" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml':
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="inlineStr"><is><t>Quarter one sales</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml':
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="inlineStr"><is><t>Cloud hosting expense</t></is></c></row></sheetData></worksheet>',
  })
  await choose('budget.xlsx', multiXlsx)
  assert.deepEqual(await app.getByLabel('选择章节').locator('option').allTextContents(), [
    '1. Revenue',
    '2. Costs',
  ])
  await close()

  const multiPptx = pack({
    'ppt/slides/slide1.xml':
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Overview</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
    'ppt/slides/slide2.xml':
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Architecture</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  })
  await choose('deck.pptx', multiPptx)
  assert.deepEqual(await app.getByLabel('选择章节').locator('option').allTextContents(), [
    '1. Slide 1: Overview',
    '2. Slide 2: Architecture',
  ])
  await close()

  const multiDocx = pack({
    'word/document.xml':
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Main body text</w:t></w:r></w:p></w:body></w:document>',
    'word/footnotes.xml':
      '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote><w:p><w:r><w:t>Footnote explanation</w:t></w:r></w:p></w:footnote></w:footnotes>',
  })
  await choose('report.docx', multiDocx)
  assert.deepEqual(await app.getByLabel('选择章节').locator('option').allTextContents(), [
    '1. Document',
    '2. Footnotes',
  ])
})
