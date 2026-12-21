import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

export const script = await readFile('userscript/open-translate.user.js', 'utf8')
export const speechWorkerAsset = await readFile('userscript/open-translate-speech-worker.js.gz')
export const example = await readFile('tests/fixtures/article.html', 'utf8')
const translations = JSON.parse(await readFile('tests/fixtures/demonstration.json', 'utf8'))
const article = `<!doctype html><html lang="en" data-theme="fixture">
<meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>The Morning Train</title>
<body><nav><p>Hidden navigation</p></nav><article>
<h1>The morning train</h1>
<p id="one">Only a few steps away.</p>
<p id="rich">Follow <a href="/guide">the guide</a> safely.</p>
<p hidden>Hidden text</p><p translate=no>No translation please</p>
<p>已经是简体中文了。</p><pre>Never translate code</pre>
<textarea>Draft letter</textarea><input type="password" value="Private data">
</article></body></html>`

// This fixture owns its document and manager. Use open roots only here for
// Playwright locators. tests/userscript-manager.mjs covers real closed roots.
function installManager({ values, translations, simulateTabs }) {
  const attach = Element.prototype.attachShadow
  Element.prototype.attachShadow = function (options) {
    return attach.call(
      this,
      this.hasAttribute('data-open-translate') ? { ...options, mode: 'open' } : options,
    )
  }
  const listeners = new Map()
  const commands = {}
  const requests = []
  const workerRequests = []
  const m = (window.fixture = {
    values,
    requests,
    workerRequests,
    workerMode: 'ok',
    commands,
    fail: 0,
    delay: 10,
    cancelled: 0,
    hold: false,
    held: new Set(),
    release() {
      this.hold = false
      const replies = [...this.held]
      this.held.clear()
      for (const reply of replies) reply()
      return replies.length
    },
    remote(key, value) {
      const old = values[key]
      values[key] = JSON.stringify(value)
      listeners.get(key)?.(key, old, values[key], true)
    },
  })
  if (simulateTabs) {
    window.GM_saveTab = (state) => window.saveTabState(state)
    window.GM_getTabs = (callback) => window.loadTabStates().then(callback)
  }
  window.GM_getValue = (key, fallback) => values[key] ?? fallback
  window.GM_listValues = () => Object.keys(values)
  window.GM_deleteValue = (key) => {
    delete values[key]
  }
  window.GM_setValue = (key, value) => {
    values[key] = value
  }
  window.GM_addValueChangeListener = (key, listener) => {
    listeners.set(key, listener)
    return listeners.size
  }
  window.GM_registerMenuCommand = (label, callback) => {
    commands[label] = callback
    return label
  }
  window.GM_xmlhttpRequest = (options) => {
    const url = new URL(options.url)
    if (options.responseType === 'arraybuffer' && url.pathname.endsWith('-speech-worker.js.gz')) {
      workerRequests.push({
        url: url.href,
        method: options.method,
        responseType: options.responseType,
        anonymous: options.anonymous,
        redirect: options.redirect,
      })
      let aborted = false
      const run = async () => {
        if (m.workerMode === 'offline') {
          if (!aborted) options.onerror()
          return
        }
        const b64 = await window.loadFixtureSpeechWorker()
        if (aborted) return
        const bin = atob(b64)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        if (m.workerMode === 'tamper') bytes[bytes.length - 1] ^= 0xff
        options.onload({
          status: m.workerStatus ?? 200,
          responseText: '',
          response: bytes.buffer,
          finalUrl: m.workerRedirect ?? url.href,
        })
      }
      const timer = setTimeout(() => {
        void run()
      }, m.delay)
      return {
        abort() {
          aborted = true
          clearTimeout(timer)
          options.onabort()
        },
      }
    }
    const microsoft = url.hostname === 'edge.microsoft.com'
    const text = microsoft ? JSON.parse(options.data)[0] : url.searchParams.get('q')
    const target = url.searchParams.get(microsoft ? 'to' : 'tl')
    const answer = m.answer?.(text) ?? translations[text] ?? '译文 ' + text
    requests.push({
      url: url.href,
      text,
      target,
      anonymous: options.anonymous,
      redirect: options.redirect,
      method: options.method,
      data: options.data,
      headers: options.headers,
    })
    const status = m.fail || 200
    const reply = () => {
      const body =
        url.hostname === 'api.mymemory.translated.net'
          ? { responseStatus: 200, responseData: { translatedText: answer } }
          : microsoft
            ? [{ translations: [{ text: answer, to: target }] }]
            : [[[answer, text]]]
      options.onload({
        responseText: m.response ?? JSON.stringify(body),
        status,
        finalUrl: m.redirect ?? url.href,
      })
    }
    let timer
    if (m.hold) m.held.add(reply)
    else timer = setTimeout(reply, m.delay)
    return {
      abort() {
        m.cancelled++
        if (!m.late) {
          m.held.delete(reply)
          clearTimeout(timer)
        }
        options.onabort()
      },
    }
  }
}
export async function launch() {
  return chromium.launch({
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
  })
}
export async function setup(
  browser,
  {
    html = article,
    url = 'https://fieldnotes.example/moon#article',
    locale = 'zh-CN',
    width = 1280,
    height = 850,
    touch = false,
    csp = false,
    values = {},
    tabStore,
  } = {},
) {
  const ctx = await browser.newContext({
    locale,
    hasTouch: touch,
    isMobile: touch,
    viewport: { width, height },
    reducedMotion: 'reduce',
  })
  const errors = []
  const page = await ctx.newPage()
  await page.exposeFunction('loadFixtureSpeechWorker', () => speechWorkerAsset.toString('base64'))
  if (tabStore) {
    tabStore.set(page, {})
    page.on('close', () => tabStore.delete(page))
    await page.exposeFunction('saveTabState', (state) => {
      tabStore.set(page, state)
    })
    await page.exposeFunction('loadTabStates', () =>
      Object.fromEntries(Array.from(tabStore.values()).entries()),
    )
  }
  const unexpected = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(8000)
  await page.route('**/*', (route) => {
    const req = route.request()
    if (req.isNavigationRequest() && new URL(req.url()).origin === new URL(url).origin) {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: html,
        headers: csp
          ? { 'content-security-policy': "default-src 'none';style-src 'none';base-uri 'none'" }
          : {},
      })
    }
    unexpected.push(req.url())
    return route.abort()
  })
  const host = page.locator('[data-open-translate=userscript]')
  const ball = host.locator('.ot-ball')
  const popup = host.locator('.ot-dialog')
  const controls = page.locator('[data-open-translate=controls]')
  const output = page.locator('article [data-open-translate=translation] .text')
  const button = (name) => popup.getByRole('button', { name, exact: typeof name === 'string' })
  async function reload() {
    if (page.url() !== 'about:blank') {
      values = await page.evaluate(() => window.fixture.values)
      // Navigating to the same hash preserves the JS world. Force a new document.
      await page.reload()
    } else await page.goto(url)
    await page.evaluate(installManager, { values, translations, simulateTabs: !!tabStore })
    await page.evaluate(script)
    await host.locator('.ot-app').waitFor({ state: 'attached' })
  }
  const requests = () => page.evaluate(() => window.fixture.requests)
  const command = (label) => page.evaluate((label) => window.fixture.commands[label](), label)
  const screen = (name) => host.locator('[data-screen="' + name + '"]').waitFor()
  const close = async () => {
    await ctx.close()
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
  }
  await reload()
  return {
    page,
    ctx,
    ball,
    controls,
    popup,
    host,
    output,
    button,
    screen,
    requests,
    command,
    reload,
    close,
  }
}
export async function captureUserscript(browser, dir) {
  const { page, ball, output, screen, close } = await setup(browser, {
    html: example,
    width: 1440,
    height: 940,
  })
  try {
    await ball.click()
    await output.nth(3).waitFor()
    await ball.click({ button: 'right' })
    await screen('quick')
    await page.mouse.move(10, 10)
    await page.screenshot({ path: dir + '/userscript.png', animations: 'disabled' })
  } finally {
    await close()
  }
}
export async function captureTwitter(browser, dir) {
  const { page, ball, close } = await setup(browser, {
    url: 'https://x.com/north/status/1',
    html: await readFile('tests/fixtures/twitter.html', 'utf8'),
    width: 390,
    height: 620,
    touch: true,
    values: { 'ot.preferences.v1': JSON.stringify({ settings: { mode: 'only', scope: 'full' } }) },
  })
  try {
    await page.evaluate(() => {
      window.fixture.answer = (text) =>
        text
          .replace('Here are my top three models.', '目前我最喜欢这三个模型。')
          .replace(' (for brainstorming)', '（用来想点子）')
          .replace('feels faster than', '用起来比')
          .replace(' and ', ' 和 ')
          .replace(/(OTX\d+Q)\.$/, '$1 都快。')
          .replace('Thanks', '谢谢')
          .replace('for the feedback!', '的反馈！')
          .replace('Where do you use it?', '你一般用它做什么？')
          .replace('Can it replace the old one?', '能替代之前的模型吗？')
    })
    await ball.tap()
    await page
      .locator('[data-testid=tweetText]')
      .filter({ hasText: /[\u4E00-\u9FFF]/ })
      .nth(2)
      .waitFor()
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: dir + '/twitter.png', animations: 'disabled', fullPage: true })
  } finally {
    await close()
  }
}

export async function captureMicrosoft(browser, dir) {
  const { page, popup, command, screen, close } = await setup(browser, {
    width: 390,
    height: 838,
    touch: true,
    url: 'https://x.com/field_notes',
    html: await readFile('tests/fixtures/twitter-profile.html', 'utf8'),
    values: {
      'ot.preferences.v1': JSON.stringify({
        settings: { provider: 'bing', target: 'zh-CN', theme: 'light', mode: 'only' },
      }),
    },
  })
  try {
    await command('翻译服务与设置')
    await screen('services')
    await popup.locator('#minute-limit').waitFor()
    await page.evaluate(() => document.fonts.ready)
    await popup.screenshot({ path: dir + '/microsoft.png', animations: 'disabled' })
    await page.keyboard.press('Escape')
    await command('翻译面板')
    await screen('quick')
    await popup.screenshot({ path: dir + '/microsoft-panel.png', animations: 'disabled' })
  } finally {
    await close()
  }
}
