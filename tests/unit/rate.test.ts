import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { HttpError, type Job } from '../../src/background/provider'
import { TranslatorQueue } from '../../src/background/queue'
import { defaults } from '../../src/shared/settings'

const job: Job = {
  provider: 'google',
  source: 'en',
  target: 'zh-CN',
  text: 'Read this sentence.',
  tone: 'natural',
}
const settings = { ...defaults(), cache: false, enhance: false }
const signal = () => new AbortController().signal
function clock(t: TestContext) {
  // Start very near a calendar minute boundary.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 119_900 })
  return async (ms: number) => {
    t.mock.timers.tick(ms)
    await setImmediate()
  }
}
function history(size: number) {
  let times = Array<number>(size).fill(Date.now())
  return {
    read: () => times,
    write: (next: number[]) => {
      times = next
    },
  }
}

test('Google starts at most 100 requests in every rolling minute and resumes without a total cap', async (t) => {
  const tick = clock(t)
  const times: number[] = []
  const queue = new TranslatorQueue(async () => {
    times.push(Date.now())
    return '译文'
  })
  const run = (i: number) =>
    queue.translate({ ...job, text: 'Paragraph number ' + i }, 'en', settings, signal())
  await run(0)
  await tick(20_000)
  const rest = Promise.all(Array.from({ length: 300 }, (_, i) => run(i + 1)))
  await setImmediate()
  assert.equal(times.length, 100)
  await tick(39_999)
  assert.equal(times.length, 100)
  await tick(1)
  assert.equal(times.length, 101)
  await tick(19_999)
  assert.equal(times.length, 101)
  await tick(1)
  assert.equal(times.length, 200)
  await tick(40_000)
  assert.equal(times.length, 201)
  await tick(20_000)
  assert.equal(times.length, 300)
  await tick(40_000)
  await rest
  assert.equal(times.length, 301)
  for (let i = 100; i < times.length; i++) assert.ok(times[i] - times[i - 100] >= 60_000)
})

test('A shared call uses one slot. Cache and local hits use none. Clearing the cache keeps history', async (t) => {
  const tick = clock(t)
  const store = history(99)
  const sent: string[] = []
  const queue = new TranslatorQueue(async (data) => {
    sent.push(data.provider)
    return '译文'
  }, store)
  const s = { ...settings, cache: true, enhance: true }
  const run = (args: Partial<Job> = {}) => queue.translate({ ...job, ...args }, 'en', s, signal())
  await Promise.all([run(), run()])
  assert.equal(store.read().length, 100)
  assert.equal(await run(), '译文')
  assert.equal(await run({ webLabel: true, text: 'Go Back' }), '返回')
  queue.clear()
  const waiting = [run(), run({ text: 'Some other words' }), run({ text: 'One more paragraph' })]
  await setImmediate()
  assert.equal(await run({ provider: 'googleCloud' }), '译文')
  assert.deepEqual(sent, ['google', 'googleCloud'])
  await tick(60_000)
  await Promise.all(waiting)
  assert.equal(store.read().length, 3)
  assert.equal(sent.length, 5)
})

test('Cancellation frees both queue positions and shared callers without spending a slot', async (t) => {
  const tick = clock(t)
  const store = history(100)
  const sent: string[] = []
  const queue = new TranslatorQueue(async (data) => {
    sent.push(data.text)
    return '译文'
  }, store)
  const cancel = new AbortController()
  const run = (text: string, s = cancel.signal) =>
    queue.translate({ ...job, text }, undefined, settings, s)
  const cancelled = ['Old cue', 'New cue', 'Expired', 'Queued', 'Keep this'].map((text) =>
    assert.rejects(run(text), /cancelled/),
  )
  const keep = run('Keep this', signal())
  await setImmediate()
  cancel.abort()
  await Promise.all(cancelled)
  await setImmediate()
  await tick(59_999)
  assert.deepEqual(sent, [])
  await tick(1)
  assert.equal(await keep, '译文')
  assert.deepEqual(sent, ['Keep this'])
  assert.equal(store.read().length, 1)
})

test('Chunks and repair attempts each await an actual request slot', async (t) => {
  const tick = clock(t)
  for (const text of ['a'.repeat(1800), 'Before ⟦1⟧after']) {
    const store = history(99)
    const calls: string[] = []
    const queue = new TranslatorQueue(async (data) => {
      calls.push(data.text)
      return '译文'
    }, store)
    const result = queue.translate({ ...job, text }, undefined, settings, signal())
    await setImmediate()
    assert.equal(calls.length, 1)
    await tick(59_999)
    assert.equal(calls.length, 1)
    await tick(1)
    await result
    assert.equal(calls.length, text.includes('⟦') ? 3 : 2)
  }
})

test('A temporary server retry waits for its own slot. An upstream 429 is still honored', async (t) => {
  const tick = clock(t)
  const store = history(99)
  let calls = 0
  const queue = new TranslatorQueue(async () => {
    if (++calls === 1) throw new HttpError(503)
    if (calls === 2) throw new HttpError(429, 10)
    return '译文'
  }, store)
  const run = () => queue.translate(job, undefined, settings, signal())
  const pending = assert.rejects(run(), /429/)
  await setImmediate()
  await tick(600)
  await tick(59_399)
  assert.equal(calls, 1)
  await tick(1)
  await pending
  assert.equal(calls, 2)
  await tick(9999)
  await assert.rejects(run(), /429/)
  assert.equal(store.read().length, 1)
  await tick(1)
  assert.equal(await run(), '译文')
  assert.equal(calls, 3)
})

test('A fresh worker restores the last minute and ignores malformed, future and expired entries', async (t) => {
  const tick = clock(t)
  const store = history(99)
  store.read().push(NaN, Date.now() + 9999, Date.now() - 60_000)
  const times: number[] = []
  const run = () =>
    new TranslatorQueue(async () => {
      times.push(Date.now())
      return '译文'
    }, store).translate(job, undefined, settings, signal())
  await run()
  assert.equal(store.read().length, 100)
  const next = run()
  await setImmediate()
  await tick(59_999)
  assert.equal(times.length, 1)
  await tick(1)
  await next
  assert.equal(times.length, 2)
})

test('Google admits three simultaneous network operations, without serializing responses', async () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  let calls = 0
  const queue = new TranslatorQueue(async () => {
    calls++
    await promise
    return '译文'
  })
  const batch = Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      queue.translate({ ...job, text: 'A line ' + i }, undefined, settings, signal()),
    ),
  )
  await setImmediate()
  assert.equal(calls, 3)
  resolve()
  await batch
  assert.equal(calls, 6)
})
