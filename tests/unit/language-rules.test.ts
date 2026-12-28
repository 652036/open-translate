import assert from 'node:assert/strict'
import test from 'node:test'
import {
  defaults,
  importPreferences,
  languageRuleAction,
  normalizeSettings,
  shouldAutoTranslatePage,
  updateLanguageRule,
} from '../../src/shared/settings'
import { detectPageLanguage, detectPageLanguageSync } from '../../src/shared/languages'
import type { Config } from '../../src/shared/messages'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM } from './helpers/happy-dom'

test('normalizeSettings deduplicates, validates against langCodes, and enforces mutual exclusivity', () => {
  const normalized = normalizeSettings({
    alwaysTranslateLanguages: ['ja', 'ja', 'invalid-code', 'de', 'en', 123],
    neverTranslateLanguages: ['en', 'en', 'bogus', 'fr'],
  })
  assert.deepEqual(normalized.neverTranslateLanguages, ['en', 'fr'])
  // 'en' appears in both lists, so neverTranslateLanguages wins as the safer default.
  assert.deepEqual(normalized.alwaysTranslateLanguages, ['ja', 'de'])
  assert.equal(normalized.autoTranslate, false)
})

test('updateLanguageRule and languageRuleAction enforce mutual exclusivity', () => {
  let state = defaults('en-US')
  assert.equal(languageRuleAction(state, 'ja'), 'default')

  state = { ...state, ...updateLanguageRule(state, 'ja', 'always') }
  assert.deepEqual(state.alwaysTranslateLanguages, ['ja'])
  assert.deepEqual(state.neverTranslateLanguages, [])
  assert.equal(languageRuleAction(state, 'ja'), 'always')

  state = { ...state, ...updateLanguageRule(state, 'ja', 'never') }
  assert.deepEqual(state.alwaysTranslateLanguages, [])
  assert.deepEqual(state.neverTranslateLanguages, ['ja'])
  assert.equal(languageRuleAction(state, 'ja'), 'never')

  state = { ...state, ...updateLanguageRule(state, 'ja', 'always') }
  assert.deepEqual(state.alwaysTranslateLanguages, ['ja'])
  assert.deepEqual(state.neverTranslateLanguages, [])

  state = { ...state, ...updateLanguageRule(state, 'ja', 'default') }
  assert.deepEqual(state.alwaysTranslateLanguages, [])
  assert.deepEqual(state.neverTranslateLanguages, [])
  assert.equal(languageRuleAction(state, 'ja'), 'default')
})

test('importPreferences preserves current alwaysTranslateLanguages and blocks imported auto-translate languages', () => {
  const current = {
    ...defaults('en-US'),
    alwaysTranslateLanguages: ['ja' as const],
    neverTranslateLanguages: ['en' as const],
  }
  const imported = importPreferences(
    {
      version: 1,
      preferences: {
        alwaysTranslateLanguages: ['de', 'fr', 'ko'],
        neverTranslateLanguages: ['ja', 'es'],
      },
    },
    current,
  )
  assert.deepEqual(imported.alwaysTranslateLanguages, ['ja'])
  // 'ja' is preserved in alwaysTranslateLanguages, so it is excluded from imported neverTranslateLanguages.
  assert.deepEqual(imported.neverTranslateLanguages, ['es'])
})

test('shouldAutoTranslatePage enforces strict precedence: domain rule > never list > target match > always list', () => {
  const settings = {
    target: 'zh-CN' as const,
    alwaysTranslateLanguages: ['ja' as const, 'zh-CN' as const, 'de' as const],
    neverTranslateLanguages: ['en' as const],
  }
  // 1. Explicit domain rules always win
  assert.equal(shouldAutoTranslatePage(settings, { domain: 'example.com', action: 'auto' }, 'en'), true)
  assert.equal(
    shouldAutoTranslatePage(settings, { domain: 'example.com', action: 'manual' }, 'ja'),
    false,
  )
  assert.equal(
    shouldAutoTranslatePage(settings, { domain: 'example.com', action: 'never' }, 'ja'),
    false,
  )
  // 2. Never-translate language list
  assert.equal(shouldAutoTranslatePage(settings, undefined, 'en'), false)
  // 3. Target-language match
  assert.equal(shouldAutoTranslatePage(settings, undefined, 'zh-CN'), false)
  // 4. Always-translate language list
  assert.equal(shouldAutoTranslatePage(settings, undefined, 'ja'), true)
  assert.equal(shouldAutoTranslatePage(settings, undefined, 'de'), true)
  assert.equal(shouldAutoTranslatePage(settings, undefined, 'fr'), false)
  assert.equal(shouldAutoTranslatePage(settings, undefined, undefined), false)
})

