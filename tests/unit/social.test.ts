import assert from 'node:assert/strict'
import test from 'node:test'
import { buildRequest } from '../../src/background/provider'
import { TranslatorQueue } from '../../src/background/queue'
import { normalizeSettings } from '../../src/shared/settings'
import { figurativeTopic } from '../../src/shared/social'
import { maskTerms, translateText } from '../../src/shared/text'

const enhanced = { source: 'auto', webMT: true } as const
const local = async () => assert.fail('a complete local label should not go to a provider')
const translate = (text: string, send = async (s: string) => s, senses?: string[]) =>
  translateText(text, send, [], 'zh-CN', 1700, { ...enhanced, senses })

test('Figurative expressions need a human subject, an occupation or a confirmed echo', async () => {
  assert.equal(await translate('Is programming cooked?', local), '写代码这行是不是要凉了？')
  assert.equal(await translate('I’m so cooked 😭', local), '我真的完了 😭')
  assert.equal(await translate('Are we cooked?', local), '我们是不是完了？')
  assert.equal(await translate('It is quite cooked.', local, ['figurative']), '这下真的完了。')
  assert.equal(
    await translateText('Is design cooked?', local, [], 'zh-TW', 1700, enhanced),
    '做設計這行是不是要涼了？',
  )
  assert.equal(
    await translate('Are junior developers cooked?'),
    'Do junior developers still have a future?',
  )
  assert.equal(figurativeTopic('Is technical writing cooked?'), true)
  for (const s of [
    'Is the chicken cooked?',
    'Is it cooked?',
    'The eggs are in the oven. Are they cooked?',
    "It's fully cooked.",
    'The books were cooked.',
    'I cooked all day.',
    'I am not cooked.',
    'The rice is soft. It is cooked.',
    'The hill climb starts at noon.',
    'Print this on paper.',
    'On paper:\nI own 3 houses.',
    'Our actual hardware model fell out of the box.',
  ]) {
    assert.equal(figurativeTopic(s), false)
    assert.equal(await translate(s), s)
  }
  assert.equal(
    await translate("It's cooked. Serve the chicken.", undefined, ['figurative']),
    "It's cooked. Serve the chicken.",
  )
})

test('Quantitative posts preserve model names, units, structural markers and the goal of the assignment', async () => {
  const example =
    'Is coding cooked? ⟦0⟧⟦1⟧\nI got Orbit 2.3 and Cedar 1.5 to design a humanoid hip actuator with mass production in mind. ⟦2⟧\nOn paper: ⟦3⟧\n91 Nm peak, 108 Nm/kg ⟦4⟧\n~21% less power consumption than a Nova T9 (est) ⟦5⟧\nØ62 × 57 mm ⟦6⟧\nUses CAN FD and a PCB. ⟦7⟧\nHere’s how it went 🧵:'
  let count = 0
  const out = await translate(example, async (s) => {
    count++
    assert.match(
      s,
      /^I had OTX\d+Q and OTX\d+Q design a hip actuator for a humanoid robot, with mass production as the goal\./,
    )
    assert.match(s, /Estimated power consumption is about 21% lower/)
    assert.doesNotMatch(s, /Orbit|Cedar|Nova|CAN FD|PCB|cooked|🧵|hip actuator with mass/)
    return s
  })
  assert.equal(count, 1)
  for (const value of [
    '写代码这行是不是要凉了？',
    'Orbit 2.3',
    'Cedar 1.5',
    '纸面参数：',
    '峰值扭矩 91 Nm',
    '扭矩密度 108 Nm/kg',
    'Nova T9',
    'Ø62 × 57 mm',
    'CAN FD',
    'PCB',
    '过程如下 🧵：',
  ])
    assert.ok(out.includes(value), value)
  assert.deepEqual(out.match(/⟦\d+⟧/g), example.match(/⟦\d+⟧/g))
  assert.equal(out.split('\n').length, example.split('\n').length)
  assert.equal(
    await translate('I got an iPhone 15 to test an app.'),
    'I got an iPhone 15 to test an app.',
  )
  assert.equal(await translate('The torque density is 83 Nm/kg.'), 'The torque density is 83 Nm/kg.')
})

test('Local clues distinguish technical, sports and launch terms from ordinary usage', async () => {
  assert.equal(
    await translate('We let it hill climb on efficiency with new motor parameters.'),
    'We let it keep optimizing efficiency with new motor parameters.',
  )
  assert.equal(
    await translate('A hill climb on a dirt road near the factory.'),
    'A hill climb on a dirt road near the factory.',
  )
  assert.equal(
    await translate('The patch broke prod again.'),
    'The patch disrupted the production system again.',
  )
  assert.equal(await translate('The rookie sends it to OT!'), 'The rookie sends the game into overtime!')
  assert.equal(await translate('Send it to OT for review.'), 'Send it to OT for review.')
  assert.equal(
    await translate('Payload deployment is complete. The next launch is tomorrow.'),
    '有效载荷部署 is complete. The 下次发射 is tomorrow.',
  )
  assert.equal(await translate('Our next launch is a small app.'), 'Our next launch is a small app.')
  assert.equal(
    await translate('Not another wave of AI slop.'),
    'Not another wave of 粗制滥造的 AI 内容.',
  )
})

