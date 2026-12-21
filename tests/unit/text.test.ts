import test from 'node:test'
import assert from 'node:assert/strict'
import { chunks, maskTerms, translateText } from '../../src/shared/text'
import {
  defaults,
  importPreferences,
  matchingRule,
  normalizeDomain,
  normalizeSettings,
  portable,
} from '../../src/shared/settings'
import { identify, isTargetText, normalizeLang, scriptLang, type Lang } from '../../src/shared/languages'
import { validEndpoint, originPattern } from '../../src/shared/catalog'

test('chunking is lossless and bounded by bytes without splitting markers or Unicode', () => {
  const text = ' A long sentence. 繁體中文和简体中文。 🍀 ⚡️ 終了！⟦2324⟧\n'.repeat(80)
  for (const limit of [32, 65, 100, 480, 1700]) {
    const parts = chunks(text, limit)
    assert.equal(parts.join(''), text)
    for (const part of parts) {
      assert.ok(Buffer.byteLength(part) <= limit)
      assert.doesNotMatch(part.replaceAll('⟦2324⟧', ''), /[⟦⟧]/)
      assert.equal(part, Buffer.from(part).toString())
    }
  }
})

test('glossary respects longest phrase, boundaries, literal regex, target language and URLs', () => {
  const text = 'Open Source for OPEN, reopen C++ and ⟦0⟧ at https://example.org/x or test@example.org'
  const terms = [
    { from: 'Open', to: '打开' },
    { from: 'Open Source', to: '开源' },
    { from: 'C++', to: 'C 加加' },
  ]
  const { masked, restore } = maskTerms(
    text,
    [...terms, { from: 'for', to: 'pour', target: 'fr' }],
    'zh-CN',
  )
  assert.doesNotMatch(masked, /example|C\+\+|Open Source/)
  assert.equal(
    restore(masked),
    '开源 for 打开, reopen C 加加 and ⟦0⟧ at https://example.org/x or test@example.org',
  )
})

test('untrusted long numeric markers cannot break placeholder allocation', () => {
  const existing = '⟦' + '9'.repeat(300) + '⟧'
  const { masked, restore } = maskTerms(
    existing + ' link text',
    [
      { from: 'link', to: '链接' },
      { from: 'text', to: '文字' },
    ],
    'zh-CN',
  )
  assert.equal(restore(masked), existing + ' 链接 文字')
})

test('a lost formatting marker triggers a safe run-by-run retry', async () => {
  const values: string[] = []
  const t = await translateText(
    ' Read ⟦0⟧the guide⟦1⟧! ',
    async (x) => {
      values.push(x)
      return x.includes('⟦') ? '坏结果' : x === 'Read' ? '阅读' : '指南'
    },
    [],
    'zh-CN',
    320,
  )
  assert.equal(t, ' 阅读 ⟦0⟧指南⟦1⟧! ')
  assert.equal(values.length, 3)
})

