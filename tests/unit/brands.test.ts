import assert from 'node:assert/strict'
import test from 'node:test'
import { maskTerms, translateText } from '../../src/shared/text'
import { protectBrands } from '../../src/shared/brands'
import { normalizeSettings } from '../../src/shared/settings'
import { TranslatorQueue } from '../../src/background/queue'

const google = { source: 'auto', google: true } as const
const local = () => assert.fail('Unexpected provider call')
const names = (text: string) => protectBrands(text, (value) => '[' + value + ']')

test('IPO headlines and short appeals keep company names, direction, emphasis and inline marks', async () => {
  for (const [text, expected] of [
    ['Perplexity IPO before OpenAI. lol', 'Perplexity 比 OpenAI 先上市，哈哈。'],
    ['- Boycott Anthropic.', '- 抵制 Anthropic。'],
    ['Figma IPO before Stripe.', 'Figma 比 Stripe 先上市。'],
    ['OpenAI IPO after Stripe?', 'OpenAI 比 Stripe 晚上市？'],
    ['Shopify goes public before Figma! haha', 'Shopify 比 Figma 先上市！哈哈。'],
    ['• Support Anthropic!', '• 支持 Anthropic！'],
    ['  1) boycott anthropic.  ', '  1) 抵制 Anthropic。  '],
    ['perplexity ipo before openai lol', 'Perplexity 比 OpenAI 先上市，哈哈。'],
    ['⟦0⟧Perplexity⟦1⟧ IPO before ⟦2⟧OpenAI⟦3⟧. lol', '⟦0⟧Perplexity⟦1⟧ 比 ⟦2⟧OpenAI⟦3⟧ 先上市，哈哈。'],
  ]) {
    for (const target of ['zh-CN', 'zh-TW'] as const)
      assert.equal(await translateText(text, local, [], target, 1700, google), expected, text)
  }
})

test('the local grammar declines dates, unknown entities, URLs, other engines and disabled enhancements', async () => {
  const sent: string[] = []
  const echo = async (text: string) => {
    sent.push(text)
    return text
  }
  for (const text of [
    'OpenAI IPO before June?',
    'OpenAI IPO before 2030.',
    'OpenAI IPO before ⟦1⟧.',
    'OpenAI IPO after https://example.com',
    'Support public education.',
    'Boycott @Anthropic.',
    'What if Perplexity IPO before OpenAI?',
    'Boycott Anthropic.\nRead more.',
  ]) {
    const previous = sent.length
    await translateText(text, echo, [], 'zh-CN', 1700, google)
    assert.ok(sent.length > previous, text)
  }
  const text = 'Boycott Anthropic.'
  sent.length = 0
  await translateText(text, echo, [], 'zh-CN', 1700, { source: 'en' })
  await translateText(text, echo, [], 'fr', 1700, google)
  await translateText(text, echo, [], 'zh-CN', 1700, { source: 'fr', google: true })
  await translateText(text, echo, [], 'zh-CN', 1700)
  assert.deepEqual(sent, ['Boycott ⟦0⟧.', text, text, text])
})

test('catalogue uses product and business context without unconditionally locking ordinary words', () => {
  for (const [text, expected] of [
    ['Perplexity acquired Figma.', '[Perplexity] acquired [Figma].'],
    ['Anthropic vs Perplexity', '[Anthropic] vs [Perplexity]'],
    ['Google and Microsoft released a new app.', '[Google] and [Microsoft] released a new app.'],
    [
      'We asked Perplexity about Anthropic’s new model.',
      'We asked [Perplexity] about [Anthropic]’s new model.',
    ],
    ['I use Notion, Stripe and Linear.', 'I use [Notion], [Stripe] and [Linear].'],
    ['Apple hired a Meta executive.', '[Apple] hired a [Meta] executive.'],
    ['Use Claude Code with Cursor for AI coding.', 'Use [Claude Code] with [Cursor] for AI coding.'],
    ['Shopify partners with Stripe.', '[Shopify] partners with [Stripe].'],
    ['I work at Amazon.', 'I work at [Amazon].'],
    ['Try Perplexity Pro.', 'Try [Perplexity] Pro.'],
    ['Figma made a different choice.', '[Figma] made a different choice.'],
  ])
    assert.equal(names(text), expected)
  for (const text of [
    'The anthropic principle',
    'Anthropic reasoning',
    'He stared in perplexity.',
    'Perplexity of a model',
    'Perplexity is a metric in NLP.',
    'Use Data to improve operations.',
    'Paris stock exchange',
    'I like Apple pie.',
    'Use Apple juice.',
    'I saw the Amazon river.',
    'The Cursor moves.',
    'I joined Paris for a walk.',
    'Astra is a name.',
    'Helium and neon are gases.',
    'The United Nations and the Red Cross.',
    'FigmaStyle and preAnthropic are identifiers.',
    '@Anthropic #Perplexity',
    'It was a beautiful spring day.',
  ])
    assert.equal(names(text), text)
})

test('company, cosmology, model metric and ordinary perplexity can coexist in the same passage', async () => {
  const input =
    'Anthropic studied the anthropic principle. We use Perplexity to measure perplexity. He stared in perplexity.'
  const mask = maskTerms(input, [], 'zh-CN', google)
  const pieces = mask.masked.replace(/⟦\d+⟧/g, (k) => '[' + mask.restore(k) + ']')
  assert.equal(
    pieces,
    '[Anthropic] studied the [人择原理]. We use [Perplexity] to measure [困惑度]. He stared in perplexity.',
  )
  assert.equal(await translateText('Anthropic principle', local, [], 'zh-TW', 1700, google), '人擇原理')
  const tech = maskTerms('Perplexity of a language model', [], 'zh-CN', google)
  assert.equal(tech.restore(tech.masked), '困惑度 of a language model')
  assert.equal(
    await translateText(
      'Perplexity',
      local,
      [{ from: 'Perplexity', to: '自定义' }],
      'zh-CN',
      1700,
      google,
    ),
    '自定义',
  )
})

test('automatic protection does not need saved terms and only supplies aliases to the configured service', async () => {
  const s = normalizeSettings({ provider: 'google' })
  const sent: string[] = []
  const queue = new TranslatorQueue(async (job) => {
    sent.push(job.text)
    return job.text === 'OTX0Q works with OTX1Q.' ? 'OTX0Q 与 OTX1Q 合作。' : '普通译文'
  })
  const run = (text: string) => queue.translate({ ...s, text }, 'en', s, new AbortController().signal)
  assert.equal(await run('Perplexity IPO before OpenAI. lol'), 'Perplexity 比 OpenAI 先上市，哈哈。')
  assert.equal(await run('Anthropic works with Figma.'), 'Anthropic 与 Figma 合作。')
  assert.deepEqual(sent, ['OTX0Q works with OTX1Q.'])
  s.enhance = false
  assert.equal(await run('Perplexity IPO before OpenAI. lol'), '普通译文')
  assert.equal(sent.at(-1), 'Perplexity IPO before OpenAI. lol')
})