test('Slang and release verbs use the surrounding activity without changing ordinary deliveries or meals', async () => {
  assert.equal(
    await translate('Let her cook! Another three-pointer at the buzzer.'),
    '让她好好发挥! Another three-pointer at the buzzer.',
  )
  assert.equal(
    await translate('Patch notes are live. Is this game cooked?'),
    'Patch notes are live. 这游戏是不是要凉了？',
  )
  assert.match(await translate('I’m cooked. I need some sleep.'), /累坏了/)
  assert.match(await translate('Our software team shipped in three days.'), /released the software/)
  assert.equal(
    await translate('Our software team just shipped in two days.'),
    'Our software team just released the software in two days.',
  )
  assert.equal(
    await translate('The developers finally shipped in three days.'),
    'The developers finally released the software in three days.',
  )
  assert.equal(
    await translate('The hotfix was shipped in two hours.'),
    'The hotfix was released in two hours.',
  )
  assert.equal(
    await translate('The app updates were shipped in three days.'),
    'The app updates were released in three days.',
  )
  assert.equal(
    await translate('The open-source deployment has been shipped in two weeks.'),
    'The open-source deployment has been released in two weeks.',
  )
  assert.equal(
    await translate('The hotfix got shipped in one hour.'),
    'The hotfix got released in one hour.',
  )
  assert.match(
    await translate('We designed a humanoid ankle actuator.'),
    /an ankle actuator for a humanoid robot/,
  )
  assert.doesNotMatch(
    await translate('The number of machining operations went from 51 to 44.'),
    /number of the number/i,
  )
  for (const s of [
    'Let her cook!',
    'Let her cook dinner after basketball.',
    'Let him cook! The chicken is in the oven.',
    'The hardware shipped in two days, including the software.',
    'The hotfix shipped in two hours.',
    'The deployment shipped in two days.',
    'The pull request shipped in three hours.',
    'The app update shipped in one week.',
    'A book shipped in two days.',
    'The app is down the page.',
  ])
    assert.equal(await translate(s), s)
  const agent = maskTerms('Claude built it. The agent ran the checks.', [], 'zh-CN', enhanced)
  assert.doesNotMatch(agent.masked, /Claude|agent/i)
  assert.match(
    maskTerms('The estate agent called her after the meeting.', [], 'zh-CN', enhanced).masked,
    /estate agent/,
  )
  assert.match(await translate('The model’s loss dropped while accuracy went up.'), /模型的损失值/)
  assert.equal(await translate('The model’s loss was hard on her.'), 'The model’s loss was hard on her.')
})

test('Personal preferences win. Direct and non-web requests keep the original construction', async () => {
  const text = 'Is programming cooked?'
  const custom = maskTerms(text, [{ from: 'programming', to: '程序设计' }], 'zh-CN', enhanced)
  assert.equal(custom.restore(custom.masked), 'Is 程序设计 cooked?')
  for (const options of [
    { ...enhanced, literal: true },
    { source: 'en' },
    { ...enhanced, source: 'fr' },
  ] as const) {
    assert.equal(maskTerms(text, [], 'zh-CN', options).masked, text)
  }
  assert.equal(maskTerms(text, [], 'ja', enhanced).masked, text)
  const settings = normalizeSettings({ provider: 'openai', target: 'zh-CN', source: 'auto' })
  const body = JSON.stringify(buildRequest({ ...settings, text, key: 'test' }).init.body)
  assert.match(body, /starting value/)
  assert.doesNotMatch(body, /OTX|這行|这行/)
})

test('Cache separates a confirmed echo from a literal occurrence without sending reference text', async () => {
  for (const provider of ['google', 'bing'] as const) {
    const settings = normalizeSettings({ provider, target: 'zh-CN', source: 'auto' })
    let sent = 0
    const queue = new TranslatorQueue(async (job) => {
      sent++
      assert.equal(job.senses, undefined)
      assert.equal(job.previous, undefined)
      assert.equal(job.text, "It's cooked.")
      return '已经煮熟了。'
    })
    const run = (senses?: string[]) =>
      queue.translate(
        { provider, text: "It's cooked.", senses, source: 'auto', target: 'zh-CN', tone: 'natural' },
        'en',
        settings,
        new AbortController().signal,
      )
    assert.equal(await run(), '已经煮熟了。')
    assert.equal(await run(['figurative']), '这下完了。')
    assert.equal(await run(), '已经煮熟了。')
    assert.equal(sent, 1)
  }
})
