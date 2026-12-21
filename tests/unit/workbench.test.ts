import test from 'node:test'
import assert from 'node:assert/strict'
import {
  hasInvalidMarkers,
  pageForSegment,
  runTranslationQueue,
  validateMarkers,
} from '../../src/documents/workbench'

test('validateMarkers detects valid, missing, extra, and out-of-order markers', () => {
  assert.deepEqual(validateMarkers('⟦0⟧Hello⟦1⟧ world', '⟦0⟧你好⟦1⟧ 世界'), {
    expected: ['0', '1'],
    found: ['0', '1'],
    valid: true,
    missing: [],
    extra: [],
    outOfOrder: false,
  })
  assert.deepEqual(validateMarkers('⟦0⟧Hello⟦1⟧ world', '你好世界'), {
    expected: ['0', '1'],
    found: [],
    valid: false,
    missing: ['0', '1'],
    extra: [],
    outOfOrder: false,
  })
  assert.deepEqual(validateMarkers('⟦0⟧Hello⟦1⟧ world', '⟦0⟧你好⟦1⟧⟦2⟧'), {
    expected: ['0', '1'],
    found: ['0', '1', '2'],
    valid: false,
    missing: [],
    extra: ['2'],
    outOfOrder: false,
  })
  assert.deepEqual(validateMarkers('⟦0⟧Hello⟦1⟧ world', '⟦1⟧你好⟦0⟧'), {
    expected: ['0', '1'],
    found: ['1', '0'],
    valid: false,
    missing: [],
    extra: [],
    outOfOrder: true,
  })
  assert.equal(
    hasInvalidMarkers([{ source: '⟦0⟧A⟦1⟧' }, { source: 'Plain' }], ['⟦0⟧甲⟦1⟧', '普通']),
    false,
  )
  assert.equal(hasInvalidMarkers([{ source: '⟦0⟧A⟦1⟧' }, { source: 'Plain' }], ['甲', '普通']), true)
  assert.equal(hasInvalidMarkers([{ source: '⟦0⟧A⟦1⟧' }], ['']), false)
})

test('pageForSegment maps fixed page sizes and section-based pages with clamping', () => {
  const plainRows = Array.from({ length: 20 }, (_, i) => ({ source: 'Row ' + i }))
  assert.equal(pageForSegment(plainRows, 0, 8, false), 1)
  assert.equal(pageForSegment(plainRows, 7, 8, false), 1)
  assert.equal(pageForSegment(plainRows, 8, 8, false), 2)
  assert.equal(pageForSegment(plainRows, 99, 8, false), 3)
  assert.equal(pageForSegment(plainRows, -5, 8, false), 1)

  const pagedRows = [
    { source: 'P1', section: 1 },
    { source: 'P3', section: 3 },
  ]
  assert.equal(pageForSegment(pagedRows, 1, 24, true), 3)
})

test('runTranslationQueue runs 3 workers concurrently, isolates recoverable row errors, and supports single-row re-translation', async () => {
  const rows = [
    { source: 'First', section: 1 },
    { source: 'Second', section: 1 },
    { source: 'Third', section: 1 },
    { source: 'Fourth', section: 2 },
    { source: 'Fifth', section: 2 },
  ]
  let active = 0
  let maxActive = 0
  const contexts: Record<string, string | undefined> = {}

  const firstRun = await runTranslationQueue({
    rows,
    indices: [0, 1, 2, 3, 4],
    values: Array(5).fill(''),
    errors: {},
    concurrency: 3,
    locale: 'en',
    isCancelled: () => false,
    translateRow: async (source, previous) => {
      active++
      maxActive = Math.max(maxActive, active)
      contexts[source] = previous
      await new Promise((resolve) => setTimeout(resolve, 15))
      active--
      if (source === 'Second') throw new Error('markers')
      if (source === 'Fourth') throw new Error('empty')
      return 'TR:' + source
    },
  })

  assert.equal(maxActive, 3)
  assert.equal(firstRun.halted, false)
  assert.deepEqual(firstRun.values, ['TR:First', '', 'TR:Third', '', 'TR:Fifth'])
  assert.ok(firstRun.errors[1])
  assert.ok(firstRun.errors[3])
  assert.equal(firstRun.errors[0], undefined)
  assert.equal(contexts.First, undefined)
  assert.equal(contexts.Second, 'First')
  assert.equal(contexts.Fourth, undefined)
  assert.equal(contexts.Fifth, 'Fourth')

  // Re-translate a single completed row without touching other rows.
  const retranslated = await runTranslationQueue({
    rows,
    indices: [0],
    values: firstRun.values,
    errors: firstRun.errors,
    concurrency: 3,
    locale: 'en',
    isCancelled: () => false,
    translateRow: async (source) => 'NEW:' + source,
  })
  assert.deepEqual(retranslated.values, ['NEW:First', '', 'TR:Third', '', 'TR:Fifth'])
  assert.ok(retranslated.errors[1])
  assert.ok(retranslated.errors[3])
})

test('runTranslationQueue halts on fatal errors and respects 1-worker concurrency and cancellation', async () => {
  const rows = [{ source: 'A' }, { source: 'B' }, { source: 'C' }]
  let active = 0
  let maxActive = 0
  let fatalMessage = ''

  const fatal = await runTranslationQueue({
    rows,
    indices: [0, 1, 2],
    values: ['', '', ''],
    errors: {},
    concurrency: 1,
    locale: 'en',
    isCancelled: () => false,
    onFatal: (msg) => {
      fatalMessage = msg
    },
    translateRow: async (source) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active--
      if (source === 'B') throw new Error('http:401')
      return 'TR:' + source
    },
  })

  assert.equal(maxActive, 1)
  assert.equal(fatal.halted, true)
  assert.match(fatalMessage, /API key/)
  assert.deepEqual(fatal.values, ['TR:A', '', ''])

  let cancelled = false
  const aborted = await runTranslationQueue({
    rows,
    indices: [0, 1, 2],
    values: ['', '', ''],
    errors: {},
    concurrency: 1,
    locale: 'en',
    isCancelled: () => cancelled,
    translateRow: async (source) => {
      if (source === 'A') cancelled = true
      return 'TR:' + source
    },
  })
  assert.deepEqual(aborted.values, ['TR:A', '', ''])
})
