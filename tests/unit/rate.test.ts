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
const settings = { ...defaults(), cache: false, enhance: false, minuteLimits: { google: 100 } }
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
  // Prior minute history, outside both short burst windows.
  let times = Array<number>(size).fill(Date.now() - 2000)
  return {
    read: () => times,
    write: (next: number[]) => {
      times = next
    },
  }
}

test('With an explicit minute limit Google starts at most 100 requests in every rolling minute and resumes without a total cap', async (t) => {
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
  assert.equal(times.length, 21)
  for (let i = 0; i < 4; i++) await tick(1050)
  assert.equal(times.length, 100)
  await tick(35_799)
  assert.equal(times.length, 100)
  await tick(1)
  assert.equal(times.length, 101)
  await tick(19_999)
  assert.equal(times.length, 101)
  await tick(1)
  assert.equal(times.length, 121)
  for (let i = 0; i < 4; i++) await tick(1050)
  assert.equal(times.length, 200)
  for (let i = 0; i < 150 && times.length < 301; i++) await tick(1050)
  await rest
  assert.equal(times.length, 301)
  for (let i = 20; i < times.length; i++) assert.ok(times[i] - times[i - 20] >= 1050)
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
  await tick(57_999)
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
    await tick(57_999)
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
  await tick(57_399)
  assert.equal(calls, 1)
  await tick(1)
  await pending
  assert.equal(calls, 2)
  await tick(9999)
  await assert.rejects(run(), /429/)
  // Both attempts started within 60 seconds. Rejecting during cooldown spends no slot.
  assert.equal(store.read().length, 2)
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
  await tick(57_999)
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

test('Default keyless services have distinct burst windows and no shared or 100/minute ceiling', async (t) => {
  const tick = clock(t)
  const starts: { google: number[]; bing: number[] } = { google: [], bing: [] }
  const s = { ...settings, minuteLimits: {} }
  const q = new TranslatorQueue(async ({ provider, text }) => {
    starts[provider as 'google' | 'bing'].push(Date.now())
    return text
  })
  const run = (provider: 'google' | 'bing', i: number) =>
    q.translate({ ...job, provider, text: 'Item ' + i }, 'en', s, signal())
  for (const id of ['google', 'bing'] as const) {
    for (let i = 0; i < 20; i++) await run(id, i)
    assert.equal(starts[id].length, 20)
  }
  const google = run('google', 20),
    ms = run('bing', 20)
  await setImmediate()
  await tick(1049)
  assert.equal(starts.google.length, 20)
  await tick(1)
  await google
  assert.equal(starts.bing.length, 20)
  await tick(200)
  await ms
  for (let i = 0; i < 5; i++) {
    await tick(1250)
    for (const provider of ['google', 'bing'] as const)
      for (let j = 0; j < 20; j++) await run(provider, 21 + i * 20 + j)
  }
  for (const id of ['google', 'bing'] as const) {
    assert.equal(starts[id].length, 121)
    assert.ok(starts[id].at(-1)! - starts[id][0] < 60000)
    for (let i = 20; i < starts[id].length; i++)
      assert.ok(starts[id][i] - starts[id][i - 20] >= (id === 'google' ? 1050 : 1250))
  }
})

test('Changing a minute cap rechecks blocked jobs without resetting history or starting other providers', async (t) => {
  const tick = clock(t)
  const sent: string[] = []
  const q = new TranslatorQueue(async ({ text }) => {
    sent.push(text)
    return text
  })
  const call = (text: string, limit: number, provider: 'google' | 'bing' = 'google') =>
    q.translate(
      { ...job, text, provider },
      'en',
      { ...settings, minuteLimits: { [provider]: limit } },
      signal(),
    )
  await call('Alpha', 1)
  await tick(1000)
  const pending = call('Beta', 1)
  await tick(600)
  assert.deepEqual(sent, ['Alpha'])
  await call('Other', 1, 'bing')
  q.setLimits({ google: 3, bing: 1 })
  await pending
  await tick(200)
  await call('Gamma', 3)
  const last = call('Delta', 1)
  await setImmediate()
  await tick(59999)
  assert.deepEqual(sent, ['Alpha', 'Other', 'Beta', 'Gamma'])
  await tick(1)
  await last
  assert.equal(sent.at(-1), 'Delta')
  const later = call('Epsilon', 1)
  await setImmediate()
  q.setLimits({})
  await later
  assert.equal(sent.at(-1), 'Epsilon')
})

test('Realtime captions can pass waiting paragraphs without increasing concurrency', async () => {
  const sent: string[] = []
  let release!: () => void
  const hold = new Promise<void>((yes) => {
    release = yes
  })
  const q = new TranslatorQueue(async ({ text }) => {
    sent.push(text)
    await hold
    return text
  })
  const run = (text: string, realtime = false) =>
    q.translate({ ...job, text, realtime }, 'en', settings, signal())
  const active = [run('a'), run('b'), run('c')]
  await setImmediate()
  const queued = [run('four'), run('five'), run('caption', true)]
  await setImmediate()
  assert.deepEqual(sent, ['a', 'b', 'c'])
  release()
  await Promise.all([...active, ...queued])
  assert.deepEqual(sent, ['a', 'b', 'c', 'caption', 'four', 'five'])
})

test('Three or more rate-limited Google requests do not block Bing or occupy Bing concurrency slots', async (t) => {
  const tick = clock(t)
  const store = history(100)
  let releaseBing!: () => void
  const holdBing = new Promise<void>((done) => {
    releaseBing = done
  })
  const sent: string[] = []
  const q = new TranslatorQueue(async ({ provider, text }) => {
    sent.push(provider + ':' + text)
    if (provider === 'bing') await holdBing
    return text
  }, store)
  const run = (provider: 'google' | 'bing', text: string) =>
    q.translate({ ...job, provider, text }, 'en', settings, signal())
  const google = ['g1', 'g2', 'g3', 'g4'].map((text) => run('google', text))
  await setImmediate()
  assert.deepEqual(sent, [])
  const bing = ['b1', 'b2', 'b3', 'b4'].map((text) => run('bing', text))
  await setImmediate()
  assert.deepEqual(sent, ['bing:b1', 'bing:b2', 'bing:b3'])
  releaseBing()
  await Promise.all(bing)
  assert.deepEqual(sent, ['bing:b1', 'bing:b2', 'bing:b3', 'bing:b4'])
  await tick(57_999)
  assert.equal(sent.length, 4)
  await tick(1)
  await Promise.all(google)
  assert.equal(sent.length, 8)
})

test('Realtime captions preempt sleeping paragraphs on the next expiring rolling-minute slot', async (t) => {
  const tick = clock(t)
  const times = [Date.now() - 2000, ...Array<number>(99).fill(Date.now() - 1000)]
  const store = {
    read: () => times,
    write: (next: number[]) => {
      times.splice(0, times.length, ...next)
    },
  }
  const sent: string[] = []
  const q = new TranslatorQueue(async ({ text }) => {
    sent.push(text)
    return text
  }, store)
  const run = (text: string, realtime = false) =>
    q.translate({ ...job, text, realtime }, 'en', settings, signal())
  const paragraphs = ['p1', 'p2', 'p3', 'p4'].map((text) => run(text))
  await setImmediate()
  assert.deepEqual(sent, [])
  const caption = run('caption', true)
  await setImmediate()
  await tick(57_999)
  assert.deepEqual(sent, [])
  await tick(1)
  await caption
  assert.deepEqual(sent, ['caption'])
  await tick(1000)
  await Promise.all(paragraphs)
  assert.equal(sent[0], 'caption')
  assert.equal(sent.length, 5)
})

test('Realtime captions preempt sleeping paragraphs on the next expiring burst-window slot', async (t) => {
  const tick = clock(t)
  const sent: string[] = []
  const s = { ...settings, minuteLimits: {} }
  const q = new TranslatorQueue(async ({ text }) => {
    sent.push(text)
    return text
  })
  const run = (text: string, realtime = false) =>
    q.translate({ ...job, text, realtime }, 'en', s, signal())
  await run('seed-0')
  await tick(200)
  await Promise.all(Array.from({ length: 19 }, (_, i) => run('seed-' + (i + 1))))
  sent.length = 0
  const paragraphs = ['p1', 'p2', 'p3', 'p4'].map((text) => run(text))
  await setImmediate()
  assert.deepEqual(sent, [])
  const caption = run('caption', true)
  await setImmediate()
  await tick(849)
  assert.deepEqual(sent, [])
  await tick(1)
  await caption
  assert.deepEqual(sent, ['caption'])
  await tick(200)
  await Promise.all(paragraphs)
  assert.equal(sent[0], 'caption')
  assert.equal(sent.length, 5)
})

test('HTTP 429 cooldown wakes sleeping waiters immediately without waiting for the 20s slice or spending slots', async (t) => {
  const tick = clock(t)
  const store = history(99)
  let rejectActive!: (err: Error) => void
  const activeHold = new Promise<string>((_, reject) => {
    rejectActive = reject
  })
  const sent: string[] = []
  const q = new TranslatorQueue(async ({ provider, text }) => {
    sent.push(provider + ':' + text)
    if (provider === 'google' && text === 'active') return activeHold
    return text
  }, store)
  const run = (text: string, provider: 'google' | 'bing' = 'google') =>
    q.translate({ ...job, provider, text }, 'en', settings, signal())
  const active = assert.rejects(run('active'), /429/)
  await setImmediate()
  assert.deepEqual(sent, ['google:active'])
  assert.equal(store.read().length, 100)
  const sleeping = ['w1', 'w2', 'w3'].map((text) => assert.rejects(run(text), /429/))
  await setImmediate()
  // Trigger HTTP 429 with a 10s Retry-After while w1..w3 are sleeping in WebWindow.
  rejectActive(new HttpError(429, 10))
  await Promise.all([active, ...sleeping])
  // All sleeping waiters rejected immediately without advancing the clock or consuming slots.
  assert.deepEqual(sent, ['google:active'])
  assert.equal(store.read().length, 100)
  // Bing remains unaffected by Google's 429 cooldown.
  assert.equal(await run('bing-ok', 'bing'), 'bing-ok')
  // Once the 10s cooldown and minute window expire, Google resumes normally.
  await tick(58_000)
  assert.equal(await run('recovered'), 'recovered')
})

test('Persisted cooldowns survive a simulated MV3 worker restart and clear(), and respect the 900s cap', async (t) => {
  const tick = clock(t)
  let stored: unknown
  const sessionStore = {
    async read() {
      return stored ? structuredClone(stored) : undefined
    },
    write(next: unknown) {
      stored = structuredClone(next)
    },
  }
  const startStore = history(0)
  let hits = 0
  const fetcher = async () => {
    if (++hits === 1) throw new HttpError(429, 30)
    return '译文'
  }
  const firstWorker = new TranslatorQueue(fetcher, startStore, undefined, sessionStore)
  await assert.rejects(firstWorker.translate(job, 'en', settings, signal()), /429/)
  assert.equal(hits, 1)
  assert.equal(startStore.read().length, 1)

  // Simulate MV3 service worker restart with a brand-new queue sharing the same session store.
  const restartedWorker = new TranslatorQueue(fetcher, startStore, undefined, sessionStore)
  await assert.rejects(restartedWorker.translate(job, 'en', settings, signal()), /429/)
  restartedWorker.clear()
  await tick(29_999)
  await assert.rejects(restartedWorker.translate(job, 'en', settings, signal()), /429/)
  // Rejecting during a restored cooldown must not call the fetcher or spend a rate-limit slot.
  assert.equal(hits, 1)
  assert.equal(startStore.read().length, 1)
  // Another provider is unaffected.
  assert.equal(
    await restartedWorker.translate({ ...job, provider: 'bing' }, 'en', settings, signal()),
    '译文',
  )
  assert.equal(hits, 2)
  await tick(1)
  assert.equal(await restartedWorker.translate(job, 'en', settings, signal()), '译文')
  assert.equal(hits, 3)
})

test('Corrupted or clock-skewed persisted cooldowns are ignored and storage failures fall back to memory', async (t) => {
  const tick = clock(t)
  const now = Date.now()
  let stored: unknown = {
    google: now + 900_001,
    bing: Number.MAX_SAFE_INTEGER,
    openai: now - 1,
    deepl: 'bad',
    unknownEngine: now + 60_000,
    claude: now + 10_000,
  }
  const sessionStore = {
    async read() {
      return stored
    },
    write(next: unknown) {
      stored = next
    },
  }
  let hits = 0
  const queue = new TranslatorQueue(
    async () => {
      hits++
      return '译文'
    },
    undefined,
    undefined,
    sessionStore,
  )
  // Out-of-bounds (> now + 900_000) and malformed entries must not lock out providers.
  assert.equal(await queue.translate(job, 'en', settings, signal()), '译文')
  assert.equal(await queue.translate({ ...job, provider: 'bing' }, 'en', settings, signal()), '译文')
  assert.equal(await queue.translate({ ...job, provider: 'openai' }, 'en', settings, signal()), '译文')
  assert.equal(await queue.translate({ ...job, provider: 'deepl' }, 'en', settings, signal()), '译文')
  // Valid in-bounds deadline is enforced.
  await assert.rejects(queue.translate({ ...job, provider: 'claude' }, 'en', settings, signal()), /429/)
  assert.equal(hits, 4)

  // Storage failures are non-fatal and fall back to the in-memory cooldown map.
  let failingHits = 0
  const brokenStore = {
    async read() {
      throw new Error('session unavailable')
    },
    write() {
      throw new Error('quota exceeded')
    },
    subscribe() {
      throw new Error('unsupported')
    },
  }
  const fallbackQueue = new TranslatorQueue(
    async () => {
      if (++failingHits === 1) throw new HttpError(429, 10)
      return '译文'
    },
    undefined,
    undefined,
    brokenStore,
  )
  await assert.rejects(fallbackQueue.translate(job, 'en', settings, signal()), /429/)
  await assert.rejects(fallbackQueue.translate(job, 'en', settings, signal()), /429/)
  assert.equal(failingHits, 1)
  await tick(10_000)
  assert.equal(await fallbackQueue.translate(job, 'en', settings, signal()), '译文')
  assert.equal(failingHits, 2)
})

test('Web quota counts HTTP starts only, including when a queued paragraph is cancelled', async () => {
  const log = history(0)
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  const q = new TranslatorQueue(async ({ text }) => {
    await hold
    return text
  }, log)
  const controller = new AbortController()
  const active = ['a', 'b', 'c'].map((text) => q.translate({ ...job, text }, 'en', settings, signal()))
  await setImmediate()
  const queued = assert.rejects(
    q.translate({ ...job, text: 'cancel me' }, 'en', settings, controller.signal),
    /cancelled/,
  )
  await setImmediate()
  assert.equal(log.read().length, 3)
  controller.abort()
  await queued
  release()
  await Promise.all(active)
  assert.equal(log.read().length, 3)
})

test('Model providers enforce independent per-provider concurrency limits', async () => {
  let ollamaActive = 0,
    ollamaPeak = 0,
    openaiActive = 0,
    openaiPeak = 0
  let releaseOllama!: () => void
  let releaseOpenai!: () => void
  const holdOllama = new Promise<void>((r) => {
    releaseOllama = r
  })
  const holdOpenai = new Promise<void>((r) => {
    releaseOpenai = r
  })
  const q = new TranslatorQueue(async ({ provider, text }) => {
    if (provider === 'ollama') {
      ollamaPeak = Math.max(ollamaPeak, ++ollamaActive)
      await holdOllama
      ollamaActive--
    } else {
      openaiPeak = Math.max(openaiPeak, ++openaiActive)
      await holdOpenai
      openaiActive--
    }
    return text
  })
  const ollamaJobs = [1, 2, 3].map((i) =>
    q.translate(
      { ...job, provider: 'ollama', profile: { concurrency: 1 }, text: 'o' + i },
      undefined,
      settings,
      signal(),
    ),
  )
  const openaiJobs = [1, 2, 3, 4, 5].map((i) =>
    q.translate(
      { ...job, provider: 'openai', profile: { concurrency: 4 }, text: 'a' + i },
      undefined,
      settings,
      signal(),
    ),
  )
  await setImmediate()
  assert.equal(ollamaPeak, 1)
  assert.equal(openaiPeak, 4)
  releaseOllama()
  releaseOpenai()
  await Promise.all([...ollamaJobs, ...openaiJobs])
  assert.equal(ollamaPeak, 1)
  assert.equal(openaiPeak, 4)
})

test('Model providers enforce rolling 60-second RPM caps, cancellation, and 429 cooldowns', async (t) => {
  const tick = clock(t)
  const starts: number[] = []
  let fail429 = false
  const q = new TranslatorQueue(async ({ text }) => {
    starts.push(Date.now())
    if (fail429) {
      fail429 = false
      throw new HttpError(429, 10)
    }
    return text
  })
  const run = (text: string, s = signal()) =>
    q.translate(
      { ...job, provider: 'groq', profile: { concurrency: 2, rpm: 2 }, text },
      undefined,
      settings,
      s,
    )
  await Promise.all([run('p1'), run('p2')])
  assert.equal(starts.length, 2)

  // Third request waits for the rolling 60-second window; cancelled fourth request spends no slot.
  const cancel = new AbortController()
  const third = run('p3')
  const fourth = assert.rejects(run('p4', cancel.signal), /cancelled/)
  await setImmediate()
  cancel.abort()
  await fourth
  await tick(59_999)
  assert.equal(starts.length, 2)
  await tick(1)
  assert.equal(await third, 'p3')
  assert.equal(starts.length, 3)

  // Retry-After 429 cooldown still suspends the model provider.
  fail429 = true
  await assert.rejects(run('p5'), /429/)
  await assert.rejects(run('p6'), /429/)
  assert.equal(starts.length, 4)
  await tick(10_000)
  await tick(50_000)
  assert.equal(await run('p7'), 'p7')
  assert.equal(starts.length, 5)
})
