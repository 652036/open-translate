import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

export async function launch() {
  const extension = resolve(process.env.EXTENSION_PATH ?? 'dist/chromium')
  await mkdir('test-results', { recursive: true })

  const executablePath = process.env.CHROMIUM_PATH
  const ctx = await chromium.launchPersistentContext('', {
    executablePath,
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    channel: 'chromium',
    locale: 'zh-CN',
    viewport: { width: 1440, height: 960 },
    acceptDownloads: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--lang=zh-CN'],
  })
  // Setup can fail before the test has registered its cleanup hook.
  try {
    return await openWorkspace(ctx)
  } catch (error) {
    await ctx.close().catch(() => {})
    throw error
  }
}

async function openWorkspace(ctx) {
  const errors = []
  ctx.on('weberror', (err) => {
    errors.push(String(err.error()))
  })
  ctx.on('console', (msg) => {
    if (msg.type() === 'error' && !/favicon|Failed to load resource/.test(msg.text()))
      errors.push(msg.text().slice(0, 300))
  })
  const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const base = new URL(worker.url()).protocol + '//' + new URL(worker.url()).host + '/'
  const app = await ctx.newPage()
  await app.goto(base + 'app.html#text')
  await app.waitForSelector('main')
  const rpc = (type, data) =>
    app.evaluate(
      async (msg) => {
        const reply = await chrome.runtime.sendMessage(msg)
        if (!reply.ok) throw Error(reply.error)
        return reply.value
      },
      { type, data },
    )
  return { ctx, app, base, rpc, errors, worker }
}
