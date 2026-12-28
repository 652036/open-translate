import assert from 'node:assert/strict'
import test from 'node:test'
import { maskTerms, translateText } from '../../src/shared/text'
import { protectBrands, protectTechnical } from '../../src/shared/brands'
import { normalizeSettings } from '../../src/shared/settings'
import { TranslatorQueue } from '../../src/background/queue'

const google = { source: 'auto', webMT: true } as const
const local = () => assert.fail('Unexpected provider call')
const names = (text: string) => protectBrands(text, (value) => '[' + value + ']')

test('Former employer labels use the public catalogue only in bios and retain composite emoji', async () => {
  const text = 'ex. spotify, netflix | I build tools 👨‍💻'
  const sent: string[] = []
  const s = normalizeSettings({ provider: 'bing', target: 'zh-CN', source: 'auto' })
  const queue = new TranslatorQueue(async (job) => {
    assert.equal(job.webBio, undefined)
    sent.push(job.text)
    return job.text.replace('I build tools', '我开发工具')
  })
  const run = (webBio: boolean) =>
    queue.translate({ ...s, text, webBio }, 'en', s, new AbortController().signal)
  assert.equal(await run(true), '曾任职于 Spotify、Netflix | 我开发工具 👨‍💻')
  assert.doesNotMatch(sent[0], /spotify|netflix|👨|💻/i)
  assert.match(await run(false), /^ex\./)
  assert.equal(sent.length, 2)
  for (const input of [
    'An ex. of the problem',
    'ex. apple pie',
    'ex. Amazon rainforest',
    'ex. apple, pear',
    'ex. new words',
  ]) {
    const { masked, restore } = maskTerms(input, [], 'zh-CN', { ...google, webBio: true })
    assert.equal(restore(masked), input)
  }
  assert.equal(
    await translateText('ex. spotify, netflix', local, [], 'zh-TW', 1700, { ...google, webBio: true }),
    '曾任職於 Spotify、Netflix',
  )
})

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
  await translateText(text, echo, [], 'zh-CN', 1700, { source: 'fr', webMT: true })
  await translateText(text, echo, [], 'zh-CN', 1700)
  assert.deepEqual(sent, ['Boycott ⟦0⟧.', 'Boycott OTX0Q.', text, text])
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

test('New product combinations and technical roles survive markup and do not require a glossary', () => {
  for (const text of [
    'Gemini Agent just sent a reminder.',
    'I tried gemini agent yesterday.',
    'I asked Gemini Agent to review this. Gemini read it.',
    'Gemini ⟦0⟧Agent⟦1⟧ can help.',
    '⟦0⟧Gemini⟦1⟧ Agent runs here.',
    'Our NorthwindAI Agent uses the Orion42 SDK.',
    'The AI agent and the LLM Agent can share an API.',
    'Install OpenAI Agents SDK with MCP.',
    'Try Gemini Developer API in your next project.',
    'Run the script with Claude Code CLI.',
    'Agent Mode',
    'Use an autonomous agent to review the code.',
  ]) {
    const x = maskTerms(text, [], 'zh-CN', google)
    assert.doesNotMatch(
      x.masked,
      /\b(?:Gemini|agents?|NorthwindAI|Orion42|API|SDK|CLI|MCP|OpenAI|Claude)\b/i,
      text,
    )
    assert.equal(x.restore(x.masked), text)
  }
  const glossary = maskTerms(
    'Use Gemini Agent today.',
    [{ from: 'Gemini Agent', to: '项目代号' }],
    'zh-CN',
    google,
  )
  assert.equal(glossary.restore(glossary.masked), 'Use 项目代号 today.')
})

