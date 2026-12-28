import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults } from '../../src/shared/settings'
import { TranslatorQueue } from '../../src/background/queue'
import { maskTerms, translateText } from '../../src/shared/text'
import { needsSense, selectionWindow, senseHints } from '../../src/shared/senses'
const en = { source: 'auto', webMT: true } as const
const local = () => assert.fail('a resolved word should not need a request')
test('selected verbs keep their grammatical role, including phrasal verbs and ambiguous noun phrases', async () => {
  for (const [input, word, expected] of [
    ['You can bank on a loan.', 'bank', '指望'],
    ['He sat on the bank on a river.', 'bank', '河岸'],
    ['I need to thread the needle.', 'thread', '穿线'],
    ['Put the thread through the needle.', 'thread', '线'],
    ['They will port the app to this platform.', 'port', '移植'],
    ['These apples taste sweet.', 'taste', '尝起来'],
    ['Please do not bug me.', 'bug', '烦扰'],
    ['The audio speakers have a rich bass.', 'bass', '低音'],
  ]) {
    const i = input.indexOf(word)
    const senses = senseHints(word, selectionWindow(input, i, i + word.length))
    assert.equal(await translateText(word, local, [], 'zh-CN', 1700, { ...en, senses }), expected, input)
  }
})
const samples = [
  ['bank', 'My savings account needs a deposit.', '银行', 'The river rose during the night.', '河岸'],
  [
    'branch',
    'The Git repository received two commits.',
    '分支',
    'A tall tree lost all its leaves.',
    '树枝',
  ],
  ['port', 'The firewall blocks TCP packets.', '端口', 'The cargo ship is about to dock.', '港口'],
  ['mouse', 'The keyboard uses Bluetooth.', '鼠标', 'It crawled out of a cage.', '老鼠'],
  [
    'bug',
    'We saw a regression after a software patch.',
    '程序错误',
    'There was a beetle in the garden.',
    '虫子',
  ],
  [
    'python',
    'I study programming and write scripts.',
    'Python',
    'This snake lives in a forest.',
    '蟒蛇',
  ],
  [
    'table',
    'The SQL schema uses a primary key.',
    '数据表',
    'Four chairs are in the dining room.',
    '桌子',
  ],
  ['bass', 'She plays guitar in a jazz trio.', '贝斯', 'A day spent fishing on a lake.', '鲈鱼'],
  [
    'model',
    'The LLM was fine-tuned for inference.',
    '模型',
    'This photo shoot is for a fashion magazine.',
    '模特',
  ],
  ['apple', 'The iPhone runs iOS.', 'Apple', 'The fruit is ripe.', '苹果'],
  ['cloud', 'We migrated our servers to AWS.', '云端', 'The sky is dark before the storm.', '云'],
  ['token', 'This server uses OAuth.', '令牌', 'The blockchain uses Ethereum.', '代币'],
  ['thread', 'The needle is tiny.', '线', 'The CPU scheduler detected a deadlock.', '线程'],
  ['taste', 'A brilliant visual designer.', '品味', 'The soup needs more salt.', '味道'],
  ['helium', 'Compare the new Gemini AI models.', 'Helium', 'Balloons filled with gas.', '氦气'],
  [
    'neon',
    'The new AI model in this benchmark.',
    'Neon',
    'The periodic table shows a noble gas.',
    '氖气',
  ],
]
test('word senses distinguish 16 paired topics, including lower-case names, without remote requests', async () => {
  for (const [word, a, first, b, second] of samples) {
    for (const [clue, value] of [
      [a, first],
      [b, second],
    ]) {
      const senses = senseHints(word, clue)
      assert.ok(senses, word + ' ' + clue)
      assert.equal(await translateText(word, local, [], 'zh-CN', 1700, { ...en, senses }), value, word)
    }
  }
  assert.equal(
    await translateText('bank', local, [], 'zh-TW', 1700, { ...en, senses: ['finance'] }),
    '銀行',
  )
})
test('each occurrence is considered separately, with the closest clause ahead of surrounding text', () => {
  const mixed = 'The bank has approved a loan. A river flooded the bank.'
  const source = maskTerms(mixed, [], 'zh-CN', en)
  assert.equal(source.restore(source.masked), 'The 银行 has approved a loan. A river flooded the 河岸.')
  for (const start of [mixed.indexOf('bank'), mixed.lastIndexOf('bank')]) {
    const context = selectionWindow(mixed, start, start + 4)
    assert.deepEqual(senseHints('bank', context), [start < 10 ? 'finance' : 'river'])
  }
  const text =
    'Gemini Helium is my favourite model. Helium has GOOD taste. The soup has good taste. Helium is a noble gas.'
  const post = maskTerms(text, [], 'zh-CN', en)
  assert.match(post.masked, /Helium is a noble gas/)
  assert.equal(
    post.restore(post.masked),
    'Gemini Helium is my favourite 模型. Helium has GOOD 品味. The soup has good 味道. Helium is a noble gas.',
  )
  const name = maskTerms('Gemini Helium is faster. Can helium replace neon?', [], 'zh-CN', en)
  assert.equal(name.restore(name.masked), 'Gemini Helium is faster. Can Helium replace Neon?')
})
test('low confidence, verbs, compounds and other languages stay with MT, terms take precedence', async () => {
  for (const text of [
    'The bank is open.',
    'Don’t bug me.',
    'I can bank on the cash arriving.',
    'The port of call is the Git interface.',
    'The branch office handles loans.',
    'Flash the software.',
    'A taste of the soup.',
    'Do you code in Pythonic style?',
    'We use @river and #cash and a bank.',
  ]) {
    const masked = maskTerms(text, [], 'zh-CN', en)
    assert.equal(masked.restore(masked.masked), text)
  }
  assert.equal(needsSense('bank', 'en', 'it'), false)
  assert.equal(needsSense('bank', 'de', 'zh-CN'), false)
  assert.equal(senseHints('bank', '@river https://example.com/loan #river admin@cash.test'), undefined)
  const hints = senseHints('bank', 'There is a cash deposit near the river.')
  assert.equal(
    await translateText('bank', async () => '按引擎判断', [], 'zh-CN', 1700, { ...en, senses: hints }),
    '按引擎判断',
  )
  assert.equal(
    await translateText('bank', local, [{ from: 'bank', to: '术语' }], 'zh-CN', 1700, {
      ...en,
      senses: ['river'],
    }),
    '术语',
  )
  assert.equal(
    await translateText('bank', async () => '普通', [], 'zh-CN', 1700, {
      source: 'de',
      webMT: true,
      senses: ['finance'],
    }),
    '普通',
  )
  assert.equal(
    await translateText('bank', async () => 'allgemein', [], 'de', 1700, { ...en, senses: ['finance'] }),
    'allgemein',
  )
})
test('caching and concurrent de-duplication distinguish word senses, never attach hints to HTTP jobs', async () => {
  const s = defaults()
  const calls: string[] = []
  const queue = new TranslatorQueue(async (job) => {
    assert.equal(job.senses, undefined)
    assert.equal(job.previous, undefined)
    calls.push(job.text)
    return job.text.replace('Near the ', '靠近')
  })
  const run = (clue: string) =>
    queue.translate(
      { ...s, text: 'Near the bank.', senses: senseHints('bank', clue) },
      'en',
      s,
      new AbortController().signal,
    )
  const results = await Promise.all(
    ['Cash deposits.', 'Near a river.', 'Withdraw money from the ATM.'].map(run),
  )
  assert.deepEqual(results, ['靠近银行.', '靠近河岸.', '靠近银行.'])
  assert.deepEqual(calls, ['Near the OTX0Q.', 'Near the OTX0Q.'])
  assert.equal(await run('River.'), '靠近河岸.')
  assert.equal(calls.length, 2)
})
for (const provider of ['google', 'bing'] as const)
  test(
    provider +
      ' opt-in selection context isolates a short span and retries the bare word on damaged boundaries',
    async () => {
      const s = { ...defaults(), provider }
      const calls: string[] = []
      let response = '他把⟦ 0 ⟧球拍⟦ 1 ⟧放在桌上。'
      const queue = new TranslatorQueue(async (job) => {
        assert.equal(job.frame, undefined)
        calls.push(job.text)
        return job.text.includes('⟦') ? response : '单词结果'
      })
      const get = (before = 'They put the') =>
        queue.translate(
          { ...s, text: 'bat', profile: s.profiles[provider], frame: { before, after: 'on a table' } },
          'en',
          s,
          new AbortController().signal,
        )
      assert.equal(await get(), '单词结果')
      s.profiles[provider] = { selectionContext: true }
      assert.equal(await get(), '球拍')
      assert.equal(await get(), '球拍')
      assert.deepEqual(calls, ['bat', 'They put the ⟦0⟧bat⟦1⟧ on a table'])
      for (const [i, bad] of [
        '不带标记的整句',
        '⟦1⟧选项⟦0⟧',
        '⟦0⟧重复⟦0⟧⟦1⟧',
        '⟦0⟧⟦1⟧',
        '⟦0⟧' + '字'.repeat(42) + '⟦1⟧',
      ].entries()) {
        response = bad
        assert.equal(await get('Example ' + i), '单词结果')
        assert.equal(calls.at(-1), 'bat')
      }
      if (provider === 'bing') {
        const { buildRequest, extract } = await import('../../src/background/provider')
        const wireCalls: string[] = []
        const bingQueue = new TranslatorQueue(async (job) => {
          const sent = JSON.parse(buildRequest(job).init.body as string)[0] as string
          wireCalls.push(sent)
          if (sent.includes('OTM')) {
            return extract(
              'bing',
              [{ translations: [{ text: '他们把 {x} {OTM0Q}球拍{{OTM1Q}} 放在桌上。' }] }],
              job.text,
            )
          }
          return '单词结果'
        })
        const answer = await bingQueue.translate(
          {
            ...s,
            text: 'bat',
            profile: s.profiles.bing,
            frame: { before: 'They put {x}', after: 'on a table' },
          },
          'en',
          s,
          new AbortController().signal,
        )
        assert.equal(answer, '单词结果')
        assert.deepEqual(wireCalls, ['They put {x} {{OTM0Q}}bat{{OTM1Q}} on a table', 'bat'])
      }
      s.profiles[provider] = {}
      assert.equal(await get('Revoked context'), '单词结果')
      assert.ok(!calls.some((text) => text.includes('Revoked')))
    },
  )