test('glossary-only text and protected tokens stay local', async () => {
  const value = await translateText(
    '⟦0⟧Open Translate!',
    async () => assert.fail('unexpected HTTP call'),
    [{ from: 'Open Translate', to: '开译' }],
    'zh-CN',
    480,
  )
  assert.equal(value, '⟦0⟧开译!')
})
test('site rules use exact hosts, then the longest wildcard at a domain boundary', () => {
  const rules = normalizeSettings({
    rules: [
      { domain: '*.example.com', action: 'auto' },
      { domain: '*.news.example.com', action: 'never' },
      { domain: 'https://en.news.example.com/a', action: 'manual' },
      { domain: '*', action: 'auto' },
    ],
  }).rules
  assert.equal(rules.length, 3)
  assert.equal(matchingRule(rules, 'en.news.example.com')?.action, 'manual')
  assert.equal(matchingRule(rules, 'fr.news.example.com')?.action, 'never')
  assert.equal(matchingRule(rules, 'docs.example.com')?.action, 'auto')
  assert.equal(matchingRule(rules, 'evilexample.com'), undefined)
  assert.equal(matchingRule(rules, 'example.com'), undefined)
  assert.equal(normalizeDomain('https://bücher.example:8080/'), 'xn--bcher-kva.example')
  assert.equal(normalizeDomain('javascript:alert(1)'), '')
})
test('portability omits server settings and refuses to enable automatic data transfer', () => {
  const current = normalizeSettings({
    ...defaults(),
    provider: 'custom',
    profiles: { custom: { url: 'https://private.example/v1' } },
  })
  assert.doesNotMatch(JSON.stringify(portable(current)), /private\.example/)
  const next = importPreferences(
    {
      version: 1,
      preferences: {
        provider: 'openai',
        profiles: {},
        rules: [{ domain: 'x.org', action: 'auto' }],
        subtitles: true,
        tripleSpace: true,
        hover: true,
      },
    },
    current,
  )
  assert.equal(next.provider, 'custom')
  assert.equal(next.profiles.custom?.url, 'https://private.example/v1')
  assert.equal(next.rules[0].action, 'manual')
  assert.equal(next.subtitles || next.hover || next.tripleSpace, false)
  assert.throws(() => importPreferences({}, current))
})
test('settings reject arbitrary keys and unsafe style or endpoint data', () => {
  const s = normalizeSettings({
    accent: 'red;display:none',
    provider: 'toString',
    scale: 999,
    profiles: { custom: { url: 'http://example.com/translate', key: 'secret' } },
  })
  assert.equal(s.accent, defaults().accent)
  assert.equal(s.provider, 'google')
  assert.equal(s.scale, 160)
  assert.doesNotMatch(JSON.stringify(s), /secret|example\.com/)
  for (const url of [
    'file:///abc',
    'http://192.168.1.1/api',
    'https://a:b@example.com',
    'https://api.example.com/?token=x',
    'javascript:1',
    'http://localhost.example.org',
  ])
    assert.equal(validEndpoint(url), false, url)
  for (const url of [
    'https://service.example/api',
    'http://localhost:8080',
    'http://127.0.0.1:5000/translate',
    'http://[::1]:8000/',
  ])
    assert.equal(validEndpoint(url), true)
  assert.equal(originPattern('http://localhost:5000/translate'), 'http://localhost/*')
})
test('language hints do not discard Japanese text with kanji or mixed English', () => {
  assert.equal(normalizeLang('zh-Hant-HK'), 'zh-TW')
  assert.equal(normalizeLang('pt_BR'), 'pt')
  assert.equal(isTargetText('这是中文。', 'zh-CN'), true)
  assert.equal(isTargetText('日本語です。', 'zh-CN'), false)
  assert.equal(isTargetText('今日は', 'zh-CN'), false)
  assert.equal(isTargetText('The word 中文 is written with two characters', 'zh-CN'), false)
})
test('large dictionaries prefer language-specific translations and cannot consume protected text', () => {
  const list = Array.from({ length: 1996 }, (_, i) => ({ from: 'alpha' + i + 'x', to: 'beta' + i }))
  const terms = [
    ...list,
    { from: 'New York', to: '纽约' },
    { from: 'New', to: '新' },
    { from: 'New York', to: '紐約', target: 'zh-TW' as const },
    { from: 'at https://site.example', to: 'wrong' },
  ]
  const text = '⟦ 0 ⟧ alpha1995x New York at https://site.example'
  for (const target of ['zh-CN', 'zh-TW'] as const) {
    const { masked, restore } = maskTerms(text, terms, target)
    assert.doesNotMatch(masked, /alpha|https/)
    assert.equal(
      restore(masked),
      '⟦ 0 ⟧ beta1995 ' + (target === 'zh-CN' ? '纽约' : '紐約') + ' at https://site.example',
    )
  }
  const large = 'a'.repeat(30000)
  assert.equal(maskTerms(large, terms, 'zh-CN').masked, large)
})

