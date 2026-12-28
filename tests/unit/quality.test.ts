import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildRequest } from '../../src/background/provider'
import { TranslatorQueue } from '../../src/background/queue'
import { langCodes, type Lang } from '../../src/shared/languages'
import { normalizeSettings, defaults } from '../../src/shared/settings'
import { chunks, contextExcerpt, hasWords, maskTerms, translateText } from '../../src/shared/text'
import { changeTitle, isIdentity, modelAliases, translateLabel } from '../../src/shared/quality'

const google = { source: 'auto', webMT: true, webLabels: true } as const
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
  assert.equal(await translateText('Go Back', local, [], 'zh-TW', 480, google), '返回')
  assert.equal(await translateText(' Sign In ', local, [], 'zh-TW', 480, google), ' 登入 ')
  assert.equal(
    await translateText('Go Back', local, [{ from: 'go back', to: '回上一頁' }], 'zh-TW', 480, google),
    '回上一頁',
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

test('zh-TW supports all 61 curated UI labels, mobile credit clarification and Traditional commit titles', async () => {
  const twLabels: Record<string, string> = {
    'go back': '返回',
    'back to top': '返回頂部',
    'go to homepage': '返回首頁',
    'go home': '返回首頁',
    'previous page': '上一頁',
    'next page': '下一頁',
    'show more': '顯示更多',
    'show less': '收合',
    'read more': '閱讀全文',
    'learn more': '了解更多',
    'load more': '載入更多',
    'view all': '檢視全部',
    'see all': '查看全部',
    'view details': '查看詳細資訊',
    'show details': '顯示詳細資訊',
    'hide details': '隱藏詳細資訊',
    'sign in': '登入',
    'sign up': '註冊',
    'sign out': '登出',
    'log in': '登入',
    'log out': '登出',
    'create account': '建立帳號',
    'forgot password?': '忘記密碼？',
    'reset password': '重設密碼',
    'change password': '變更密碼',
    'remember me': '記住我',
    'email address': '電子郵件地址',
    'save changes': '儲存變更',
    'discard changes': '捨棄變更',
    'try again': '重試',
    'copy link': '複製連結',
    'copy to clipboard': '複製到剪貼簿',
    'open in new tab': '在新分頁中開啟',
    'open in a new tab': '在新分頁中開啟',
    'view source': '檢視原始碼',
    'source code': '原始碼',
    'release notes': '版本說明',
    'report a bug': '回報問題',
    'new issue': '新增議題',
    'pull request': '提取要求',
    'pull requests': '提取要求',
    'new pull request': '新增提取要求',
    'merge pull request': '合併提取要求',
    'privacy policy': '隱私權政策',
    'terms of service': '服務條款',
    'no results found': '找不到結果',
    'show password': '顯示密碼',
    'hide password': '隱藏密碼',
    'choose file': '選擇檔案',
    'reply to thread': '回覆討論串',
    'show replies': '顯示回覆',
    'add a comment': '新增留言',
    'send message': '傳送訊息',
    'follow back': '回追',
    'view profile': '檢視個人檔案',
    'enable notifications': '開啟通知',
    'turn on notifications': '開啟通知',
    'two-factor authentication': '雙重驗證',
    'edit profile': '編輯個人檔案',
    'all rights reserved.': '保留所有權利。',
    'coming soon': '即將推出',
  }
  assert.equal(Object.keys(twLabels).length, 61)
  for (const [en, expected] of Object.entries(twLabels)) {
    assert.equal(translateLabel(en, 'en', 'zh-TW'), expected, en)
    assert.equal(translateLabel(en.toUpperCase(), 'auto', 'zh-TW'), expected, en)
    assert.ok(translateLabel(en, 'en', 'zh-CN'), en)
  }
  assert.equal(translateLabel('Sign In', 'de', 'zh-TW'), undefined)
  assert.equal(translateLabel('Sign In', 'en', 'ja'), undefined)

  const translateTW = (text: string, callback: (text: string) => string) =>
    translateText(text, async (value) => callback(value), [], 'zh-TW', 1700, google)

  assert.equal(await translateTW('mobile safari', local), '行動版 Safari')
  const creditSample =
    'Gemini 3.1 Nova + ⟦0⟧@DesignWorks⟦1⟧ official 3D asset (from their website) + iPad Pro running in mobile Safari + hand tracking'
  assert.equal(
    await translateTW(creditSample, (sent) => {
      assert.equal(
        sent,
        "OTX0Q + 3D asset from @OTX1Q's official website + running in Safari on OTX2Q + hand tracking",
      )
      return 'OTX0Q + 來自 @OTX1Q 官方網站的 3D 資產 + 在 OTX2Q 上的 Safari 中執行 + 手部追蹤'
    }),
    'Gemini 3.1 Nova + 來自 ⟦0⟧@DesignWorks⟦1⟧ 官方網站的 3D 資產 + 在 iPad Pro 上的 Safari 中執行 + 手部追蹤',
  )

  const commitPairs: [string, string][] = [
    ['feat', '新功能'],
    ['fix', '修復'],
    ['perf', '效能最佳化'],
    ['refactor', '重構'],
    ['docs', '文件'],
    ['chore', '維護'],
    ['ci', '持續整合'],
    ['deps', '依賴更新'],
  ]
  for (const [kind, expected] of commitPairs) {
    assert.deepEqual(
      changeTitle(`${kind}: update flow`, (k) => k, 'zh-TW'),
      {
        prefix: `${expected}：`,
        body: 'update flow',
        suffix: '',
      },
    )
  }
  assert.equal(
    await translateTW('@patch-team (Casey): Revert fix(parser)!: handle empty input PR #734', (sent) => {
      assert.equal(sent, 'handle empty input')
      return '處理空輸入'
    }),
    '@patch-team (Casey)：還原變更：修復(parser)!：處理空輸入 PR #734',
  )
  assert.equal(
    await translate('@patch-team (Casey): Revert fix(parser)!: handle empty input PR #734', (sent) => {
      assert.equal(sent, 'handle empty input')
      return '处理空输入'
    }),
    '@patch-team (Casey)：撤销更改：修复(parser)!：处理空输入 PR #734',
  )
})

test('all 60 target languages protect proper names, models, software and API identifiers without Chinese leakage', () => {
  const sample =
    'Use Gemini Agent with Claude 3.5 Sonnet and OpenAI API in TypeScript via document.querySelector inside VS Code.'
  const entities = [
    'Gemini Agent',
    'Claude 3.5 Sonnet',
    'OpenAI API',
    'TypeScript',
    'document.querySelector',
    'VS Code',
  ]
  assert.equal(langCodes.length, 60)
  for (const target of langCodes) {
    const protection = maskTerms(sample, [], target, google)
    for (const entity of entities) {
      assert.ok(!protection.masked.includes(entity), `${target} should mask ${entity}`)
    }
    assert.equal(protection.restore(protection.masked), sample, target)
    assert.equal(protection.aliases.size, entities.length, `${target} should emit OTX aliases`)
    assert.equal(
      maskTerms(sample, [], target, { source: 'en' }).aliases.size,
      0,
      `${target} should not emit OTX aliases without webMT`,
    )
    assert.equal(
      maskTerms(`OTX0Q ${sample}`, [], target, google).aliases.size,
      0,
      `${target} should skip OTX aliases on collision`,
    )
    if (target !== 'zh-CN' && target !== 'zh-TW') {
      assert.doesNotMatch(protection.restore(protection.masked), /[\p{Script=Han}]/u, target)
      const mobile = maskTerms('mobile safari and desktop chrome', [], target, google)
      assert.doesNotMatch(mobile.restore(mobile.masked), /[\p{Script=Han}]/u, target)
      assert.equal(mobile.restore(mobile.masked), 'mobile safari and desktop chrome', target)
    }
  }
})

test('non-Chinese targets across scripts emit OTX aliases, deduplicate repeated names, respect glossary priority, preserve inline markup and retry full sentences', async () => {
  const targets: readonly Lang[] = ['ja', 'ko', 'de', 'fr', 'es', 'ru', 'ar']
  const aliasPassage =
    'We compared Gemini Helium and Claude 3.5 Sonnet. Helium is fast, and Sonnet is accurate.'
  const repeatedPassage =
    'OpenAI released Claude 3.5 Sonnet. OpenAI also supports Claude 3.5 Sonnet in VS Code.'
  for (const target of targets) {
    const masked = maskTerms(aliasPassage, [], target, google)
    assert.doesNotMatch(masked.masked, /\b(?:Gemini|Helium|Claude|Sonnet)\b/, target)
    assert.ok(masked.aliases.size > 0, `${target} should emit OTX aliases`)
    assert.equal(masked.restore(masked.masked), aliasPassage, target)

    const repeated = maskTerms(repeatedPassage, [], target, google)
    assert.equal(repeated.aliases.size, 3, `${target} should deduplicate repeated names`)
    assert.equal(
      repeated.masked.replace(/⟦\d+⟧/gu, (key) => repeated.aliases.get(key) ?? key),
      'OTX0Q released OTX1Q. OTX0Q also supports OTX1Q in OTX2Q.',
      target,
    )
    assert.equal(repeated.restore(repeated.masked), repeatedPassage, target)

    const chemical = maskTerms('Helium is a gas.', [], target, google)
    assert.equal(chemical.masked, 'Helium is a gas.', target)

    const mixedChemical = maskTerms(
      'Gemini Helium is a model. Helium is a gas in balloons.',
      [],
      target,
      google,
    )
    assert.match(mixedChemical.masked, /^⟦\d+⟧ is a model\. Helium is a gas in balloons\.$/, target)
    assert.equal(
      mixedChemical.restore(mixedChemical.masked),
      'Gemini Helium is a model. Helium is a gas in balloons.',
      target,
    )

    const glossary = maskTerms(
      'Gemini Helium and VS Code',
      [
        { from: 'Gemini Helium', to: 'CustomModel' },
        { from: 'VS Code', to: 'CustomIDE' },
      ],
      target,
      google,
    )
    assert.equal(glossary.restore(glossary.masked), 'CustomModel and CustomIDE', target)
  }

  const calls: string[] = []
  const output = await translateText(
    'Open ⟦0⟧VS Code⟦1⟧ for TypeScript and ⟦2⟧GitHub Copilot⟦3⟧.',
    async (sent) => {
      calls.push(sent)
      assert.equal(sent, 'Open OTX0Q for OTX1Q and OTX2Q.')
      return sent.replace('Open', 'Öffne').replace('for', 'für').replace('and', 'und')
    },
    [],
    'de',
    1700,
    google,
  )
  assert.equal(calls.length, 1)
  assert.equal(output, 'Öffne ⟦0⟧VS Code⟦1⟧ für TypeScript und ⟦2⟧GitHub Copilot⟦3⟧.')

  // Existing inline markup wrapping translatable text stays as raw ⟦n⟧ markers alongside OTX aliases.
  const markupCalls: string[] = []
  const markupOutput = await translateText(
    'Get TypeScript from ⟦0⟧the release page⟦1⟧.',
    async (sent) => {
      markupCalls.push(sent)
      assert.equal(sent, 'Get OTX0Q from ⟦0⟧the release page⟦1⟧.')
      return 'Holen Sie sich OTX0Q von ⟦0⟧der Release-Seite⟦1⟧.'
    },
    [],
    'de',
    1700,
    google,
  )
  assert.deepEqual(markupCalls, ['Get OTX0Q from ⟦0⟧the release page⟦1⟧.'])
  assert.equal(markupOutput, 'Holen Sie sich TypeScript von ⟦0⟧der Release-Seite⟦1⟧.')

  // Corrupted OTX alias on a non-Chinese target retries the complete sentence with ⟦n⟧ markers before splitting.
  const wholeRetryCalls: string[] = []
  const wholeRetry = await translateText(
    'OpenAI released Claude 3.5 Sonnet for VS Code.',
    async (sent) => {
      wholeRetryCalls.push(sent)
      if (sent.includes('OTX')) return 'OpenAI hat OTX9Q für OTX2Q veröffentlicht.'
      return sent.replace('released', 'veröffentlichte').replace('for', 'für')
    },
    [],
    'de',
    1700,
    google,
  )
  assert.deepEqual(wholeRetryCalls, ['OTX0Q released OTX1Q for OTX2Q.', '⟦1⟧ released ⟦0⟧ for ⟦2⟧.'])
  assert.equal(wholeRetry, 'OpenAI veröffentlichte Claude 3.5 Sonnet für VS Code.')

  const retryCalls: string[] = []
  const reordered = await translateText(
    'First: Gemini Helium ⟦0⟧\nSecond: Claude 3.5 Sonnet',
    async (sent) => {
      retryCalls.push(sent)
      if (sent.includes('First:') && sent.includes('Second:')) {
        return sent.includes('OTX')
          ? 'Erstens: OTX1Q ⟦0⟧\nZweitens: OTX0Q'
          : 'Erstens: ⟦1⟧ ⟦0⟧\nZweitens: ⟦2⟧'
      }
      return sent.replace('First:', 'Erstens:').replace('Second:', 'Zweitens:')
    },
    [],
    'de',
    1700,
    google,
  )
  assert.equal(retryCalls[0], 'First: OTX0Q ⟦0⟧\nSecond: OTX1Q')
  assert.equal(retryCalls[1], 'First: ⟦2⟧ ⟦0⟧\nSecond: ⟦1⟧')
  assert.ok(retryCalls.length > 2)
  assert.equal(reordered, 'Erstens: Gemini Helium ⟦0⟧\nZweitens: Claude 3.5 Sonnet')
})

test('model suffix allowlist keeps Title-Case headings, German nouns and generic tiers translatable while preserving known codenames', async () => {
  // Title-Case headings after model versions stay translatable and keep hasWords() true
  for (const [input, expected] of [
    ['Claude 4 Benchmark', '⟦0⟧ Benchmark'],
    ['GPT-5 Coding Performance', '⟦0⟧ Coding Performance'],
    ['Claude 4 System Card', '⟦0⟧ System Card'],
    ['Llama 4 Paper', '⟦0⟧ Paper'],
    ['GPT 4.1 Update', '⟦0⟧ Update'],
    ['GPT 6.5 Nebula', '⟦0⟧ Nebula'],
  ] as const) {
    const masked = maskTerms(input, [], 'zh-CN', { source: 'auto' })
    assert.equal(masked.masked, expected, input)
    assert.equal(hasWords(masked.masked), true, input)
    assert.equal(modelAliases(input).size, 0, input)
  }

  // Model-only codename heading still has no remaining translatable words
  assert.equal(hasWords(maskTerms('Claude 3.5 Sonnet', [], 'zh-CN', { source: 'auto' }).masked), false)

  // Short Title-Case heading still invokes the translation provider instead of being skipped
  const headingCalls: string[] = []
  const headingTranslated = await translate('Claude 4 Benchmark', (sent) => {
    headingCalls.push(sent)
    assert.equal(sent, 'OTX0Q Benchmark')
    return 'OTX0Q 基准测试'
  })
  assert.equal(headingCalls.length, 1)
  assert.equal(headingTranslated, 'Claude 4 基准测试')

  // Capitalized prose words after a model do not leak into passage-wide aliases
  const repeatedHeading = maskTerms(
    'Claude 4 Benchmark. Benchmark scores improved.',
    [],
    'zh-CN',
    google,
  )
  assert.equal(repeatedHeading.masked, '⟦0⟧ Benchmark. Benchmark scores improved.')

  // German capitalized nouns after model versions remain unmasked and unaliased across target languages
  for (const target of ['zh-CN', 'en', 'de'] as const) {
    const german = maskTerms('GPT-5 Leistung und Vergleich', [], target, {
      ...google,
      source: 'de',
    })
    assert.equal(german.masked, '⟦0⟧ Leistung und Vergleich', target)
    assert.equal(hasWords(german.masked), true, target)
    const germanPassage = maskTerms('GPT-5 Leistung und Vergleich. Leistung zählt.', [], target, {
      ...google,
      source: 'de',
    })
    assert.equal(germanPassage.masked, '⟦0⟧ Leistung und Vergleich. Leistung zählt.', target)
  }
  assert.equal(modelAliases('GPT-5 Leistung und Vergleich').size, 0)

  // Generic Title-Case tiers stay masked inside the full model name without registering standalone passage aliases
  for (const [input, expected] of [
    ['Mistral 7B Instruct. Instruct the user.', '⟦0⟧. Instruct the user.'],
    ['Llama 3 Large. Large models need memory.', '⟦0⟧. Large models need memory.'],
    ['Qwen 2.5 Coder. Coder tools vary.', '⟦0⟧. Coder tools vary.'],
    ['Claude 3.7 Thinking. Thinking takes time.', '⟦0⟧. Thinking takes time.'],
    ['Gemini 2.5 Pro. Pro plans cost more.', '⟦0⟧. Pro plans cost more.'],
    ['GPT-4.1 Mini. Mini versions run locally.', '⟦0⟧. Mini versions run locally.'],
    ['GPT-4 Turbo. Turbo mode is optional.', '⟦0⟧. Turbo mode is optional.'],
    ['DeepSeek 3 Chat. Chat logs stay local.', '⟦0⟧. Chat logs stay local.'],
    ['Mistral 3 Medium. Medium size fits.', '⟦0⟧. Medium size fits.'],
    ['Mistral 3 Small. Small size fits.', '⟦0⟧. Small size fits.'],
    ['GPT-4.1 Max. Max tokens apply.', '⟦0⟧. Max tokens apply.'],
  ] as const) {
    const masked = maskTerms(input, [], 'zh-CN', google)
    assert.equal(masked.masked, expected, input)
    assert.equal(modelAliases(input).size, 0, input)
  }

  // Known codenames remain masked and register passage-wide aliases
  for (const [full, alias] of [
    ['GPT 5.1 Orion', 'Orion'],
    ['Gemini 3.1 Nova', 'Nova'],
    ['GPT 6.3 Astra', 'Astra'],
    ['Claude 3.5 Sonnet', 'Sonnet'],
    ['Gpt-5.2 Maple', 'Maple'],
  ] as const) {
    assert.deepEqual([...modelAliases(full)], [alias], full)
    const masked = maskTerms(`${full} is fast. ${alias} is accurate.`, [], 'zh-CN', google)
    assert.doesNotMatch(masked.masked, new RegExp(`\\b${alias}\\b`), full)
    assert.equal(
      masked.restore(masked.masked),
      `${full.replace(/^Gpt/, 'GPT')} is fast. ${alias} is accurate.`,
    )
  }
})
