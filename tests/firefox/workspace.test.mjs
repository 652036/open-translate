import assert from 'node:assert/strict'
import test from 'node:test'
import { eventually, setup } from './harness.mjs'

test('popup UI renders controls and core workspace routes load without errors', async (t) => {
  const { app, goto, openPopup, evaluate, until, captureScreenshot } = await setup(t)

  // Verify popup.html renders expected UI elements.
  const popup = await openPopup()
  await until(popup, '!!document.querySelector(".popup .big")')
  const popupSummary = await evaluate(
    popup,
    `(() => ({
      hasBrand: !!document.querySelector('.popup header'),
      ctaText: document.querySelector('.popup .big')?.textContent?.trim() ?? '',
      modeButtons: document.querySelectorAll('.popup .mode-row button').length,
      navButtons: document.querySelectorAll('.popup nav button').length,
    }))()`,
  )
  assert.equal(popupSummary.hasBrand, true)
  assert.ok(popupSummary.ctaText.length > 0)
  assert.equal(popupSummary.modeButtons, 2)
  assert.equal(popupSummary.navButtons, 4)
  await captureScreenshot(popup, 'test-results/firefox-popup.png')

  // Verify all core workspace routes render cleanly.
  for (const route of ['text', 'services', 'settings', 'glossary', 'library', 'documents', 'privacy']) {
    await goto(route)
    const heading = await evaluate(app, 'document.querySelector("main h1")?.textContent?.trim() ?? ""')
    assert.ok(heading.length > 0, `Route #${route} should render a non-empty h1`)
  }
})

test('workspace text translation, library bookmark, glossary, and dark theme + English UI persist across reload', async (t) => {
  const { app, command, goto, rpc, calls, evaluate, callFunction, until, captureScreenshot } =
    await setup(t)

  // Translate in #text and bookmark to #library.
  await goto('text')
  await callFunction(app, () => {
    const area = document.querySelector('textarea')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(area, 'Hello morning')
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await callFunction(app, () => {
    document.querySelector('.tool-footer .primary')?.click()
  })
  await until(
    app,
    '(document.querySelector(".translation")?.textContent ?? "").includes("译文 Hello morning")',
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].text, 'Hello morning')

  await callFunction(app, () => {
    document.querySelector('button[title="收藏译文"]')?.click()
  })
  await eventually(async () => (await rpc('items')).length === 1)

  await goto('library')
  await until(app, '!!document.querySelector(".saved")')
  const savedText = await evaluate(app, 'document.querySelector(".saved")?.textContent ?? ""')
  assert.match(savedText, /Hello morning/)

  // Add a glossary term in #glossary.
  await goto('glossary')
  await until(app, 'document.querySelectorAll(".term-form input").length >= 2')
  await callFunction(app, () => {
    const input = document.querySelectorAll('.term-form input')[0]
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, 'translate')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await until(app, 'document.querySelectorAll(".term-form input")[0]?.value === "translate"')
  await callFunction(app, () => {
    const input = document.querySelectorAll('.term-form input')[1]
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, '翻译')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await until(app, 'document.querySelectorAll(".term-form input")[1]?.value === "翻译"')
  await callFunction(app, () => {
    document.querySelector('.term-form [type=submit]')?.click()
  })
  await until(app, '!!document.querySelector(".term-item")')
  await eventually(async () => (await rpc('config')).settings.glossary.length === 1)

  // Switch theme to dark and UI language to English in #settings, then reload and verify persistence.
  await goto('settings')
  await callFunction(app, () => {
    const buttons = Array.from(document.querySelectorAll('main button'))
    buttons.find((b) => b.textContent?.trim() === '深色')?.click()
    buttons.find((b) => b.textContent?.trim() === 'English')?.click()
  })
  await until(
    app,
    'document.documentElement.lang === "en" && document.documentElement.dataset.theme === "dark"',
  )
  await command('browsingContext.reload', { context: app, wait: 'complete' })
  await until(
    app,
    'document.documentElement.lang === "en" && document.documentElement.dataset.theme === "dark"',
  )
  const heading = await evaluate(
    app,
    'Array.from(document.querySelectorAll("main h1")).find((h) => h.offsetParent !== null)?.textContent?.trim() ?? ""',
  )
  assert.match(heading, /Reading & controls/i)
  await captureScreenshot(app, 'test-results/firefox-workspace-dark.png')
})