test('Minute limits are optional independent positive integers and imports cannot change caption sharing', () => {
  const safe = normalizeSettings({
    pageCaptions: false,
    captionPreload: false,
    minuteLimits: { google: 17, bing: 2 },
  })
  assert.deepEqual(safe.minuteLimits, { google: 17, bing: 2 })
  for (const bad of [0, '3', -2, 1.75, Infinity, NaN, 1e22]) {
    assert.deepEqual(normalizeSettings({ minuteLimits: { google: bad, bing: bad } }).minuteLimits, {})
  }
  const imported = importPreferences({ version: 1, preferences: portable(defaults()) }, safe)
  assert.equal(imported.pageCaptions, false)
  assert.equal(imported.captionPreload, false)
  assert.deepEqual(imported.minuteLimits, safe.minuteLimits)
})

test('mixed-script English with isolated Japanese or Korean terms is not skipped or misclassified', async () => {
  const jaMixed =
    'This English article explains the word ありがとう and how it is used in daily conversation.'
  const jaKatakanaMixed = 'We watched a new アニメ episode after dinner with friends yesterday.'
  const koMixed = 'The Korean greeting 안녕하세요 is one of the first phrases travelers learn.'
  const koLoanMixed = 'Many people enjoy eating 김치 alongside barbecue dishes in restaurants.'

  for (const text of [jaMixed, jaKatakanaMixed]) {
    assert.equal(scriptLang(text), undefined)
    assert.equal(isTargetText(text, 'ja'), false)
    assert.equal(isTargetText(text, 'ja', 'en'), false)
    assert.equal(isTargetText(text, 'ja', 'ja'), false)
    assert.notEqual(await identify(text), 'ja')
    assert.notEqual(await identify(text, 'en'), 'ja')
    assert.notEqual(await identify(text, 'ja'), 'ja')
  }

  for (const text of [koMixed, koLoanMixed]) {
    assert.equal(scriptLang(text), undefined)
    assert.equal(isTargetText(text, 'ko'), false)
    assert.equal(isTargetText(text, 'ko', 'en'), false)
    assert.equal(isTargetText(text, 'ko', 'ko'), false)
    assert.notEqual(await identify(text), 'ko')
    assert.notEqual(await identify(text, 'en'), 'ko')
    assert.notEqual(await identify(text, 'ko'), 'ko')
  }

  // Native Japanese and Korean (including short Latin technical terms) still classify as ja/ko.
  assert.equal(isTargetText('日本語の文章を正しく判定します。', 'ja'), true)
  assert.equal(isTargetText('JavaScriptの配列メソッド', 'ja'), true)
  assert.equal(isTargetText('東京都', 'ja', 'ja'), true)
  assert.equal(isTargetText('東京都', 'ja'), false)
  assert.equal(isTargetText('東京都', 'zh-CN', 'ja'), false)
  assert.equal(await identify('日本語の文章を正しく判定します。', 'en'), 'ja')

  assert.equal(isTargetText('한국어 문장을 정확하게 판별합니다.', 'ko'), true)
  assert.equal(isTargetText('React 컴포넌트 렌더링', 'ko'), true)
  assert.equal(await identify('한국어 문장을 정확하게 판별합니다.', 'en'), 'ko')
})

