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
import { isTargetText, normalizeLang } from '../../src/shared/languages'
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

test('glossary respects Unicode word boundaries across scripts, NFD marks, surrogate pairs and unspaced CJK', () => {
  // French, German, Russian, and accented English words must not be corrupted by substring terms.
  const { masked: euroMasked, restore: euroRestore } = maskTerms(
    'La société parle darüber, Мир и Мировой, café, naïve, crème, façade, and мир.',
    [
      { from: 'soci', to: 'BAD' },
      { from: 't', to: 'BAD' },
      { from: 'dar', to: 'BAD' },
      { from: 'ber', to: 'BAD' },
      { from: 'мир', to: 'peace' },
      { from: 'caf', to: 'BAD' },
      { from: 'na', to: 'BAD' },
      { from: 'cr', to: 'BAD' },
      { from: 'fa', to: 'BAD' },
      { from: 'ade', to: 'BAD' },
      { from: 'café', to: 'coffeehouse' },
    ],
    'en',
  )
  assert.equal(
    euroRestore(euroMasked),
    'La société parle darüber, peace и Мировой, coffeehouse, naïve, crème, façade, and peace.',
  )

  // NFD decomposed text (base letter + combining mark) stays intact as one word.
  const nfd = 'Visit cafe\u0301 and cafe today'
  const { masked: nfdMasked, restore: nfdRestore } = maskTerms(
    nfd,
    [{ from: 'cafe', to: '咖啡馆' }],
    'zh-CN',
  )
  assert.equal(nfdRestore(nfdMasked), 'Visit cafe\u0301 and 咖啡馆 today')

  // Astral-plane Unicode letters (UTF-16 surrogate pairs) enforce word boundaries properly.
  const astral = '𐐀cat cat𐐀 𐐀 cat 🍀cat'
  const { masked: astralMasked, restore: astralRestore } = maskTerms(
    astral,
    [
      { from: 'cat', to: '猫' },
      { from: '𐐀', to: 'LETTER' },
    ],
    'zh-CN',
  )
  assert.equal(astralRestore(astralMasked), '𐐀cat cat𐐀 LETTER 猫 🍀猫')

  // Unspaced CJK and Southeast Asian scripts still match glossary terms inside continuous text.
  const { masked: cjkMasked, restore: cjkRestore } = maskTerms(
    '使用人工智能技术、東京タワーを見る、ภาษาไทยดี',
    [
      { from: '人工智能', to: 'AI' },
      { from: '東京', to: 'Tokyo' },
      { from: 'タワー', to: 'Tower' },
      { from: 'ไทย', to: 'Thai' },
    ],
    'en',
  )
  assert.equal(cjkRestore(cjkMasked), '使用AI技术、TokyoTowerを見る、ภาษาThaiดี')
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