test('detectPageLanguage uses HTML lang when compatible, and falls back to script profiling or chrome.i18n.detectLanguage when missing or conflicting', async () => {
  // Compatible HTML lang returns synchronously
  assert.deepEqual(
    detectPageLanguageSync('de-DE', 'Das ist ein deutscher Artikel über Webentwicklung.'),
    { lang: 'de', needsAsync: false },
  )

  // Missing lang with unambiguous script (Japanese kana) resolves synchronously
  assert.deepEqual(
    detectPageLanguageSync('', 'これは日本語のニュース記事です。今日の天気は晴れです。'),
    { lang: 'ja', needsAsync: false },
  )

  // Conflicting lang="en" with Japanese body text resolves to 'ja'
  assert.deepEqual(detectPageLanguageSync('en', 'これは日本語のページです。英語ではありません。'), {
    lang: 'ja',
    needsAsync: false,
  })

  // Conflicting lang="en" with Russian Cyrillic text falls back to script profiling ('ru')
  assert.equal(
    await detectPageLanguage('en', 'Это статья на русском языке о современных технологиях.'),
    'ru',
  )

  // Missing lang with Traditional Chinese Han falls back to 'zh-TW'
  assert.equal(await detectPageLanguage('', '這是繁體中文網頁內容，討論網路與電腦設計問題。'), 'zh-TW')

  // Missing lang with Latin text and no chrome.i18n.detectLanguage returns undefined (avoids false guess)
  assert.equal(
    await detectPageLanguage('', 'Ceci est un article en français sur la science moderne.'),
    undefined,
  )

  // With chrome.i18n.detectLanguage available, missing lang with Latin text uses browser detection
  const chromeEnv = installChromeFake()
  try {
    ;(
      chromeEnv.chrome.i18n as {
        detectLanguage?: (
          text: string,
        ) => Promise<{ isReliable: boolean; languages: Array<{ language: string; percentage: number }> }>
      }
    ).detectLanguage = async () => ({
      isReliable: true,
      languages: [{ language: 'de', percentage: 96 }],
    })
    assert.equal(
      await detectPageLanguage('', 'Dies ist ein deutscher Absatz über künstliche Intelligenz.'),
      'de',
    )
  } finally {
    chromeEnv.restore()
  }
})

test('samplePageText bounds output and skips hidden, editable, code, and own elements', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/sample' })
  try {
    document.body.innerHTML = `
      <main>
        <p>Visible Japanese text: こんにちは世界、これは表示されている本文です。</p>
        <p hidden>Hidden paragraph that must be ignored.</p>
        <p style="display: none">Display none text that must be ignored.</p>
        <p style="visibility: hidden">Visibility hidden text that must be ignored.</p>
        <p aria-hidden="true">Aria hidden text that must be ignored.</p>
        <div contenteditable="true">Editable draft text that must be ignored.</div>
        <textarea>Textarea content that must be ignored.</textarea>
        <code>const ignoredCode = true;</code>
        <div data-open-translate="controls">Own UI text that must be ignored.</div>
      </main>
    `
    const { samplePageText } = await import('../../src/content/page-language')
    const sample = samplePageText(120)
    assert.ok(sample.includes('Visible Japanese text'))
    assert.ok(!sample.includes('Hidden paragraph'))
    assert.ok(!sample.includes('Display none'))
    assert.ok(!sample.includes('Visibility hidden'))
    assert.ok(!sample.includes('Aria hidden'))
    assert.ok(!sample.includes('Editable draft'))
    assert.ok(!sample.includes('Textarea content'))
    assert.ok(!sample.includes('ignoredCode'))
    assert.ok(!sample.includes('Own UI text'))
    assert.ok(sample.length <= 120)
  } finally {
    await dom.restore()
  }
})