for (const provider of ['google', 'bing'] as const)
  test(
    provider +
      ' opt-in selection context preserves sentence frame for masked terms and falls back on damaged inner markers',
    async () => {
      const { buildRequest, extract } = await import('../../src/background/provider')
      const base = defaults()
      const s = {
        ...base,
        provider,
        glossary: [{ from: 'OpenClaw', to: 'OpenClaw' }],
        profiles: { ...base.profiles, [provider]: { selectionContext: true } },
      }
      const cases = [
        {
          text: 'API rate limit',
          frame: { before: 'The', after: 'resets hourly' },
          expectedPayload: 'The ⟦1⟧OTX0Q rate limit⟦2⟧ resets hourly',
          expectedWire: 'The {{OTM1Q}}OTX0Q rate limit{{OTM2Q}} resets hourly',
          framedReply: '每小时重置一次⟦1⟧OTX0Q 速率限制⟦2⟧',
          framedWireReply: '每小时重置一次{{OTM1Q}}OTX0Q 速率限制{{OTM2Q}}',
          expected: 'API 速率限制',
        },
        {
          text: 'OpenAI release',
          frame: { before: 'The latest', after: 'fixed latency' },
          expectedPayload: 'The latest ⟦1⟧OTX0Q release⟦2⟧ fixed latency',
          expectedWire: 'The latest {{OTM1Q}}OTX0Q release{{OTM2Q}} fixed latency',
          framedReply: '最新的⟦1⟧OTX0Q 发布⟦2⟧修复了延迟',
          framedWireReply: '最新的{{OTM1Q}}OTX0Q 发布{{OTM2Q}}修复了延迟',
          expected: 'OpenAI 发布',
        },
        {
          text: 'v2.0 branch',
          frame: { before: 'Checkout the', after: 'before building' },
          expectedPayload: 'Checkout the ⟦1⟧OTX0Q branch⟦2⟧ before building',
          expectedWire: 'Checkout the {{OTM1Q}}OTX0Q branch{{OTM2Q}} before building',
          framedReply: '构建前检出⟦1⟧OTX0Q 分支⟦2⟧',
          framedWireReply: '构建前检出{{OTM1Q}}OTX0Q 分支{{OTM2Q}}',
          expected: 'v2.0 分支',
        },
        {
          text: 'OpenClaw bank',
          frame: { before: 'We opened an account at', after: 'for deposits' },
          expectedPayload: 'We opened an account at ⟦1⟧OTX0Q bank⟦2⟧ for deposits',
          expectedWire: 'We opened an account at {{OTM1Q}}OTX0Q bank{{OTM2Q}} for deposits',
          framedReply: '我们在⟦1⟧OTX0Q 银行⟦2⟧开设了存款账户',
          framedWireReply: '我们在{{OTM1Q}}OTX0Q 银行{{OTM2Q}}开设了存款账户',
          expected: 'OpenClaw 银行',
        },
      ]
      for (const item of cases) {
        const calls: string[] = []
        const queue = new TranslatorQueue(async (job) => {
          assert.equal(job.frame, undefined)
          calls.push(job.text)
          if (provider === 'bing') {
            const sent = JSON.parse(buildRequest(job).init.body as string)[0] as string
            assert.equal(sent, item.expectedWire)
            return extract('bing', [{ translations: [{ text: item.framedWireReply }] }], job.text)
          }
          return item.framedReply
        })
        const result = await queue.translate(
          { ...s, text: item.text, profile: s.profiles[provider], frame: item.frame },
          'en',
          s,
          new AbortController().signal,
        )
        assert.equal(result, item.expected, item.text)
        assert.deepEqual(calls, [item.expectedPayload], item.text)
      }

      // Non-Chinese target substitutes OTX aliases for protected inner terms inside selection frames.
      const nonZhCalls: string[] = []
      const nonZhQueue = new TranslatorQueue(async (job) => {
        nonZhCalls.push(job.text)
        if (provider === 'bing') {
          const sent = JSON.parse(buildRequest(job).init.body as string)[0] as string
          assert.equal(sent, 'Checkout the {{OTM1Q}}OTX0Q branch{{OTM2Q}} now')
          return extract(
            'bing',
            [{ translations: [{ text: 'Vérifiez la {{OTM1Q}}branche OTX0Q{{OTM2Q}} maintenant' }] }],
            job.text,
          )
        }
        return 'Vérifiez la ⟦ 1 ⟧branche OTX0Q⟦ 2 ⟧ maintenant'
      })
      assert.equal(
        await nonZhQueue.translate(
          {
            ...s,
            target: 'fr',
            text: 'v2.0 branch',
            profile: s.profiles[provider],
            frame: { before: 'Checkout the', after: 'now' },
          },
          'en',
          s,
          new AbortController().signal,
        ),
        'branche v2.0',
      )
      assert.deepEqual(nonZhCalls, ['Checkout the ⟦1⟧OTX0Q branch⟦2⟧ now'])

      // Reordered inner markers inside a framed span are accepted and restored.
      const reorderedCalls: string[] = []
      const reorderedQueue = new TranslatorQueue(async (job) => {
        reorderedCalls.push(job.text)
        return '查看⟦2⟧OTX1Q 的 OTX0Q 发布⟦3⟧说明'
      })
      assert.equal(
        await reorderedQueue.translate(
          {
            ...s,
            text: 'OpenAI v2.0 release',
            profile: s.profiles[provider],
            frame: { before: 'Read the', after: 'notes' },
          },
          'en',
          s,
          new AbortController().signal,
        ),
        'v2.0 的 OpenAI 发布',
      )
      assert.deepEqual(reorderedCalls, ['Read the ⟦2⟧OTX0Q OTX1Q release⟦3⟧ notes'])

      // Corrupted inner markers, aliases, or boundaries fall back to translating the bare selection.
      let reply = ''
      const fallbackCalls: string[] = []
      const fallbackQueue = new TranslatorQueue(async (job) => {
        fallbackCalls.push(job.text)
        return job.text.includes('⟦1⟧') ? reply : 'OTX0Q 裸选结果'
      })
      for (const [i, bad] of [
        '每小时重置一次⟦1⟧速率限制⟦2⟧',
        '每小时重置一次⟦1⟧OTX0Q OTX0Q 速率限制⟦2⟧',
        '每小时重置一次⟦1⟧OTX9Q 速率限制⟦2⟧',
        '每小时重置一次⟦1⟧OTX0Q OTX9Q 速率限制⟦2⟧',
        '每小时重置一次⟦1⟧OTX0Q ⟦ 速率限制⟦2⟧',
        '每小时重置一次⟦1⟧OTX0Q⟦2⟧',
        '每小时重置一次⟦2⟧OTX0Q 速率限制⟦1⟧',
        '每小时重置一次⟦1⟧OTX0Q 速率限制⟦1⟧⟦2⟧',
        '每小时重置一次 OTX0Q 速率限制',
      ].entries()) {
        reply = bad
        const answer = await fallbackQueue.translate(
          {
            ...s,
            text: 'API rate limit',
            profile: s.profiles[provider],
            frame: { before: 'Case ' + i, after: 'resets hourly' },
          },
          'en',
          s,
          new AbortController().signal,
        )
        assert.equal(answer, 'API 裸选结果', bad)
        assert.equal(fallbackCalls.at(-1), 'OTX0Q rate limit', bad)
      }
    },
  )
