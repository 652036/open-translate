/** Explicit live evaluation. Only the fixed synthetic examples are sent. */
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { TranslatorQueue } from '../src/background/queue.ts'
import { request } from '../src/background/provider.ts'
import { defaults } from '../src/shared/settings.ts'

const microsoft = process.argv.includes('--microsoft')
const service = microsoft ? 'Microsoft Translator' : 'Google'
if (!process.argv.includes('--live')) {
  console.log(
    'For the offline checks run npm test. To send the 16 synthetic fixtures to Google, run npm run test:quality -- --live. Add --microsoft for Microsoft Translator only.',
  )
  process.exit(0)
}

const cases = JSON.parse(
  await readFile(new URL('../tests/fixtures/quality.json', import.meta.url), 'utf8'),
)
const results = new Map()
const queue = new TranslatorQueue(async (job, signal) => {
  const key = JSON.stringify([job.source, job.target, job.text])
  if (!results.has(key)) {
    await delay(800)
    results.set(key, await request(job, signal))
  }
  return results.get(key)
})
const s = defaults('zh-CN')
s.provider = microsoft ? 'bing' : 'google'
console.log('Evaluating', service)
const rows = []
const totals = [0, 0]
for (const [idx, { source, keep }] of cases.entries()) {
  const output = []
  for (const enabled of [false, true]) {
    s.enhance = enabled
    const { provider, source: from, target, tone } = s
    const text = await queue.translate(
      { text: source, provider, source: from, target, tone },
      'en',
      s,
      new AbortController().signal,
    )
    const missing = keep.filter((value) => !text.includes(value))
    totals[Number(enabled)] += keep.length - missing.length
    if (!/\p{Script=Han}/u.test(text) || /OTX\d+Q/.test(text)) console.warn('Review item', idx + 1, text)
    output.push(text)
  }
  rows.push({ id: idx + 1, off: output[0], on: output[1] })
}
console.table(rows)
const total = cases.reduce((sum, item) => sum + item.keep.length, 0)
console.log(
  `Exact string matches with enhancements off ${totals[0]}/${total}, on ${totals[1]}/${total}. ${results.size} distinct ${service} requests.`,
)
