import assert from 'node:assert/strict'
import test from 'node:test'
import { TranslatorQueue } from '../../src/background/queue'
import { buildRequest } from '../../src/background/provider'
import { normalizeSettings } from '../../src/shared/settings'
import { connectChinese } from '../../src/shared/phrasing'
import { chunks, maskTerms, markerList, translateText } from '../../src/shared/text'

const enhanced = { source: 'auto', webMT: true } as const
const local = async () => assert.fail('this construction should not need an MT request')
const english =
  "After using Gpt-5.2 Maple and Gemini Flash separately for a few times, I find that it's not Codex vs Claude."
const correction = 'But, it’s Google vs Codex... is it not weird Anthropic?'
const cn = '我分别用了几次 GPT-5.2 Maple 和 Gemini Flash，发现现在的竞争已经不是“Codex 对 Claude”，'
const second = '而是“Google 对 Codex”。Anthropic 不觉得这有点奇怪吗？'
const translate = (input: string, fn: (s: string) => Promise<string> = local) =>
  translateText(input, fn, [], 'zh-CN', 1700, enhanced)

test('Both web engines compose an observation, a contrast and an addressed question independent of line wrapping', async () => {
  for (const provider of ['google', 'bing'] as const) {
    const s = normalizeSettings({ provider, target: 'zh-CN', source: 'auto', tone: 'natural' })
    const queue = new TranslatorQueue(local)
    for (const space of [' ', '\n', '\n\n', ' ⟦2⟧⟦3⟧\n', ' ⟦2⟧\n ⟦3⟧\n']) {
      const text = english + space + correction + ' ⟦0⟧@fieldnotes⟦1⟧'
      const result = await queue.translate({ ...s, text }, 'en', s, new AbortController().signal)
      assert.equal(result, cn + space.replace(/^ /, '') + second + ' ⟦0⟧@fieldnotes⟦1⟧')
      assert.equal(markerList(result), markerList(text))
    }
  }
})

test('Other subjects, company names, word order, spelling and languages retain their own meaning', async () => {
  const measured =
    "After testing iPad Pro and iPad Air three times each, we noticed it wasn't OpenAI versus Google, but Microsoft versus Apple."
  assert.equal(
    await translate(measured),
    '我们分别测试了三次 iPad Pro 和 iPad Air，注意到这场较量不是“OpenAI 对 Google”，而是“Microsoft 对 Apple”。',
  )
  assert.equal(
    await translate('Not “GitHub vs. GitLab”, but “OpenAI vs Anthropic”.'),
    '这场较量不是“GitHub 对 GitLab”，而是“OpenAI 对 Anthropic”。',
  )
  assert.equal(
    await translate("I think it isn't Codex vs Claude, it's Google vs Codex!"),
    '我觉得这场较量不是“Codex 对 Claude”，而是“Google 对 Codex”！',
  )
  assert.equal(
    await translate(
      "It isn't ⟦0⟧OpenAI⟦1⟧ vs Google. ⟦2⟧\nIt's Apple versus Microsoft. ⟦3⟧\nIsn't it strange, Anthropic? ⟦4⟧@sample⟦5⟧",
    ),
    '这场较量不是“⟦0⟧OpenAI⟦1⟧ 对 Google”，⟦2⟧\n而是“Apple 对 Microsoft”。⟦3⟧\nAnthropic 不觉得这有点奇怪吗？ ⟦4⟧@sample⟦5⟧',
  )
  assert.equal(
    await translateText(english + ' ' + correction, local, [], 'zh-TW', 1700, {
      ...enhanced,
      source: 'en',
    }),
    '我分別用了幾次 GPT-5.2 Maple 和 Gemini Flash，發現現在的競爭已經不是「Codex 對 Claude」，而是「Google 對 Codex」。Anthropic 不覺得這有點奇怪嗎？',
  )
  assert.equal(await translate('  Codex vs. Claude  '), '  Codex 对 Claude  ')
})

