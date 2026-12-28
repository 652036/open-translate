import { launch } from './browser.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

export async function flushFrames(page, count = 2) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        const step = (remaining) =>
          remaining <= 0 ? resolve() : requestAnimationFrame(() => step(remaining - 1))
        step(n)
      }),
    count,
  )
}
export async function eventually(check, ms = 6000) {
  const end = Date.now() + ms
  let result
  while (Date.now() < end) {
    result = await check()
    if (result) return result
    await delay(60)
  }
  assert.ok(result, 'Timed out waiting for ' + check.toString().slice(0, 150))
}
export async function setup(t) {
  const system = await launch()
  const { ctx, app, rpc, worker, errors, base } = system
  t.after(async () => {
    await ctx.close()
    assert.deepEqual(errors, [])
  })
  const calls = []
  let translate = (text) => '译文 ' + text
  await ctx.route('https://translate.googleapis.com/**', async (route) => {
    const url = new URL(route.request().url())
    const text = url.searchParams.get('q')
    calls.push({ text, lang: url.searchParams.get('tl'), url: url.host })
    const result = await translate(text)
    if (typeof result === 'number') await route.fulfill({ status: result, json: {} })
    else await route.fulfill({ json: [[[result, text]], null, 'en'] })
  })
  const save = (patch = {}, approve = true) => rpc('save', { patch, approve })
  await save(
    { locale: 'zh', provider: 'google', target: 'zh-CN', theme: 'light', mode: 'dual', cache: true },
    false,
  )
  await app.reload()
  await app.waitForSelector('.shell')
  app.setDefaultTimeout(6500)
  const goto = async (path) => {
    await app.goto(base + 'app.html#' + path)
    const route = path.split('?')[0]
    await app.locator('nav a[aria-current="page"][href="#' + route + '"]').waitFor({ state: 'attached' })
    await app.locator('main h1:visible').first().waitFor()
    await app.evaluate(() => document.fonts.ready)
  }
  async function site(html, host = 'reading.example') {
    const page = await ctx.newPage()
    page.setDefaultTimeout(6500)
    await page.route('https://' + host + '/**', (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }),
    )
    await page.goto('https://' + host + '/')
    await page.waitForSelector('[data-open-translate=controls]', { state: 'attached' })
    const tabId = await app.evaluate(
      async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id,
    )
    const command = (action) =>
      app.evaluate(
        ([tab, action]) => chrome.tabs.sendMessage(tab, { action, approved: true }),
        [tabId, action],
      )
    return { page, command, tabId }
  }
  async function popup() {
    await worker.evaluate(() => chrome.action.openPopup())
    await app.waitForFunction(
      () =>
        !!chrome.extension
          .getViews({ type: 'popup' })[0]
          ?.document.querySelector('.popup .big:not(:disabled)'),
    )
    return async (selector, click = false) =>
      app.evaluate(
        ([selector, click]) => {
          const node = chrome.extension.getViews({ type: 'popup' })[0].document.querySelector(selector)
          if (click) node.click()
          return node.textContent
        },
        [selector, click],
      )
  }
  return {
    ...system,
    calls,
    site,
    save,
    goto,
    popup,
    stub: (fn) => {
      translate = fn
    },
  }
}
export const translation = '[data-open-translate=translation]'