test('mountPage auto-translates matching always-translate language, respects consent/domain override/manual stop, and re-evaluates on SPA route change', async () => {
  const dom = installHappyDOM({ url: 'https://news.example.jp/article-1' })
  const chromeEnv = installChromeFake()
  try {
    let config: Config = {
      settings: {
        ...defaults('zh-CN'),
        target: 'zh-CN',
        alwaysTranslateLanguages: ['ja'],
        neverTranslateLanguages: ['en'],
      },
      approved: true,
      configured: [],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      if (m.type === 'translate') return { ok: true, value: { text: '这是翻译后的中文段落。' } }
      return { ok: true, value: true }
    })

    // Conflicting HTML lang="en" on a Japanese page -> hybrid detection resolves 'ja'
    document.documentElement.lang = 'en'
    document.body.innerHTML = `
      <main>
        <p style="visibility: visible">これは日本語の記事本文です。自動翻訳のテストを行っています。</p>
      </main>
    `

    const { mountPage } = await import('../../src/content/page')
    const action = await mountPage()
    assert.ok(action)
    await flush(20)

    const s1 = await action('status')
    assert.equal(s1.detected, 'ja')
    assert.equal(s1.running, true, 'Japanese page should auto-translate via alwaysTranslateLanguages')

    // Manually stop translation on current route
    const stopped = await action('stop')
    assert.equal(stopped.running, false)

    // Mutating root lang on the SAME route must NOT auto-restart after manual stop
    document.documentElement.lang = 'ja'
    await flush(20)
    const afterLangMutation = await action('status')
    assert.equal(afterLangMutation.running, false, 'manual stop must hold on current route')

    // Navigating to a new SPA route clears manual stop and re-evaluates language
    history.pushState({}, '', '/article-2')
    window.dispatchEvent(new Event('popstate'))
    await flush(25)
    const afterRoute = await action('status')
    assert.equal(afterRoute.running, true, 'SPA route change should re-evaluate and auto-translate')

    // Setting an explicit domain rule to 'manual' prevents language-based auto-translation on next route
    await action('stop')
    config = {
      ...config,
      settings: {
        ...config.settings,
        rules: [{ domain: 'news.example.jp', action: 'manual' }],
      },
    }
    await action('settings', true)
    history.pushState({}, '', '/article-3')
    window.dispatchEvent(new Event('popstate'))
    await flush(25)
    const afterManualDomain = await action('status')
    assert.equal(
      afterManualDomain.running,
      false,
      'explicit domain manual rule must override language list',
    )
  } finally {
    await dom.restore()
    chromeEnv.restore()
  }
})

test('mountPage does not auto-translate without provider consent even when language is in alwaysTranslateLanguages', async () => {
  const dom = installHappyDOM({ url: 'https://unapproved.example.jp/' })
  const chromeEnv = installChromeFake()
  try {
    const config: Config = {
      settings: {
        ...defaults('zh-CN'),
        target: 'zh-CN',
        alwaysTranslateLanguages: ['ja'],
      },
      approved: false,
      configured: [],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      return { ok: true, value: true }
    })
    document.documentElement.lang = 'ja'
    document.body.innerHTML = `<main><p style="visibility: visible">これは日本語の本文です。</p></main>`
    const { mountPage } = await import('../../src/content/page')
    const action = await mountPage()
    assert.ok(action)
    await flush(20)
    const state = await action('status')
    assert.equal(state.detected, 'ja')
    assert.equal(state.running, false, 'must not auto-translate without provider consent')
  } finally {
    await dom.restore()
    chromeEnv.restore()
  }
})