test('A vocative is independent of a comparison. It cannot change the subject being evaluated', async () => {
  assert.equal(await translate("Isn't that odd, Google? #demo"), 'Google 不觉得这有点奇怪吗？ #demo')
  assert.equal(
    await translate('Is this really so surprising, Microsoft?'),
    'Microsoft，你觉得这真的有那么意外吗？',
  )
  assert.equal(
    await translate("The numbers changed. Isn't it odd, Anthropic? @demo", async (input) => {
      assert.equal(input, 'The numbers changed.')
      return '数字变了。'
    }),
    '数字变了。Anthropic 不觉得这有点奇怪吗？ @demo',
  )
  for (const text of [
    "Isn't Anthropic weird?",
    "Isn't it weird that Microsoft won?",
    'Is it not weird to use Google?',
    'Is it weird Microsoft?',
    "Isn't that odd @demo?",
    "Isn't that odd ⟦42⟧?",
    'Is this a weird API?',
    'Why is Anthropic so weird?',
  ]) {
    const p = maskTerms(text, [], 'zh-CN', enhanced)
    assert.deepEqual(p.parts, { prefix: '', body: p.masked, suffix: '' }, text)
  }
})

test('Parallel clauses are still one contextual request. Only their own line boundary may be repaired', async () => {
  const text =
    'It is not a matter of whether the system works. ⟦0⟧\nIt is a matter of whether we can still trust the result when the data changes.'
  const expected =
    'The question is not whether the system works, ⟦0⟧\nbut whether we can still trust the result when the data changes.'
  for (const [received, translated] of [
    [
      '问题不在于系统是否有效，⟦0⟧\n但当数据变化时我们还能否相信结果。',
      '问题不在于系统是否有效，⟦0⟧\n而在于当数据变化时我们还能否相信结果。',
    ],
    [
      '问题不在于系统能否运行， ⟦0⟧ 而是数据变化后结果是否可信。',
      '问题不在于系统能否运行，⟦0⟧\n而在于数据变化后结果是否可信。',
    ],
    [
      '问题不是系统能否运行，⟦0⟧\n而是数据变化后结果是否可信。',
      '问题不是系统能否运行，⟦0⟧\n而是数据变化后结果是否可信。',
    ],
    ['系统能运行。⟦0⟧\n但数据变化后呢？', '系统能运行。⟦0⟧\n但数据变化后呢？'],
  ]) {
    const inputs: string[] = []
    const output = await translate(text, async (value) => {
      inputs.push(value)
      return received
    })
    assert.deepEqual(inputs, [expected])
    assert.equal(output, translated)
  }
  for (const [source, normalized] of [
    [
      'It’s not about saving time. It’s about avoiding mistakes.',
      'It is not about saving time, but about avoiding mistakes.',
    ],
    [
      "The problem isn't that it's slow. The problem is that it's unreliable.",
      "The problem is not that it's slow, but that it's unreliable.",
    ],
    [
      'It’s not whether it works. It’s whether it will last.',
      'The question is not whether it works, but whether it will last.',
    ],
    [
      "I realized that the difficult part isn't how we start. It's how we use the results.",
      'I realized that the difficult part is not how we start, but how we use the results.',
    ],
    [
      "We found that our concern wasn't whether the service worked. It was whether customers could still rely on it after the data changed.",
      'We found that our concern was not whether the service worked, but whether customers could still rely on it after the data changed.',
    ],
    ["It isn't speed vs cost. It's time vs money.", 'It is not speed vs cost, but time vs money.'],
  ]) {
    const p = maskTerms(source, [], 'zh-CN', enhanced)
    assert.equal(p.parts.body, normalized)
  }
})

