import test from 'node:test'
import assert from 'node:assert/strict'
import {
  previousRowSource,
  startBatchTranslation,
  type BatchTranslationSnapshot,
} from '../../src/documents/runner'
import type { Row } from '../../src/documents/model'
import { defaults } from '../../src/shared/settings'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const settings = { ...defaults('en'), provider: 'openai' as const }

test('previousRowSource returns prior source within same section and undefined across sections', () => {
  const rows: Row[] = [
    { source: 'A1', section: 1 },
    { source: 'A2', section: 1 },
    { source: 'B1', section: 2 },
    { source: 'B2', section: 2 },
  ]
  assert.equal(previousRowSource(rows, 0), undefined)
  assert.equal(previousRowSource(rows, 1), 'A1')
  assert.equal(previousRowSource(rows, 2), undefined)
  assert.equal(previousRowSource(rows, 3), 'B1')
})

test('fatal error with 3 concurrent workers cancels group immediately and ignores downstream cancelled rejections', async () => {
  const rows: Row[] = [
    { source: 'Row 0' },
    { source: 'Row 1' },
    { source: 'Row 2' },
    { source: 'Row 3' },
  ]
  const gates = rows.map(() => createDeferred<string>())
  const started: string[] = []
  const cancelled: string[] = []
  const fatals: Array<{ error: unknown; index?: number }> = []
  const commits: BatchTranslationSnapshot[] = []
  let clock = 100

  const handle = startBatchTranslation({
    settings,
    rows,
    concurrency: 3,
    throttleMs: 130,
    createGroup: () => 'grp-fatal',
    now: () => clock,
    translate: (_s, text, group) => {
      assert.equal(group, 'grp-fatal')
      started.push(text)
      const idx = rows.findIndex((r) => r.source === text)
      return gates[idx].promise
    },
    cancel: (group) => {
      cancelled.push(group)
      // Simulate background AbortController aborting all in-flight sibling workers.
      gates[1].reject(new Error('cancelled'))
      gates[2].reject(new Error('cancelled'))
    },
    onCommit: (snap) => commits.push(snap),
    onFatal: (error, index) => fatals.push({ error, index }),
  })

  // All 3 workers should be in flight; Row 3 should not start yet.
  assert.deepEqual(started, ['Row 0', 'Row 1', 'Row 2'])

  // Worker 0 encounters a fatal auth error.
  gates[0].reject(new Error('http:401'))
  const result = await handle.promise

  assert.deepEqual(cancelled, ['grp-fatal'])
  assert.equal(started.length, 3, 'Queued Row 3 must never start after fatal error')
  assert.equal(result.halted, true)
  assert.equal(result.stopped, false)
  assert.equal((result.fatalError as Error)?.message, 'http:401')
  assert.equal(fatals.length, 1)
  assert.equal((fatals[0].error as Error).message, 'http:401')
  assert.equal(fatals[0].index, 0)
  // Only row 0 has an error; sibling cancelled rejections must not pollute errors.
  assert.deepEqual(Object.keys(result.errors), ['0'])
  assert.match(result.errors[0], /API key/i)
  assert.ok(commits.length >= 1)
  assert.deepEqual(Object.keys(commits[commits.length - 1].errors), ['0'])
})

test('non-fatal row errors (markers, length, empty) continue translating without cancelling siblings', async () => {
  const rows: Row[] = [
    { source: 'Row 0' },
    { source: 'Row 1' },
    { source: 'Row 2' },
    { source: 'Row 3' },
  ]
  const cancelled: string[] = []
  const fatals: unknown[] = []

  const handle = startBatchTranslation({
    settings,
    rows,
    concurrency: 3,
    throttleMs: 130,
    createGroup: () => 'grp-nonfatal',
    now: () => 50,
    translate: async (_s, text) => {
      if (text === 'Row 0') throw new Error('markers')
      if (text === 'Row 1') throw new Error('length')
      if (text === 'Row 2') throw new Error('empty')
      return 'OK:' + text
    },
    cancel: (group) => cancelled.push(group),
    onFatal: (err) => fatals.push(err),
  })

  const result = await handle.promise
  assert.deepEqual(cancelled, [])
  assert.deepEqual(fatals, [])
  assert.equal(result.halted, false)
  assert.equal(result.stopped, false)
  assert.deepEqual(result.values, ['', '', '', 'OK:Row 3'])
  assert.deepEqual(Object.keys(result.errors).sort(), ['0', '1', '2'])
})

