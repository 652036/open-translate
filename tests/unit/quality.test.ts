import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildRequest } from '../../src/background/provider'
import { TranslatorQueue } from '../../src/background/queue'
import { normalizeSettings, defaults } from '../../src/shared/settings'
import { chunks, contextExcerpt, maskTerms, translateText } from '../../src/shared/text'
import { isIdentity } from '../../src/shared/quality'

const google = { source: 'auto', google: true, webLabels: true } as const
const translate = (text: string, callback: (text: string) => string) =>
  translateText(text, async (value) => callback(value), [], 'zh-CN', 1700, google)
const local = () => assert.fail('this phrase should stay local')
test('enhancements migrate on, cache is isolated, the off switch keeps the old path', async () => {
  const s = normalizeSettings({ provider: 'google' })
  assert.equal(s.enhance, true)
  const sent: string[] = []
  const queue = new TranslatorQueue(async (job) => {
    sent.push(job.text)
    return '回去'
  })
  const run = (webLabel = false) =>
    queue.translate({ ...s, text: 'Go Back', webLabel }, 'en', s, new AbortController().signal)
  assert.equal(await run(true), '返回')
  assert.equal(sent.length, 0)
  assert.equal(await run(), '回去')
  s.enhance = false
  assert.equal(await run(true), '回去')
  assert.deepEqual(sent, ['Go Back', 'Go Back'])
})

test('local web labels have narrow language and phrase boundaries and defer to user terms', async () => {
  assert.equal(await translate(' Sign In ', local), ' 登录 ')
  assert.equal(await translate('⟦0⟧Go back⟦1⟧', local), '⟦0⟧返回⟦1⟧')
  assert.equal(await translate('go back to work', () => '回去工作'), '回去工作')
  assert.equal(
    await translateText('Go Back', async () => '返回上一頁', [], 'zh-TW', 480, google),
    '返回上一頁',
  )
  assert.equal(
    await translateText('Go Back', async () => '其他', [], 'zh-CN', 480, { ...google, source: 'de' }),
    '其他',
  )
  assert.equal(
    await translateText('Go Back', local, [{ from: 'go back', to: '上一步' }], 'zh-CN', 480, google),
    '上一步',
  )
  assert.equal(
    await translateText(
      'iPhone 15 + v2.0',
      local,
      [
        { from: 'iPhone 15', to: '指定型号' },
        { from: 'v2.0', to: '第二版' },
      ],
      'zh-CN',
      480,
      google,
    ),
    '指定型号 + 第二版',
  )
})
test('preserve identifiers, dotted handles, package names, tags, models and full versions locally', async () => {
  for (const value of [
    '@Photo.Tools',
    '@demo@social.example',
    '@artist-one',
    '@build/theme-core',
    '#OpenSource',
    '#中文标签',
    '#3DArt',
  ]) {
    assert.ok(isIdentity(value), value)
    assert.equal(await translate(value, local), value)
  }
  for (const value of ['#123', 'C#', 'a@example.com', 'prices @ home', '@name,', '@demo + #js'])
    assert.equal(isIdentity(value), false, value)
  for (const value of [
    'GPT 5.1 Orion + Claude 3.5 Sonnet + Gemini 2.5 Pro',
    'iPhone 16 Pro Max + Surface Pro 9 + Pixel 9 Pro',
    'Node.js 22 + v1.2.3-beta.4',
    'user@example.org + https://example.org/@a#x',
    '@Demo + #WebDev',
  ]) {
    assert.equal(await translate(value, local), value)
  }
  assert.equal(await translate('mobile safari', local), '移动版 Safari')
  const normal = 'Windows are open. Surface tension varies. We went on safari.'
  assert.equal(maskTerms(normal, [], 'zh-CN', google).masked, normal)
})

test('separate word aliases permit natural reordering without leaking names, email, URLs or tags', async () => {
  const text = 'See ⟦0⟧@CraftAndCode⟦1⟧ for details about #MachineLearning.'
  const out = await translate(text, (sent) => {
    assert.equal(sent, 'See @OTX0Q for details about #OTX1Q.')
    return '有关#OTX1Q 的详细信息，请参阅@OTX0Q。'
  })
  assert.equal(out, '有关 #MachineLearning 的详细信息，请参阅 ⟦0⟧@CraftAndCode⟦1⟧。')
  assert.equal(
    await translate('Send reports to hello@example.com or https://example.org', (sent) => {
      assert.equal(sent, 'Send reports to OTX0Q or OTX1Q')
      return '请将报告发送到OTX0Q或OTX1Q'
    }),
    '请将报告发送到 hello@example.com 或 https://example.org',
  )
  assert.equal(
    await translate('Get v2.4.0 from ⟦0⟧the release page⟦1⟧.', (sent) => {
      assert.equal(sent, 'Get OTX0Q from ⟦0⟧the release page⟦1⟧.')
      return '从⟦0⟧发布页⟦1⟧获取OTX0Q。'
    }),
    '从⟦0⟧发布页⟦1⟧获取 v2.4.0。',
  )
})