test('Ordinary professions, astronomy, adjectives and verbs keep their normal senses', () => {
  for (const text of [
    'The zodiac sign Gemini appears on this chart.',
    'I am a Gemini.',
    'A real estate agent helped me buy this house.',
    'Travel Agent of the Year',
    'The AI can prompt you to check with a travel agent.',
    'Contact Agent Smith about the new AI system.',
    'The Secret Agent and a federal agent caught the spy.',
    'An insurance agent got a prompt reply.',
    'The cleaning agent removed the stain.',
    'She has real insight into the problem.',
    'Tool calls prompt users for confirmation.',
  ]) {
    const x = maskTerms(text, [], 'zh-CN', google)
    assert.equal(x.masked, text, text)
  }
  for (const text of [
    'The CLI prompts users to sign in.',
    'The Gemini Agent prompts users to confirm.',
    'This OpenAI API prompts users to log in.',
    'Each tool call prompts Gemini Agent to respond.',
    'API errors prompt developers to retry.',
    'Thanks for the prompt fix in the API.',
    'We need a prompt patch for the CLI.',
    'Appreciate the prompt update on the LLM deployment.',
    'Thanks for the prompt review of the SDK pull request.',
  ]) {
    const x = maskTerms(text, [], 'zh-CN', google)
    assert.match(x.masked, /\bprompts?\b/i, text)
    assert.equal(x.restore(x.masked), text, text)
  }
  for (const text of [
    'The ⟦0⟧ prompts users to confirm.',
    'This ⟦0⟧ prompts users to log in.',
    'Each tool call prompts ⟦1⟧.',
  ]) {
    const masked = protectTechnical(text, () => '[MASKED]', true, true)
    assert.equal(masked, text, text)
  }
  for (const text of [
    'We build AI agents with custom prompts.',
    'The LLM system prompt is stored in JSON.',
    'This prompt works well with Claude API.',
    'Prompt engineering improves LLM accuracy.',
    '## Prompts',
  ]) {
    const x = maskTerms(text, [], 'zh-CN', google)
    assert.doesNotMatch(x.masked, /\bprompts?\b/i, text)
    assert.equal(x.restore(x.masked), text, text)
  }
  const mixed = maskTerms(
    'The AI agent helped an insurance agent. Gemini is a zodiac sign.',
    [],
    'zh-CN',
    google,
  )
  assert.match(mixed.masked, /^The ⟦\d+⟧ helped an insurance agent\. Gemini is a zodiac sign\.$/)
  const name = maskTerms('A new agent is ready.', [], 'zh-CN', { ...google, senses: ['ai'] })
  assert.doesNotMatch(name.masked, /agent/)
  const human = maskTerms('A booking agent is ready.', [], 'zh-CN', { ...google, senses: ['ai'] })
  assert.match(human.masked, /booking agent/)
})

test('Ambiguous catalog words require strong technical suffixes and do not leak across sentences', () => {
  const technical = (text: string) => {
    const saved: string[] = []
    const masked = protectTechnical(text, (value) => {
      saved.push(value)
      return `⟦${saved.length - 1}⟧`
    })
    return masked.replace(/⟦(\d+)⟧/g, (_, i) => '[' + saved[Number(i)] + ']')
  }
  for (const text of [
    'Automatic mode',
    'Express mode',
    'Linear mode',
    'Sync extension',
    'Liquid cloud',
    'Linear workspace',
    'Express studio',
    'Automatic plugin',
    'Linear pro',
    'Sync enterprise',
    'Automatic mode is enabled. Automatic updates run daily.',
    'Automatic mode is enabled. The prompt appeared quickly.',
  ]) {
    assert.equal(technical(text), text, text)
  }
  for (const text of [
    'Automatic mode',
    'Express mode',
    'Linear mode',
    'Automatic mode is enabled. Automatic recovery is ready.',
  ]) {
    const masked = maskTerms(text, [], 'zh-CN', { source: 'en', webMT: true })
    assert.equal(masked.masked, text, text)
  }
  for (const [text, expected] of [
    [
      'Linear API is fast. Linear regression is useful.',
      '[Linear API] is fast. Linear regression is useful.',
    ],
    [
      'Sync SDK is ready. Sync happens automatically.',
      '[Sync SDK] is ready. Sync happens automatically.',
    ],
    ['Use Linear Developer API for issues.', 'Use [Linear Developer API] for issues.'],
    [
      'Gemini Agent just sent a reminder. Gemini is ready.',
      '[Gemini Agent] just sent a reminder. [Gemini] is ready.',
    ],
    ['Try Perplexity Pro.', 'Try [Perplexity Pro].'],
    ['Agent Mode', '[Agent Mode]'],
  ]) {
    assert.equal(technical(text), expected, text)
  }
  const linear = maskTerms('Linear API is fast. Linear regression is useful.', [], 'zh-CN', {
    source: 'en',
    webMT: true,
  })
  assert.equal(linear.masked, '⟦0⟧ is fast. Linear regression is useful.')
  assert.equal(linear.restore(linear.masked), 'Linear API is fast. Linear regression is useful.')
  const sync = maskTerms('Sync SDK is ready. Sync happens automatically.', [], 'zh-CN', {
    source: 'en',
    webMT: true,
  })
  assert.equal(sync.masked, '⟦0⟧ is ready. Sync happens automatically.')
  assert.equal(sync.restore(sync.masked), 'Sync SDK is ready. Sync happens automatically.')
})