test('shared-script languages skip native pages with matching hints and respect compatible hints in identify', async () => {
  const samples: ReadonlyArray<{ lang: Lang; text: string; mismatchedHint: Lang; defaultLang: Lang }> = [
    {
      lang: 'fa',
      text: 'این یک متن فارسی برای بررسی تشخیص زبان است.',
      mismatchedHint: 'ar',
      defaultLang: 'ar',
    },
    {
      lang: 'ur',
      text: 'یہ اردو زبان میں لکھا گیا ایک نمونہ جملہ ہے۔',
      mismatchedHint: 'ar',
      defaultLang: 'ar',
    },
    {
      lang: 'bg',
      text: 'Българският език е официален език в България.',
      mismatchedHint: 'ru',
      defaultLang: 'ru',
    },
    {
      lang: 'sr',
      text: 'Српски језик се пише ћирилицом и латиницом.',
      mismatchedHint: 'ru',
      defaultLang: 'ru',
    },
    {
      lang: 'mn',
      text: 'Монгол хэл нь Монгол Улсын албан ёсны хэл юм.',
      mismatchedHint: 'ru',
      defaultLang: 'ru',
    },
    {
      lang: 'kk',
      text: 'Қазақ тілі Қазақстан Республикасының мемлекеттік тілі.',
      mismatchedHint: 'uk',
      defaultLang: 'uk',
    },
    {
      lang: 'ne',
      text: 'नेपाली भाषा नेपालको आधिकारिक भाषा हो।',
      mismatchedHint: 'hi',
      defaultLang: 'hi',
    },
    {
      lang: 'mr',
      text: 'मराठी ही महाराष्ट्राची राजभाषा आहे.',
      mismatchedHint: 'hi',
      defaultLang: 'hi',
    },
  ]

  for (const { lang, text, mismatchedHint, defaultLang } of samples) {
    assert.equal(isTargetText(text, lang, lang), true, `native ${lang} with matching hint should skip`)
    assert.equal(
      isTargetText(text, lang, `${lang}-XX`),
      true,
      `native ${lang} with regional hint should skip`,
    )
    assert.equal(
      isTargetText(text, lang, mismatchedHint),
      false,
      `${lang} target with mismatched ${mismatchedHint} hint should translate`,
    )
    assert.equal(isTargetText(text, lang), false, `${lang} target without hint should not skip`)
    assert.equal(
      isTargetText('This is an English paragraph on a foreign page.', lang, lang),
      false,
      `English text on ${lang} page should translate`,
    )
    assert.equal(await identify(text, lang), lang, `identify should prefer compatible ${lang} hint`)
    assert.equal(
      await identify(text, 'en'),
      defaultLang,
      `identify should ignore script-incompatible hint for ${lang}`,
    )
  }

  // Cross-language Arabic page translated into Persian must not skip.
  assert.equal(isTargetText('هذا نص عربي يجب ترجمته إلى الفارسية.', 'fa', 'ar'), false)
})

test('identify only short-circuits chrome.i18n.detectLanguage on dominant single-language scripts', async () => {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  let calls = 0
  ;(globalThis as { chrome?: unknown }).chrome = {
    i18n: {
      detectLanguage: async (text: string) => {
        calls++
        if (text.includes('ありがとう') || text.includes('안녕하세요')) {
          return { isReliable: true, languages: [{ language: 'en', percentage: 95 }] }
        }
        if (text.includes('فارسی')) {
          return { isReliable: false, languages: [{ language: 'ar', percentage: 60 }] }
        }
        return { isReliable: true, languages: [{ language: 'fa', percentage: 99 }] }
      },
    },
  }
  try {
    // Dominant single-language scripts short-circuit before chrome.i18n.detectLanguage.
    assert.equal(await identify('こんにちは世界'), 'ja')
    assert.equal(await identify('안녕하세요 반갑습니다'), 'ko')
    assert.equal(await identify('สวัสดีชาวโลก'), 'th')
    assert.equal(await identify('שלום עולם'), 'he')
    assert.equal(await identify('Γεια σου κόσμε'), 'el')
    assert.equal(calls, 0)

    // Mixed-script English with isolated kana/Hangul calls detectLanguage instead of short-circuiting.
    assert.equal(await identify('The Japanese word ありがとう means thank you in English.'), 'en')
    assert.equal(await identify('The Korean word 안녕하세요 means hello in English.'), 'en')
    assert.equal(calls, 2)

    // Unreliable browser detection falls back to script-compatible page hint instead of script default.
    assert.equal(await identify('این یک متن فارسی است.', 'fa'), 'fa')
    assert.equal(calls, 3)

    // Reliable browser detection is still respected for shared-script text.
    assert.equal(await identify('سلام دنیا و خوش آمدید.', 'ar'), 'fa')
    assert.equal(calls, 4)
  } finally {
    if (prevChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
    else (globalThis as { chrome?: unknown }).chrome = prevChrome
  }
})