test('short demo credits disambiguate mobile platforms, without rewriting prose or desktop usage', async () => {
  const sample =
    'Gemini 3.1 Nova + ⟦0⟧@DesignWorks⟦1⟧ official 3D asset (from their website) + iPad Pro running in mobile Safari + hand tracking'
  assert.equal(
    await translate(sample, (sent) => {
      assert.equal(
        sent,
        "OTX0Q + 3D asset from @OTX1Q's official website + running in Safari on OTX2Q + hand tracking",
      )
      return 'OTX0Q + 来自 @OTX1Q 官方网站的 3D 资源 + 在 OTX2Q 上的 Safari 中运行 + 手部追踪'
    }),
    'Gemini 3.1 Nova + 来自 ⟦0⟧@DesignWorks⟦1⟧ 官方网站的 3D 资源 + 在 iPad Pro 上的 Safari 中运行 + 手部追踪',
  )
  for (const src of [
    'iPad Pro running on mobile Safari is a strange phrase.',
    'test + iPad Pro running on desktop Chrome + demo',
    'one + Android 15 running in mobile Firefox + two',
  ]) {
    await translate(src, (sent) => {
      assert.match(sent, /running (?:on|in) OTX/)
      return sent
    })
  }
})

test('punctuation repair requires exact token counts, literal alias text cannot collide', async () => {
  assert.equal(await translate('Read ⟦0⟧more⟦1⟧', () => '阅读【0】更多［［1］］'), '阅读⟦0⟧更多⟦1⟧')
  assert.equal(
    await translate('OTX0Q was built by @BuildTeam', (sent) => {
      assert.equal(sent, 'OTX0Q was built by ⟦0⟧')
      return 'OTX0Q 由⟦0⟧开发'
    }),
    'OTX0Q 由 @BuildTeam 开发',
  )
  for (const bad of ['⟦1⟧失败⟦0⟧', '⟦0⟧错误⟦0⟧', '错误【5】', '错误']) {
    const calls: string[] = []
    const output = await translate('See ⟦0⟧more⟦1⟧', (x) => {
      calls.push(x)
      return x.includes('⟦') ? bad : x === 'See' ? '查看' : '更多'
    })
    assert.equal(output, '查看 ⟦0⟧更多⟦1⟧')
    assert.equal(calls.length, 3)
  }
  for (const bad of ['OTX0Q OTX0Q', 'OTX7Q', '@OTX0Q #OTX5Q', '丢失标记']) {
    assert.equal(await translate('Meet @Artist', (x) => (x === 'Meet' ? '认识' : bad)), '认识 @Artist')
  }
})