test('Delivery of information uses topical evidence for both web engines', async () => {
  for (const [text, choice] of [
    ['The research team sends us monthly insights.', '分析结果'],
    ['The author shared valuable insights about the novel.', '见解'],
    ['The dashboard returns personalized recommendations.', '建议'],
    ['The lab shared its research findings.', 'research findings'],
    ['Now it gives me insights every week.', '见解'],
  ]) {
    const x = maskTerms(text, [], 'zh-CN', google)
    assert.ok(x.restore(x.masked).includes(choice), text)
  }
  const y = maskTerms('Now it gives me insights every week.', [], 'zh-TW', {
    ...google,
    senses: ['analysis'],
  })
  assert.equal(y.restore(y.masked), 'Now it gives me 分析結果 every week.')
  for (const provider of ['google', 'bing'] as const) {
    const s = normalizeSettings({ provider })
    const calls: string[] = []
    const queue = new TranslatorQueue(async (job) => {
      assert.equal(job.provider, provider)
      calls.push(job.text)
      return 'OTX0Q 每周都会发来 OTX1Q。'
    })
    const result = await queue.translate(
      { ...s, text: 'Gemini Agent sends me insights every week.' },
      'en',
      s,
      new AbortController().signal,
    )
    assert.deepEqual(calls, ['OTX0Q sends me OTX1Q every week.'])
    assert.equal(result, 'Gemini Agent 每周都会发来分析结果。')
  }
})

test('non-Chinese targets protect technical compounds and acronyms while letting ordinary nouns translate', () => {
  const nonChinese = ['ja', 'ko', 'de', 'fr', 'es', 'ru', 'ar'] as const
  const prose = 'We build AI agents with custom prompts.'
  for (const target of nonChinese) {
    const masked = maskTerms(prose, [], target, google)
    assert.match(masked.masked, /\bagents\b/, target)
    assert.match(masked.masked, /\bprompts\b/, target)
    assert.equal(masked.restore(masked.masked), prose, target)

    const standalone = maskTerms('The agent uses a plugin and a chatbot with a prompt.', [], target, {
      ...google,
      senses: ['ai'],
    })
    assert.equal(standalone.masked, 'The agent uses a plugin and a chatbot with a prompt.', target)

    const compound = maskTerms(
      'Gemini Agent calls OpenAI API with Python and JSON, while agents read prompts.',
      [],
      target,
      google,
    )
    assert.doesNotMatch(compound.masked, /\b(?:Gemini|OpenAI|API|Python|JSON)\b/, target)
    assert.match(compound.masked, /\bagents\b/, target)
    assert.match(compound.masked, /\bprompts\b/, target)
    assert.equal(
      compound.restore(compound.masked),
      'Gemini Agent calls OpenAI API with Python and JSON, while agents read prompts.',
      target,
    )
  }

  for (const target of ['zh-CN', 'zh-TW'] as const) {
    const masked = maskTerms(prose, [], target, google)
    assert.doesNotMatch(masked.masked, /\bagents\b/, target)
    assert.doesNotMatch(masked.masked, /\bprompts\b/, target)
    assert.equal(masked.restore(masked.masked), prose, target)
  }

  const saved: string[] = []
  const withoutNouns = protectTechnical(
    'Gemini Agent uses API with Python, agents, prompts, plugins and chatbots.',
    (v) => {
      saved.push(v)
      return `⟦${saved.length - 1}⟧`
    },
    true,
    false,
  ).replace(/⟦(\d+)⟧/g, (_, i) => `[${saved[Number(i)]}]`)
  assert.equal(
    withoutNouns,
    '[Gemini Agent] uses [API] with [Python], agents, prompts, plugins and chatbots.',
  )
})
