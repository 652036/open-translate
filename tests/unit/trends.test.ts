import test from 'node:test'
import assert from 'node:assert/strict'
import { clarifyMeasures, repairTrends } from '../../src/shared/trends'
import { maskTerms, translateText } from '../../src/shared/text'

test('Each numeric change has its own direction, including omitted verbs and negative values', () => {
  const text = 'Output went from 52 to 65 W, mass from 1.22 to 1.08 kg, and losses from 26 to 17 W.'
  const wrong = '功率从 52 瓦增至 65 瓦，质量从 1.22 公斤增至 1.08 公斤，损耗从 26 瓦增至 17 瓦。'
  const corrected = '功率从 52 瓦增至 65 瓦，质量从 1.22 公斤降至 1.08 公斤，损耗从 26 瓦降至 17 瓦。'
  assert.equal(repairTrends(clarifyMeasures(text), wrong, false), corrected)
  assert.equal(repairTrends(text, corrected, false), corrected)
  assert.equal(
    maskTerms('Rate went from 56 to 84 tokens/s.', [], 'zh-CN', { source: 'auto', webMT: true }).restore(
      '吞吐量从 56 个令牌/秒下降到 84 个令牌/秒，另有 4 个令牌。',
    ),
    '吞吐量从 56 tokens/s 上升到 84 tokens/s，另有 4 个令牌。',
  )
  assert.equal(
    repairTrends('It went from −6 to -13 °C.', '气温从-6°C 升至-13°C。', false),
    '气温从-6°C 降至-13°C。',
  )
  assert.equal(
    repairTrends('Churn went from 4.9% to 3.1%.', '流失率從4.9%飆升至3.1%。', true),
    '流失率從4.9%下降至3.1%。',
  )
  assert.equal(
    repairTrends('Views went from 1,200 to 4,000.', '浏览量由1200下降到了4000。', false),
    '浏览量由1200上升到了4000。',
  )
  assert.equal(
    repairTrends('From 71 to 64, from 18 to 12.', '從 18 增加到 12，從 71 增加到 64。', true),
    '從 18 減少到 12，從 71 減少到 64。',
  )
})

test('Localised monetary scales require both original amounts and the same currency', () => {
  const source = 'Quarterly revenue went from $46M to $39M, margin from 12% to 15%.'
  assert.equal(
    repairTrends(source, '营收从 4600 万美元增至 3900 万美元，利润率从12%降至15%。', false),
    '营收从 4600 万美元降至 3900 万美元，利润率从12%升至15%。',
  )
  assert.equal(
    repairTrends('Sales went from €1.2B to €1.7B.', '銷量從12億歐元下降到17億歐元。', true),
    '銷量從12億歐元上升到17億歐元。',
  )
  assert.equal(
    repairTrends('Costs went from $1.5k to $1.2k.', '成本从1500美元涨至1200美元。', false),
    '成本从1500美元降至1200美元。',
  )
  assert.equal(
    repairTrends('Mass went from 4 to 3 kg.', '重量从4千克增至3千克。', false),
    '重量从4千克降至3千克。',
  )
  for (const out of [
    '从 4600 万美元增至 3901 万美元',
    '从 46 万美元增至 39 万美元',
    '从 4600 万欧元增至 3900 万欧元',
    '从 4600 万美元增至 3900 万英镑',
    '从 46 万次增加到 39 万次',
  ]) {
    assert.equal(repairTrends(source, out, false), out)
  }
})

test('Only comparable pairs in the source can authorize edits, with no unit conversions', () => {
  for (const source of [
    'From 25 ms to 2 seconds.',
    'From 25 kg to 2 tonnes.',
    'From 25% to 2 points.',
    'From $25 to €2.',
    'From $25k to $2M.',
    'From 25 to 2 million.',
    'From 25 to 2.0.1.',
    'From 25 to 2/3.',
    'From 25 to 2:30.',
    'From 25 to 2,300.',
    'Her ranking went from 25 to 2.',
    'It moved from 25 to 2nd.',
    'It went from 25 to 2 and from 25 ms to 2 s.',
    'From 25 to 25.',
    'We hit 25, then 2.',
    'From 25 to ⟦2⟧.',
    'From 2 to 25.',
  ]) {
    const text = '从25增加到2'
    assert.equal(repairTrends(source, text, false), text, source)
  }
  for (const output of [
    '现在从8增加到2。',
    '从25增加到21',
    '从25增加到2.8',
    '由25增至2,700',
    '从25变为2',
    '从25至2',
    '从25⟦0⟧增加到2',
    '排名从25位上升到2',
  ]) {
    assert.equal(repairTrends('From 25 to 2.', output, false), output)
  }
  assert.equal(
    clarifyMeasures('from 2 to 7 Nm/kg, from 40 to 60 km/h'),
    'from 2 to 7 Nm/kg, from 40 to 60 km/h',
  )
})

