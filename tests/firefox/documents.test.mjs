import assert from 'node:assert/strict'
import test from 'node:test'
import { pdfFile, pngFile } from '../e2e/fixtures.mjs'
import { eventually, setup } from './harness.mjs'

async function uploadFile(callFunction, until, context, name, buffer, mimeType) {
  await callFunction(
    context,
    (raw) => {
      const { name: fileName, base64, type } = JSON.parse(raw)
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const file = new File([bytes], fileName, { type })
      const dt = new DataTransfer()
      dt.items.add(file)
      const input = document.querySelector('input[type=file]')
      input.files = dt.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    },
    { name, base64: buffer.toString('base64'), type: mimeType },
  )
  await until(context, '!!document.querySelector(".doc-work, .warning[role=alert]")', 25000)
  const alertText = await callFunction(
    context,
    () => document.querySelector('[role=alert]')?.textContent?.trim() ?? '',
  )
  assert.equal(alertText, '', `Unexpected error while loading ${name}: ${alertText}`)
}

test('SRT parsing stays offline until user action, then translates via BiDi intercept', async (t) => {
  const { app, goto, save, calls, callFunction, evaluate, until } = await setup(t)
  await save({}, true)
  await goto('documents')

  const srt = Buffer.from(
    '1\r\n00:00:01,000 --> 00:00:05,000\r\nHello world\r\n\r\n2\r\n00:00:08,000 --> 00:00:09,300\r\nGood night\r\n',
  )
  await uploadFile(callFunction, until, app, 'learn.srt', srt, 'text/plain')
  assert.equal(calls.length, 0)

  await callFunction(app, () => {
    document.querySelector('.doc-run .primary')?.click()
  })
  await until(app, 'document.querySelectorAll(".doc-row .translated").length === 2', 12000)
  await until(app, '!document.querySelector(".doc-export .primary")?.disabled')
  assert.equal(calls.length, 2)

  const texts = await evaluate(
    app,
    'Array.from(document.querySelectorAll(".doc-row .translated")).map((n) => n.textContent.trim())',
  )
  assert.deepEqual(texts, ['译文 Hello world', '译文 Good night'])
})

test('PDF.js extracts pages and renders local preview under Firefox wasm-unsafe-eval CSP', async (t) => {
  const { app, goto, save, calls, callFunction, evaluate, until } = await setup(t)
  await save({}, true)
  await goto('documents')

  await uploadFile(callFunction, until, app, 'research.pdf', await pdfFile(), 'application/pdf')
  await until(app, '(document.querySelector(".preview img")?.naturalWidth ?? 0) > 0', 15000)
  assert.equal(calls.length, 0)

  const extracted = await evaluate(app, 'document.querySelector(".extracted")?.innerText ?? ""')
  assert.match(extracted, /First PDF page/)

  await callFunction(app, () => {
    document.querySelector('.doc-run .secondary')?.click()
  })
  await until(app, '!!document.querySelector(".doc-row .translated")', 12000)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].text, 'First PDF page')
})

test('bundled Tesseract WASM runs offline and screenshot storage.session handoff cleans up after consume', async (t) => {
  const {
    app,
    bridge,
    command,
    goto,
    save,
    rpc,
    calls,
    unexpectedRequests,
    callFunction,
    evaluate,
    until,
  } = await setup(t)
  await save({}, true)
  await goto('documents')

  const image = pngFile()
  await uploadFile(callFunction, until, app, 'sign.png', image, 'image/png')
  assert.equal(calls.length, 0)
  assert.equal(unexpectedRequests.length, 0)
  const extracted = await evaluate(app, 'document.querySelector(".extracted")?.innerText ?? ""')
  assert.match(extracted, /Hello World/i)

  await callFunction(app, () => {
    document.querySelector('.doc-run .primary')?.click()
  })
  await until(app, '!!document.querySelector(".doc-row .translated")', 12000)
  assert.equal(calls.length, 1)
  assert.equal(unexpectedRequests.length, 0)

  // Verify one-time storage.session screenshot handoff and cleanup.
  const dataUrl = 'data:image/png;base64,' + image.toString('base64')
  const beforeTabs = new Set((await command('browsingContext.getTree')).contexts.map((c) => c.context))
  await rpc('sendImage', dataUrl)

  const handoffTab = await eventually(async () => {
    const tree = await command('browsingContext.getTree')
    return tree.contexts.find((c) => !beforeTabs.has(c.context) && c.url.includes('/app.html#documents'))
  }, 10000)
  assert.ok(handoffTab, 'Expected sendImage RPC to open app.html#documents')

  await until(
    handoffTab.context,
    '/Hello World/i.test(document.querySelector(".extracted")?.innerText ?? "")',
    25000,
  )
  assert.equal(unexpectedRequests.length, 0)

  // All one-time file: handoff entries and index must be removed from browser.storage.session.
  const remainingKeysJson = await callFunction(bridge, async () => {
    const all = await browser.storage.session.get(null)
    return JSON.stringify(
      Object.keys(all).filter((k) => k.startsWith('file:') || k === 'ot.handoffs.v1'),
    )
  })
  assert.deepEqual(JSON.parse(remainingKeysJson), [])
})