test('stop({ flush: true }) synchronously commits buffered rows and row errors inside throttle window and drops late responses', async () => {
  const rows: Row[] = [{ source: 'Row 0' }, { source: 'Row 1' }, { source: 'Row 2' }]
  const gate0 = createDeferred<string>()
  const gate1 = createDeferred<string>()
  const gate2 = createDeferred<string>()
  const gates = [gate0, gate1, gate2]
  const events: string[] = []
  const commits: BatchTranslationSnapshot[] = []
  let clock = 50 // Within 130ms throttle window (50 - 0 <= 130)

  const handle = startBatchTranslation({
    settings,
    rows,
    concurrency: 1,
    throttleMs: 130,
    createGroup: () => 'grp-flush',
    now: () => clock,
    translate: (_s, text) => {
      const idx = rows.findIndex((r) => r.source === text)
      return gates[idx].promise
    },
    cancel: (group) => events.push('cancel:' + group),
    onCommit: (snap) => {
      events.push('commit')
      commits.push(snap)
    },
  })

  // Row 0 succeeds and Row 1 fails with non-fatal 'empty', both within the 130ms throttle window.
  gate0.resolve('T0')
  await Promise.resolve()
  await Promise.resolve()
  clock = 60
  gate1.reject(new Error('empty'))
  await Promise.resolve()
  await Promise.resolve()
  clock = 70

  // Neither has been committed yet because clock - lastCommit <= 130.
  assert.equal(commits.length, 0)

  // Synchronously flush and cancel before Row 2 finishes.
  handle.stop({ flush: true })
  assert.deepEqual(events, ['commit', 'cancel:grp-flush'])
  assert.equal(commits.length, 1)
  assert.deepEqual(commits[0].values, ['T0', '', ''])
  assert.deepEqual(Object.keys(commits[0].errors), ['1'])

  // Late response for Row 2 must be dropped and must not trigger another commit.
  gate2.resolve('STALE-T2')
  const result = await handle.promise
  assert.equal(result.stopped, true)
  assert.equal(commits.length, 1)
  assert.deepEqual(result.values, ['T0', '', ''])
})

test('stop({ flush: false }) cancels without committing buffered rows and drops late responses', async () => {
  const rows: Row[] = [{ source: 'Row 0' }, { source: 'Row 1' }]
  const gate0 = createDeferred<string>()
  const gate1 = createDeferred<string>()
  const gates = [gate0, gate1]
  const cancelled: string[] = []
  const commits: BatchTranslationSnapshot[] = []

  const handle = startBatchTranslation({
    settings,
    rows,
    concurrency: 1,
    throttleMs: 150,
    createGroup: () => 'grp-discard',
    now: () => 50,
    translate: (_s, text) => {
      const idx = rows.findIndex((r) => r.source === text)
      return gates[idx].promise
    },
    cancel: (group) => cancelled.push(group),
    onCommit: (snap) => commits.push(snap),
  })

  gate0.resolve('T0')
  await Promise.resolve()
  await Promise.resolve()

  assert.equal(commits.length, 0)
  handle.stop({ flush: false })

  assert.deepEqual(cancelled, ['grp-discard'])
  assert.equal(commits.length, 0, 'stop({ flush: false }) must not commit buffered rows')

  gate1.resolve('STALE-T1')
  const result = await handle.promise
  assert.equal(result.stopped, true)
  assert.equal(commits.length, 0)
})

test('stop during pending prepare prevents any worker from starting', async () => {
  const prepareGate = createDeferred<void>()
  let translateCalls = 0
  const cancelled: string[] = []

  const handle = startBatchTranslation({
    settings,
    rows: [{ source: 'Row 0' }],
    concurrency: 1,
    createGroup: () => 'grp-prep',
    prepare: () => prepareGate.promise,
    translate: async () => {
      translateCalls++
      return 'never'
    },
    cancel: (group) => cancelled.push(group),
  })

  handle.stop({ flush: false })
  prepareGate.resolve()
  const result = await handle.promise

  assert.equal(result.stopped, true)
  assert.equal(translateCalls, 0)
  assert.deepEqual(cancelled, ['grp-prep'])
})