test('Multi-break contrast gaps preserve all break markers and rewrite comma or 在于 connectors cleanly', async () => {
  const first = 'It is not a matter of whether the system works.'
  const rest = 'It is a matter of whether we can still trust the result when the data changes.'
  for (const [gap, line] of [
    ['  ⟦0⟧\n ⟦1⟧\n ', '⟦0⟧\n ⟦1⟧\n'],
    ['  ⟦0⟧⟦1⟧\n ', '⟦0⟧⟦1⟧\n'],
  ]) {
    const source = first + gap + rest
    const expectedBody =
      'The question is not whether the system works, ' +
      line +
      'but whether we can still trust the result when the data changes.'
    const inputs: string[] = []
    const output = await translate(source, async (value) => {
      inputs.push(value)
      return `问题不在于系统是否有效， ${value.includes('⟦2⟧') ? '⟦2⟧' : '⟦0⟧ ⟦1⟧'} 但是，当数据变化时我们还能否相信结果。`
    })
    assert.deepEqual(inputs, [
      line === '⟦0⟧⟦1⟧\n' ? expectedBody.replace('⟦0⟧⟦1⟧', '⟦2⟧') : expectedBody,
    ])
    assert.equal(output, `问题不在于系统是否有效，${line}而在于当数据变化时我们还能否相信结果。`)
    assert.equal(markerList(output), markerList(source))
  }

  for (const [input, line, expected] of [
    [
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n但是，当数据变化时我们还能否相信结果。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n而在于当数据变化时我们还能否相信结果。',
    ],
    [
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n但，当数据变化时我们还能否相信结果。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n而在于当数据变化时我们还能否相信结果。',
    ],
    [
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n但是在于当数据变化时我们还能否相信结果。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n而在于当数据变化时我们还能否相信结果。',
    ],
    [
      '問題不在於系統是否有效，⟦0⟧⟦1⟧\n但是在於當數據變化時我們還能否相信結果。',
      '⟦0⟧⟦1⟧\n',
      '問題不在於系統是否有效，⟦0⟧⟦1⟧\n而在於當數據變化時我們還能否相信結果。',
    ],
    [
      '问题不是系统是否有效，⟦0⟧\n ⟦1⟧\n但是，数据变化后结果是否可信。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不是系统是否有效，⟦0⟧\n ⟦1⟧\n而是数据变化后结果是否可信。',
    ],
    [
      '问题不是系统是否有效，⟦0⟧\n ⟦1⟧\n但是在于数据变化后结果是否可信。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不是系统是否有效，⟦0⟧\n ⟦1⟧\n而是在于数据变化后结果是否可信。',
    ],
    [
      '问题不在于系统是否有效，\n\n但是，当数据变化时我们还能否相信结果。',
      '\n\n',
      '问题不在于系统是否有效，\n\n而在于当数据变化时我们还能否相信结果。',
    ],
    [
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n但凡数据变化，我们就要重新验证。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n但凡数据变化，我们就要重新验证。',
    ],
    [
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n但愿数据变化后结果依然可信。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不在于系统是否有效，⟦0⟧\n ⟦1⟧\n但愿数据变化后结果依然可信。',
    ],
    [
      '问题不在于系统是否有效，⟦1⟧\n ⟦0⟧\n但是，当数据变化时我们还能否相信结果。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不在于系统是否有效，⟦1⟧\n ⟦0⟧\n但是，当数据变化时我们还能否相信结果。',
    ],
    [
      '问题不在于系统是否有效，⟦0⟧ 而且 ⟦1⟧\n但是，当数据变化时我们还能否相信结果。',
      '⟦0⟧\n ⟦1⟧\n',
      '问题不在于系统是否有效，⟦0⟧ 而且 ⟦1⟧\n但是，当数据变化时我们还能否相信结果。',
    ],
  ]) {
    assert.equal(connectChinese(input, line), expected)
  }

  for (const nonBreak of [
    `${first} ⟦0⟧ ${rest}`,
    `${first} OpenAI\n${rest}`,
    `${first} ⟦0⟧\n OpenAI\n${rest}`,
  ]) {
    const p = maskTerms(nonBreak, [], 'zh-CN', enhanced)
    assert.deepEqual(p.parts, { prefix: '', body: p.masked, suffix: '' }, nonBreak)
  }
})