test('offline social corpus passes through the real queue without changing any protected value', async () => {
  const samples = JSON.parse(readFileSync('tests/fixtures/quality.json', 'utf8')) as {
    source: string
    keep: string[]
  }[]
  const queue = new TranslatorQueue(async (job) => job.text)
  const s = defaults()
  for (const { source, keep } of samples) {
    const output = await queue.translate({ ...s, text: source }, 'en', s, new AbortController().signal)
    for (const value of keep) assert.ok(output.includes(value), value + ' in ' + output)
    assert.doesNotMatch(output, /OTX\d+Q/)
  }
})
test('context is opt-in, bounded and strips identifiers, markers and personal terms before clipping', () => {
  assert.equal(contextExcerpt(undefined, [], 'zh-CN'), undefined)
  assert.equal(contextExcerpt('x'.repeat(30001), [], 'zh-CN'), undefined)
  const part = contextExcerpt(
    'old '.repeat(200) + '⟦0⟧A⟦1⟧ @hello https://example.com user@example.com private #one tail',
    [{ from: 'private', to: '指定' }],
    'zh-CN',
  )!
  assert.ok(part.length <= 480 && part.endsWith('A tail'))
  assert.doesNotMatch(part, /example|hello|private|#one|⟦/)
  assert.doesNotMatch(contextExcerpt('🍀' + 'a'.repeat(479), [], 'en')!, /^[\udc00-\udfff]/)
  const s = normalizeSettings({
    profiles: { google: { pageContext: true }, openai: { context: true }, deepl: { pageContext: true } },
  })
  assert.equal(s.profiles.google?.pageContext, undefined)
  assert.equal(s.profiles.openai?.pageContext, undefined)
  assert.equal(s.profiles.deepl?.pageContext, true)
  const base = { ...defaults(), provider: 'deepl' as const, key: 'fake', text: 'The handle.' }
  const body = (previous?: string) => JSON.parse(buildRequest({ ...base, previous }).init.body as string)
  assert.equal(body().context, undefined)
  assert.deepEqual(body('A door.').text, ['The handle.'])
  assert.equal(body('A door.').context, 'A door.')
})

test('long mixed-language requests keep complete sentences, valid Unicode and byte limits', () => {
  const text = 'This is the introduction. Talk to Dr. Chen about the results in section 3.14. Then stop.'
  assert.equal(chunks(text, 41)[0], 'This is the introduction. ')
  for (const limit of [32, 36, 50, 83, 120]) {
    const input = ('A long phrase. ' + '中'.repeat(5) + '⟦999999999999⟧🍀 ¡Hola!\n').repeat(120)
    const parts = chunks(input, limit)
    assert.equal(parts.join(''), input)
    assert.ok(parts.every((p) => Buffer.byteLength(p) <= limit))
  }
  for (const value of ['a.'.repeat(14000), '#' + '0'.repeat(29999), 'a'.repeat(30000)]) {
    const { masked, restore } = maskTerms(value, [], 'zh-CN', google)
    assert.equal(restore(masked), value)
  }
})
test('keep release attributions outside the sentence and scope commit vocabulary to exact prefixes', async () => {
  assert.equal(
    await translate('@patch-team (Casey): feat: add an icon PR #734', (sent) => {
      assert.equal(sent, 'add an icon')
      return '添加图标'
    }),
    '@patch-team (Casey)：新功能：添加图标 PR #734',
  )
  assert.equal(
    await translate('fix(parser)!: handle empty input', (sent) => {
      assert.equal(sent, 'handle empty input')
      return '处理空输入'
    }),
    '修复(parser)!：处理空输入',
  )
  for (const source of [
    'It was quite a feat: an amazing race.',
    'The PR team met this morning.',
    'fix it tomorrow',
  ]) {
    await translate(source, (input) => {
      assert.equal(input, source)
      return input
    })
  }
  const linked = 'Read ⟦0⟧PR #287⟦1⟧ for context.'
  assert.equal(
    await translate(linked, (sent) => {
      assert.equal(sent, 'Read OTX0Q for context.')
      return '阅读OTX0Q了解背景。'
    }),
    '阅读 ⟦0⟧PR #287⟦1⟧ 了解背景。',
  )
})
test('Google can recover a complete sentence after a damaged alias without revealing the name', async () => {
  const calls: string[] = []
  const output = await translate('Ask @Studio for help.', (x) => {
    calls.push(x)
    return x.includes('OTX') ? '损坏的结果' : '请向⟦0⟧求助。'
  })
  assert.deepEqual(calls, ['Ask @OTX0Q for help.', 'Ask ⟦0⟧ for help.'])
  assert.equal(output, '请向 @Studio 求助。')
})
test('linked release bylines retain the whole link and do not reinterpret ordinary nouns', async () => {
  const line = '⟦0⟧@Patch-Team (Robin)⟦1⟧: feat(cli): add completion ⟦2⟧PR #539⟦3⟧'
  const result = await translate(line, (x) => {
    assert.equal(x, 'add completion')
    return '添加补全功能'
  })
  assert.equal(result, '⟦0⟧@Patch-Team (Robin)⟦1⟧：新功能(cli)：添加补全功能 ⟦2⟧PR #539⟦3⟧')
  assert.equal(
    await translate('The copilot landed the plane.', (s) => {
      assert.match(s, /copilot/)
      return '副驾驶将飞机降落了。'
    }),
    '副驾驶将飞机降落了。',
  )
})
test('named models and short forms stay in their own post and personal terms win', async () => {
  const source =
    '1. Gemini Helium ⟦0⟧\n2. GPT 6.3 Astra ⟦1⟧\n3. Mythos 5.2 ⟦2⟧\nHelium beats Astra and Mythos.'
  const result = await translate(source, (text) => {
    assert.doesNotMatch(text, /Gemini|Helium|Astra|Mythos|GPT/)
    return text.replace('beats', '超过').replace(' and ', ' 和 ')
  })
  assert.equal(result, source.replace('beats', '超过').replace(' and ', ' 和 '))
  const plain = 'Helium and neon are gases. Astra is a name. Mythos is a book.'
  assert.equal(maskTerms(plain, [], 'zh-CN', google).masked, plain)
  const heading = 'GPT 4.1 Update. Update the app.'
  assert.equal(maskTerms(heading, [], 'zh-CN', google).masked, '⟦0⟧ Update. Update the app.')
  const user = maskTerms('Gemini Helium: Helium', [{ from: 'Helium', to: '自定译法' }], 'zh-CN', google)
  assert.equal(user.restore(user.masked), 'Gemini 自定译法: 自定译法')
})
test('a service may reorder names within a line but cannot swap ranked entries across breaks', async () => {
  const calls: string[] = []
  const result = await translate('First: Gemini Helium ⟦0⟧\nSecond: GPT 6.3 Astra', (text) => {
    calls.push(text)
    if (text.includes('OTX')) return '第一名 OTX1Q ⟦0⟧ 第二名 OTX0Q'
    return text.replace('First:', '第一名').replace('Second:', '第二名')
  })
  assert.equal(calls.length, 2)
  assert.equal(result, '第一名 Gemini Helium ⟦0⟧\n第二名 GPT 6.3 Astra')
})
