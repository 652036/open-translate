import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { HttpError, type Job } from '../../src/background/provider'
import { TranslatorQueue } from '../../src/background/queue'
import { defaults } from '../../src/shared/settings'
import { cooldownStore, createTabState, requestLog } from '../../src/userscript/storage'

const job: Job = {
  provider: 'google',
  source: 'en',
  target: 'zh-CN',
  text: 'Read this sentence.',
  tone: 'natural',
}
const settings = { ...defaults(), cache: false, enhance: false }
const signal = () => new AbortController().signal

function installGmMocks(t: TestContext) {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'GM_getValue',
    'GM_setValue',
    'GM_listValues',
    'GM_deleteValue',
    'GM_saveTab',
    'GM_getTabs',
    'GM_addValueChangeListener',
  ]
  const saved = new Map(keys.map((k) => [k, g[k]]))
  t.after(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete g[k]
      else g[k] = v
    }
  })

  const values = new Map<string, string>()
  const listeners = new Map<
    string,
    Set<(key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void>
  >()
  const tabStore = new Map<string, unknown>()
  let activeTab = 'tab-1'

  g.GM_getValue = (key: string, fallback?: string) => values.get(key) ?? fallback
  g.GM_setValue = (key: string, value: string) => {
    const old = values.get(key)
    values.set(key, value)
    for (const fn of listeners.get(key) ?? []) fn(key, old, value, true)
  }
  g.GM_listValues = () => Array.from(values.keys())
  g.GM_deleteValue = (key: string) => {
    values.delete(key)
  }
  g.GM_saveTab = (state: object) => {
    tabStore.set(activeTab, state)
  }
  g.GM_getTabs = (callback: (tabs: Record<string, unknown>) => void) => {
    callback(Object.fromEntries(tabStore.entries()))
  }
  g.GM_addValueChangeListener = (
    key: string,
    listener: (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
  ) => {
    const set = listeners.get(key) ?? new Set()
    set.add(listener)
    listeners.set(key, set)
    return set.size
  }

  return {
    values,
    tabStore,
    setActiveTab(id: string) {
      activeTab = id
    },
  }
}

test('Userscript cooldownStore propagates 429 cooldowns across tabs and falls back on GM errors', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 })
  installGmMocks(t)

  let tab1Hits = 0
  let tab2Hits = 0
  const tab1 = new TranslatorQueue(
    async () => {
      if (++tab1Hits === 1) throw new HttpError(429, 25)
      return '译文1'
    },
    undefined,
    undefined,
    cooldownStore(),
  )
  const tab2 = new TranslatorQueue(
    async () => {
      tab2Hits++
      return '译文2'
    },
    undefined,
    undefined,
    cooldownStore(),
  )

  await assert.rejects(tab1.translate(job, 'en', settings, signal()), /429/)
  assert.equal(tab1Hits, 1)

  // Second tab must immediately honor the persisted/broadcast 429 cooldown for Google.
  await assert.rejects(tab2.translate(job, 'en', settings, signal()), /429/)
  assert.equal(tab2Hits, 0)

  // Bing in second tab is not affected by Google's cooldown.
  assert.equal(await tab2.translate({ ...job, provider: 'bing' }, 'en', settings, signal()), '译文2')
  assert.equal(tab2Hits, 1)

  t.mock.timers.tick(24_999)
  await assert.rejects(tab2.translate(job, 'en', settings, signal()), /429/)
  assert.equal(tab2Hits, 1)

  t.mock.timers.tick(1)
  assert.equal(await tab2.translate(job, 'en', settings, signal()), '译文2')
  assert.equal(tab2Hits, 2)

  // GM storage errors must remain non-fatal and fall back to in-memory cooldowns.
  const g = globalThis as Record<string, unknown>
  g.GM_getValue = () => {
    throw new Error('revoked')
  }
  g.GM_setValue = () => {
    throw new Error('revoked')
  }
  let brokenHits = 0
  const fallback = new TranslatorQueue(
    async () => {
      if (++brokenHits === 1) throw new HttpError(429, 10)
      return 'ok'
    },
    undefined,
    undefined,
    cooldownStore(),
  )
  await assert.rejects(fallback.translate(job, 'en', settings, signal()), /429/)
  await assert.rejects(fallback.translate(job, 'en', settings, signal()), /429/)
  assert.equal(brokenHits, 1)
})

test('Interleaving Google and Bing requestLog reservations preserves both providers in tabStore and ignores legacy entries', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_100_000 })
  const { tabStore } = installGmMocks(t)

  // Seed another tab with a legacy un-namespaced entry and a malformed entry to verify graceful handling.
  tabStore.set('legacy-tab', {
    key: 'ot.google.starts.v1.legacy',
    starts: [Date.now() - 1000],
    pending: Date.now(),
  })
  tabStore.set('malformed-tab', {
    google: { key: 'ot.bing.starts.v1.wrong-prefix', starts: 'not-an-array' },
    bing: null,
  })

  const tab = createTabState()
  const google = requestLog('google', tab)!
  const bing = requestLog('bing', tab)!

  const releaseGoogle = await google.reserve!(signal(), 10, 100)
  assert.equal(typeof releaseGoogle, 'function')

  // Interleave Bing reservation while Google reservation is still pending.
  const releaseBing = await bing.reserve!(signal(), 10, 100)
  assert.equal(typeof releaseBing, 'function')

  const bothPending = tabStore.get('tab-1') as Record<
    string,
    { key: string; starts: number[]; pending?: number }
  >
  assert.ok(bothPending.google?.key.startsWith('ot.google.starts.v1.'))
  assert.equal(bothPending.google?.pending, Date.now())
  assert.ok(bothPending.bing?.key.startsWith('ot.bing.starts.v1.'))
  assert.equal(bothPending.bing?.pending, Date.now())

  // Write Google start and release, then write Bing start and release.
  const t1 = Date.now()
  google.write([t1])
  releaseGoogle!()

  t.mock.timers.tick(50)
  const t2 = Date.now()
  bing.write([t2])
  releaseBing!()

  const afterWrites = tabStore.get('tab-1') as Record<
    string,
    { key: string; starts: number[]; pending?: number }
  >
  assert.deepEqual(afterWrites.google?.starts, [t1])
  assert.equal(afterWrites.google?.pending, undefined)
  assert.deepEqual(afterWrites.bing?.starts, [t2])
  assert.equal(afterWrites.bing?.pending, undefined)

  // Legacy un-namespaced entry in another tab did not pollute Google's read() starts.
  assert.deepEqual(google.read(), [t1])
  assert.deepEqual(bing.read(), [t2])
})