test('An unspecified count stays in the sentence for MT without adding a distributive or a change over time', async () => {
  const source =
    "After using iPad Pro and iPad Air a few times, I find that it's not Apple vs Google. It's Microsoft vs Amazon."
  const output = await translate(source, async (value) => {
    assert.equal(
      value,
      'After using OTX0Q and OTX1Q a few times, I find that it is not OTX2Q vs OTX3Q, but OTX4Q vs OTX5Q.',
    )
    return '用过几次 OTX0Q 和 OTX1Q 之后，我发现这场较量不是 OTX2Q vs OTX3Q，而是 OTX4Q vs OTX5Q。'
  })
  assert.equal(
    output,
    '用过几次 iPad Pro 和 iPad Air 之后，我发现这场较量不是 Apple 对 Google，而是 Microsoft 对 Amazon。',
  )
})

test('Do not manufacture a competition, reporting clause or contrast for ambiguous prose', () => {
  for (const text of [
    'It’s not just Apple vs Google. It’s also about cost.',
    "It's not Apple vs Google. Is it Microsoft vs Amazon?",
    "It isn’t Apple vs Microsoft. It isn't Google vs Apple.",
    "Our main concern isn't about cost. Their main concern is about time.",
    "It isn't about me. It was about them.",
    "It wasn't Apple vs Google. It's Amazon vs Microsoft.",
    "If you find that it isn't about time. It is about trust.",
    "It isn't Apple vs Google. It's Microsoft vs Amazon if the deal goes through.",
    "It isn't about saving time. It's about time we left?",
    "It isn't about saving time. It is not about price.",
    "It isn't about saving time. That is about money.",
    "It's not that she didn't try. It is about time.",
    'It is not only that it crashed. It is that we have no logs.',
    'After trying iPad Pro and iPad Air three times each, we found that one of them was easier to use.',
    'It isn’t ⟦0⟧ vs ⟦1⟧. It’s ⟦2⟧ vs ⟦3⟧.',
    'It isn’t @reader vs @writer. It’s @reviewer vs @editor.',
    'Apple vs Orange',
    'a travel agent vs an insurance agent',
    'The VS Code update will arrive soon.',
  ]) {
    const p = maskTerms(text, [], 'zh-CN', enhanced)
    assert.deepEqual(p.parts, { prefix: '', body: p.masked, suffix: '' }, text)
  }
})

