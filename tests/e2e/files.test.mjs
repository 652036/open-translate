import { setup } from './harness.mjs'
import test from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'
import assert from 'node:assert/strict'
import { fileUI } from './file-ui.mjs'
import { PDFDocument } from 'pdf-lib'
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
  await app.locator('.preview-overlay-canvas.is-ready').waitFor()
  assert.ok(
    await app
      .locator('.preview-overlay-canvas.is-ready')
      .evaluate((canvas) => canvas.width > 0 && canvas.height > 0),
  )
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

test('inline preview supports zoom, side-by-side compare scroll sync, split resize, box sync, and copy actions', async (t) => {
  const { app, choose, start } = await fileUI(t)
  await choose('FieldNotes.pdf', await fieldNotes())
  await app.locator('.preview-canvas img').waitFor()
  await app.locator('.preview-box').first().waitFor()
  await start()

  // Widen preview pane beyond 50%
  await app.getByTitle('加宽预览栏').click()
  const widths = await app.evaluate(() => {
    const split = document.querySelector('.split-view').getBoundingClientRect().width
    const preview = document.querySelector('.preview').getBoundingClientRect().width
    return { split, preview }
  })
  assert.ok(
    widths.preview / widths.split > 0.55,
    `Expected preview > 55% width, got ${JSON.stringify(widths)}`,
  )

  // Zoom to 150% and confirm canvas grows wider than viewport while boxes stay inside canvas
  await app.getByRole('button', { name: '150%' }).click()
  const zoomMetrics = await app.evaluate(() => {
    const vp = document.querySelector('.preview-viewport').getBoundingClientRect()
    const canvas = document.querySelector('.preview-canvas').getBoundingClientRect()
    const img = document.querySelector('.preview-canvas img').getBoundingClientRect()
    return { vpW: vp.width, canvasW: canvas.width, imgW: img.width }
  })
  assert.ok(
    zoomMetrics.canvasW > zoomMetrics.vpW,
    `Expected zoomed canvas wider than viewport: ${JSON.stringify(zoomMetrics)}`,
  )
  assert.ok(Math.abs(zoomMetrics.canvasW - zoomMetrics.imgW) < 2)

  // Click bounding box #6 (index 5) -> highlights matching .doc-row
  await app.locator('.preview-box[data-row-index="5"]').click()
  assert.ok(
    await app
      .locator('.doc-row[data-row-index="5"]')
      .evaluate((el) => el.classList.contains('is-active')),
  )

  // Hover .doc-row #0 -> highlights matching .preview-box
  await app.locator('.doc-row[data-row-index="0"]').hover()
  assert.ok(
    await app
      .locator('.preview-box[data-row-index="0"]')
      .evaluate((el) => el.classList.contains('is-hovered')),
  )

  // Switch to Compare mode and verify side-by-side images + synchronized scroll
  await app.getByRole('button', { name: '对比' }).click()
  await app.locator('.preview-compare img').nth(1).waitFor()
  assert.equal(await app.locator('.preview-compare img').count(), 2)
  const synced = await app.evaluate(async () => {
    const src = document.querySelector('[data-compare-pane="source"]')
    const dst = document.querySelector('[data-compare-pane="overlay"]')
    src.scrollLeft = 140
    src.scrollTop = 180
    src.dispatchEvent(new Event('scroll'))
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return {
      srcLeft: src.scrollLeft,
      srcTop: src.scrollTop,
      dstLeft: dst.scrollLeft,
      dstTop: dst.scrollTop,
    }
  })
  assert.equal(synced.dstLeft, synced.srcLeft)
  assert.equal(synced.dstTop, synced.srcTop)

  // Stub clipboard in page and verify row copy, page copy, and copy PNG toast feedback
  await app.evaluate(() => {
    window.__copiedText = []
    window.__copiedItems = 0
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedText.push(text)
        },
        write: async (items) => {
          window.__copiedItems += items.length
        },
      },
    })
  })
  await app.locator('.doc-row[data-row-index="0"] button[title="复制译文"]').click()
  await app.locator('.notice').filter({ hasText: '译文已复制' }).waitFor()
  await app.locator('.copy-page-btn').click()
  await app.locator('.notice').filter({ hasText: '本页内容已复制' }).waitFor()
  await app.getByRole('button', { name: '复制 PNG' }).click()
  await app.locator('.notice').filter({ hasText: '译图已复制' }).waitFor()
  const clipboardResult = await app.evaluate(() => ({
    texts: window.__copiedText,
    items: window.__copiedItems,
  }))
  assert.equal(clipboardResult.texts.length, 2)
  assert.match(clipboardResult.texts[0], /^译文 /)
  assert.match(clipboardResult.texts[1], /Field Notes\n译文 Field Notes/)
  assert.equal(clipboardResult.items, 1)
})