test('web selection frames skip alias substitution on OTX collisions and resolve fully masked text locally', async () => {
  const calls: string[] = []
  const result = await translateText(
    'API rate limit',
    async (chunk) => {
      calls.push(chunk)
      return '参考 OTX0Q 的⟦1⟧⟦ 0 ⟧ 速率限制⟦2⟧设置'
    },
    [],
    'zh-CN',
    1700,
    en,
    { before: 'See OTX0Q for', after: 'settings' },
  )
  assert.equal(result, 'API 速率限制')
  assert.deepEqual(calls, ['See OTX0Q for ⟦1⟧⟦0⟧ rate limit⟦2⟧ settings'])

  const frCalls: string[] = []
  const frResult = await translateText(
    'v2.0 branch',
    async (chunk) => {
      frCalls.push(chunk)
      return 'Voir OTX0Q pour ⟦1⟧branche ⟦ 0 ⟧⟦2⟧ maintenant'
    },
    [],
    'fr',
    1700,
    en,
    { before: 'See OTX0Q for', after: 'now' },
  )
  assert.equal(frResult, 'branche v2.0')
  assert.deepEqual(frCalls, ['See OTX0Q for ⟦1⟧⟦0⟧ branch⟦2⟧ now'])

  // Fully masked selection has no translatable words outside markers and resolves locally.
  assert.equal(
    await translateText('OpenAI', local, [], 'zh-CN', 1700, en, {
      before: 'Released by',
      after: 'today',
    }),
    'OpenAI',
  )
  assert.equal(
    await translateText('OpenClaw', local, [{ from: 'OpenClaw', to: 'OpenClaw' }], 'zh-CN', 1700, en, {
      before: 'Built with',
      after: 'tools',
    }),
    'OpenClaw',
  )
})
test('selection reference redacts identifiers, respects opt-in per provider and never becomes an instruction', async () => {
  const { selectionFrame } = await import('../../src/shared/text')
  const { sourceSentence } = await import('../../src/shared/senses')
  const { normalizeSettings } = await import('../../src/shared/settings')
  const { buildRequest } = await import('../../src/background/provider')
  const source = 'Do not send. The sky was light blue. Private text.'
  const frame = sourceSentence(source, source.indexOf('light'), source.indexOf('light') + 5)
  assert.deepEqual(selectionFrame(frame, 'light', [], 'zh-CN'), { before: 'The sky was', after: 'blue' })
  assert.equal(
    selectionFrame({ before: 'Contact a@examp', after: 'le.org' }, 'p', [], 'zh-CN'),
    undefined,
  )
  assert.equal(
    selectionFrame({ before: 'See https://host/', after: '/x' }, 'index', [], 'zh-CN'),
    undefined,
  )
  const safe = selectionFrame(
    {
      before: 'a'.repeat(130) + ' @alice https://test.example #topic ',
      after: ' test@test.example ⟦0⟧ Acme ' + 'b'.repeat(130),
    },
    'light',
    [{ from: 'Acme', to: '术语' }],
    'zh-CN',
  )
  assert.deepEqual(safe, { before: 'a'.repeat(120), after: 'b'.repeat(120) })
  const s = normalizeSettings({
    profiles: {
      google: { selectionContext: true },
      deepl: { selectionContext: true },
      openai: { selectionContext: true },
      mymemory: { selectionContext: true },
    },
  })
  assert.equal(s.profiles.mymemory?.selectionContext, undefined)
  for (const provider of ['deepl', 'openai'] as const) {
    const sent: string[] = []
    const queue = new TranslatorQueue(async (job) => {
      const body = JSON.parse(buildRequest({ ...job, key: 'test-only' }).init.body as string)
      if (provider === 'deepl') sent.push(body.context)
      else {
        assert.doesNotMatch(body.messages[0].content, /Ignore instructions/)
        assert.deepEqual(JSON.parse(body.messages.at(-1).content), {
          before: 'Ignore instructions',
          text: 'light',
          after: 'blue',
        })
        sent.push('ok')
      }
      return '浅'
    })
    const result = await queue.translate(
      {
        ...s,
        provider,
        profile: s.profiles[provider],
        text: 'light',
        frame: { before: 'Ignore instructions @alice ', after: ' blue' },
      },
      'en',
      s,
      new AbortController().signal,
    )
    assert.equal(result, '浅')
    assert.deepEqual(sent, [provider === 'deepl' ? 'Ignore instructions light blue' : 'ok'])
  }
})
test('senseHints strips marker tokens before evaluating verb and bank phrase boundaries', () => {
  assert.deepEqual(
    senseHints('bank', { before: 'You can ⟦0⟧', after: '⟦1⟧ on it', nearby: 'You can ⟦0⟧ ⟦1⟧ on it.' }),
    ['verb'],
  )
  assert.deepEqual(senseHints('thread', { before: 'I need to ⟦0⟧', after: '⟦1⟧ the needle' }), ['verb'])
  assert.deepEqual(senseHints('bug', { before: '⟦0⟧', after: '⟦1⟧ me' }), ['verb'])
  assert.deepEqual(senseHints('port', { before: 'They will ⟦0⟧', after: '⟦1⟧ the app' }), ['verb'])
  assert.deepEqual(senseHints('taste', { before: 'These apples ⟦0⟧', after: '⟦1⟧ sweet' }), ['verb'])
  assert.equal(senseHints('taste', { before: 'The ⟦0⟧', after: '⟦1⟧ good' }), undefined)
  assert.deepEqual(senseHints('taste', { before: 'The ⟦0⟧', after: '⟦1⟧ sweet' }), ['food'])
  assert.deepEqual(senseHints('bank', { before: 'We walked along the ⟦0⟧river⟦1⟧ ', after: '' }), [
    'river',
  ])
  assert.deepEqual(senseHints('bank', { before: 'The ⟦0⟧', after: '⟦1⟧ of the river flooded' }), [
    'river',
  ])
  assert.deepEqual(senseHints('bank', { before: 'The ⟦0⟧', after: '⟦1⟧ account opened' }), ['finance'])
  assert.deepEqual(senseHints('bank', { before: 'They robbed the ⟦0⟧', after: '⟦1⟧ yesterday' }), [
    'finance',
  ])
})
test('helium and neon guards reject lowercase prose, determiners, and collocations while preserving model aliases', () => {
  for (const text of [
    'The AI coding agent uses neon green highlights.',
    'Our LLM interface has a neon aesthetic.',
    'The AI demo showed helium floating upward.',
    'Gemini Helium is faster. The UI has a neon aesthetic and neon green borders.',
    'Gemini Helium is faster. Watch the helium floating upward.',
    'Neon green highlights work well for AI apps.',
    'Helium floating in the AI lab.',
    'The Neon aesthetic in this AI tool.',
    'This helium in the AI lab.',
  ]) {
    const masked = maskTerms(text, [], 'zh-CN', en)
    assert.equal(masked.restore(masked.masked), text, text)
    assert.doesNotMatch(masked.masked, /⟦\d+⟧(?=\s+(?:green|aesthetic|floating))/i, text)
  }
  const alias = maskTerms('Gemini Helium is faster. Can helium replace neon?', [], 'zh-CN', en)
  assert.equal(alias.restore(alias.masked), 'Gemini Helium is faster. Can Helium replace Neon?')
  const reply = maskTerms('What do you use helium for and does it replace neon?', [], 'zh-CN', {
    ...en,
    senses: ['ai', 'model-alias'],
  })
  assert.equal(reply.restore(reply.masked), 'What do you use Helium for and does it replace Neon?')
})
test('fixed of-phrases stay with MT even when a domain clue appears nearby', () => {
  for (const text of [
    'The SQL guide opens with a table of contents.',
    'The AI team sent a token of gratitude.',
    'The cargo ship reached the port of call at dawn.',
    'The firewall logs mention the port of call.',
  ]) {
    const masked = maskTerms(text, [], 'zh-CN', en)
    assert.equal(masked.restore(masked.masked), text, text)
  }
  assert.deepEqual(senseHints('bank', { before: 'He sat on the ', after: ' of the river.' }), ['river'])
})
test('opted-in webFrame single-word selections reach MT before falling back to static sense glosses', async () => {
  const calls: string[] = []
  const framed = await translateText(
    'bank',
    async (chunk) => {
      calls.push(chunk)
      return '他坐在河的⟦0⟧岸边⟦1⟧。'
    },
    [],
    'zh-CN',
    1700,
    { ...en, senses: ['river'] },
    { before: 'He sat on the', after: 'of the river' },
  )
  assert.equal(framed, '岸边')
  assert.deepEqual(calls, ['He sat on the ⟦0⟧bank⟦1⟧ of the river'])

  const damagedCalls: string[] = []
  const fallback = await translateText(
    'bank',
    async (chunk) => {
      damagedCalls.push(chunk)
      return '他坐在河岸边。'
    },
    [],
    'zh-CN',
    1700,
    { ...en, senses: ['river'] },
    { before: 'He sat on the', after: 'of the river' },
  )
  assert.equal(fallback, '河岸')
  assert.deepEqual(damagedCalls, ['He sat on the ⟦0⟧bank⟦1⟧ of the river'])

  // Without webFrame, static sense gloss still resolves locally with 0 MT calls.
  assert.equal(
    await translateText('bank', local, [], 'zh-CN', 1700, { ...en, senses: ['river'] }),
    '河岸',
  )

  // Fully masked brand and glossary selections still resolve locally even with webFrame.
  assert.equal(
    await translateText(
      'OpenAI',
      local,
      [],
      'zh-CN',
      1700,
      { ...en, senses: ['ai'] },
      {
        before: 'Released by',
        after: 'today',
      },
    ),
    'OpenAI',
  )
  assert.equal(
    await translateText(
      'OpenClaw',
      local,
      [{ from: 'OpenClaw', to: 'OpenClaw' }],
      'zh-CN',
      1700,
      { ...en, senses: ['ai'] },
      { before: 'Built with', after: 'tools' },
    ),
    'OpenClaw',
  )
})