test('Direction repairs stay inside enhanced web English-to-Chinese and outside masked values', async () => {
  const source = 'The time went from 84 to 59.'
  const response = '耗时从84增加到59。'
  const translate = (options?: Parameters<typeof translateText>[5]) =>
    translateText(source, async () => response, [], 'zh-CN', 1700, options)
  assert.equal(await translate({ source: 'auto', webMT: true }), '耗时从84减少到59。')
  for (const settings of [
    undefined,
    { source: 'en' },
    { source: 'es', webMT: true },
    { source: 'en', webMT: true, literal: true },
  ] as const) {
    assert.equal(await translate(settings), response)
  }
  assert.equal(
    await translateText(
      source,
      async () => assert.fail('masked term must be local'),
      [{ from: source, to: response }],
      'zh-CN',
      1700,
      { source: 'auto', webMT: true },
    ),
    response,
  )
})

test('Bidirectional English and Chinese ranking guards stop at clause boundaries', () => {
  for (const [source, output] of [
    ['We moved from 5 to 1 in the rankings.', '我们在排名中从 5 上升到 1。'],
    ['Our app climbed from 12 to 3 on the leaderboard.', '我们的应用在排行榜上从 12 上升到 3。'],
    ['The team rose from 8 to 2 in the standings.', '球队在积分榜上从 8 上升到 2。'],
    ['We moved from 5 to 1 in the rankings.', '我们从 5 上升到 1。'],
    ['Our app climbed from 12 to 3 on the leaderboard.', '我们的应用从 12 上升到 3。'],
    ['The team rose from 8 to 2 in the standings.', '球队从 8 上升到 2。'],
  ]) {
    assert.equal(repairTrends(source, output, false), output, source)
  }

  for (const output of [
    '我们在排名中从 5 上升到 1。',
    '我们在排行中从 5 上升到 1。',
    '积分榜从 5 上升到 1。',
    '積分榜從 5 上升到 1。',
    '榜单从 5 上升到 1。',
    '榜單從 5 上升到 1。',
    '名次从 5 上升到 1。',
    '位次从 5 上升到 1。',
    '顺位从 5 上升到 1。',
    '順位從 5 上升到 1。',
    '我们从 5 上升到 1（排名）。',
    '球队从 5 上升到 1 的积分榜位置。',
    '我们从 5 上升到 1 名。',
  ]) {
    assert.equal(repairTrends('We moved from 5 to 1.', output, false), output, output)
  }

  assert.equal(
    repairTrends(
      'We moved from 5 to 1 in the rankings, and errors dropped from 100 to 20.',
      '我们在排名中从 5 上升到 1，错误数从 100 增加到 20。',
      false,
    ),
    '我们在排名中从 5 上升到 1，错误数从 100 减少到 20。',
  )
  assert.equal(
    repairTrends(
      'Errors dropped from 100 to 20. We moved from 5 to 1 in the rankings.',
      '错误数从 100 增加到 20。我们在排名中从 5 上升到 1。',
      false,
    ),
    '错误数从 100 减少到 20。我们在排名中从 5 上升到 1。',
  )
})

test('Unitless pairs before long words and explicit >10-letter units are repaired without loosening unit guards', () => {
  assert.equal(
    repairTrends('Errors dropped from 100 to 20 immediately.', '错误数立即从 100 增加到 20。', false),
    '错误数立即从 100 减少到 20。',
  )
  assert.equal(
    repairTrends('Errors dropped from 100 to 20 immediately.', '錯誤數立即從 100 增加到 20。', true),
    '錯誤數立即從 100 減少到 20。',
  )
  assert.equal(
    repairTrends('Latency fell from 500 to 120 significantly.', '延迟显著从 500 增加到 120。', false),
    '延迟显著从 500 减少到 120。',
  )
  assert.equal(
    repairTrends('Latency fell from 500 to 120 significantly.', '延遲顯著從 500 增加到 120。', true),
    '延遲顯著從 500 減少到 120。',
  )
  assert.equal(
    repairTrends(
      'Latency dropped from 500 milliseconds to 120 milliseconds.',
      '延迟从 500 毫秒增加到 120 毫秒。',
      false,
    ),
    '延迟从 500 毫秒减少到 120 毫秒。',
  )
  assert.equal(
    repairTrends(
      'Jitter fell from 500 microseconds to 120 microseconds.',
      '抖动从 500 microseconds 增加到 120 microseconds。',
      false,
    ),
    '抖动从 500 microseconds 减少到 120 microseconds。',
  )
  for (const source of [
    'Latency dropped from 500 milliseconds to 120 seconds.',
    'Latency dropped from 500 ms to 120 milliseconds.',
    'From 500 to 120 million immediately.',
    'It moved from 500 to 120th immediately.',
  ]) {
    const text = '从 500 增加到 120。'
    assert.equal(repairTrends(source, text, false), text, source)
  }
})