test('A repeated protected name is one noun, without merging identical mentions, inline links or aliases across requests', async () => {
  assert.equal(await translate('github vs gitlab'), 'GitHub 对 GitLab')
  assert.equal(await translate('microsoft vs apple'), 'Microsoft 对 Apple')
  const prose = 'Today we discussed GitHub vs GitLab and VS Code.'
  assert.equal(
    await translate(prose, async () => '我们今天讨论了 OTX0Q vs OTX1Q 和 OTX2Q。'),
    '我们今天讨论了 GitHub 对 GitLab 和 VS Code。',
  )
  assert.equal(
    await translate(prose, async () => '我们今天讨论了 OTX0Q 与 OTX1Q 的区别和 OTX2Q。'),
    '我们今天讨论了 GitHub 与 GitLab 的区别和 VS Code。',
  )
  assert.equal(
    await translate(prose, async () => '今天讨论 OTX0Q 和 OTX1Q vs OTX2Q。'),
    '今天讨论 GitHub 和 GitLab vs VS Code。',
  )
  const text = 'It’s always openai vs google, and google will probably win in the end.'
  assert.equal(
    await translate(text, async (input) => {
      assert.equal(input, 'It’s always OTX0Q vs OTX1Q, and OTX1Q will probably win in the end.')
      return '总是 OTX0Q 对 OTX1Q，最终 OTX1Q 很可能会赢。'
    }),
    '总是 OpenAI 对 Google，最终 Google 很可能会赢。',
  )
  const more = 'OpenAI works with ⟦0⟧OpenAI⟦1⟧. OpenAI asked @test and @test.'
  assert.equal(
    await translate(more, async (input) => {
      assert.equal(input, 'OTX0Q works with OTX1Q. OTX0Q asked @OTX2Q and @OTX3Q.')
      return input
    }),
    more,
  )
  const sent: string[] = []
  const retried = await translate('OpenAI works with OpenAI.', async (input) => {
    sent.push(input)
    return input.startsWith('OTX') ? 'OTX0Q 合作。' : '⟦0⟧ 与 ⟦0⟧ 合作。'
  })
  assert.equal(retried, 'OpenAI 与 OpenAI 合作。')
  assert.deepEqual(sent, ['OTX0Q works with OTX0Q.', '⟦0⟧ works with ⟦0⟧.'])
  const ai = maskTerms(
    'Helium runs parallel subagent loops. Claude and Codex run them too. Helium is quick.',
    [],
    'zh-CN',
    { ...enhanced, senses: ['ai'] },
  )
  assert.doesNotMatch(ai.masked, /Helium|Codex|Claude/)
  assert.equal(ai.masked.match(/⟦0⟧/gu)?.length, 2)
  assert.equal(maskTerms('Helium is a gas.', [], 'zh-CN', enhanced).masked, 'Helium is a gas.')
})

test('Only enabled web English-to-Chinese translations with a nonliteral tone can use the local clause plan', async () => {
  const s = normalizeSettings({ provider: 'google', target: 'zh-CN' })
  const sent: string[] = []
  const queue = new TranslatorQueue(async (job) => {
    sent.push(job.text)
    return job.text
  })
  const text = "It's not GitHub vs GitLab. It's Google vs Apple."
  const run = (settings: typeof s) =>
    queue.translate({ ...settings, text }, 'en', settings, new AbortController().signal)
  assert.match(await run(s), /较量/)
  for (const opts of [
    { tone: 'literal' },
    { enhance: false },
    { source: 'fr' },
    { target: 'de' },
    { provider: 'openai' },
  ] as const) {
    assert.equal(await run({ ...s, ...opts }), text)
  }
  assert.equal(sent.length, 5)
  assert.equal(sent[1], text)
  assert.match(sent[0], /OTX0Q/)
  assert.doesNotMatch(sent[4], /OTX0Q/)
  const custom = await translateText(
    text,
    async (s) => s,
    [{ from: 'GitHub', to: '自定名称' }],
    'zh-CN',
    1700,
    enhanced,
  )
  assert.match(custom, /自定名称/)
  assert.doesNotMatch(custom, /较量|OTX|⟦/)
  const request = (tone: 'natural' | 'literal') =>
    String(buildRequest({ ...s, provider: 'openai', tone, text, key: 'test' }).init.body)
  assert.match(request('natural'), /反问的对象/)
  assert.doesNotMatch(request('literal'), /反问的对象/)
})

test('Over-limit sentences favor a clause boundary above an arbitrary space and preserve numbers', () => {
  const first = 'Despite getting the same result, '
  const full = first + 'we needed another hour to confirm the work.'
  assert.equal(chunks(full, 45)[0], first)
  const price = 'The reported cost is $1,200.00, even though the previous figure was lower.'
  const pieces = chunks(price, 45)
  assert.equal(pieces[0], 'The reported cost is $1,200.00, ')
  assert.equal(pieces.join(''), price)
  const mixed = '这个任务比较复杂，建议逐项核对后再提交。'
  assert.equal(chunks(mixed, 36)[0], '这个任务比较复杂，')
})
