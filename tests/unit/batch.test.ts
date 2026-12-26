import test from 'node:test'
import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync } from 'fflate'
import {
  ThroughputTracker,
  completedChars,
  completedSegments,
  countChars,
  enqueueFiles,
  estimateTextTokens,
  estimateTokens,
  formatCost,
  formatEta,
  isHeavyExt,
  isImageExt,
  isLlmKind,
  isLlmProvider,
  isMeteredProvider,
  moveQueueItem,
  parseRateInput,
  removeQueueItem,
  summarizeQueue,
  updateQueueItem,
} from '../../src/documents/batch'
import {
  dataUrlToBytes,
  outputToBytes,
  pack,
  sanitizeZipName,
  uniqueEntryName,
} from '../../src/documents/zip'

test('enqueue, reorder, update, and remove batch queue items cleanly', () => {
  const f1 = new File(['one'], 'a.srt')
  const f2 = new File(['two'], 'b.srt')
  const f3 = new File(['three'], 'c.pdf')

  const initial = enqueueFiles([], [f1, f2])
  assert.equal(initial.length, 2)
  assert.equal(initial[0].heavy, false)
  assert.equal(initial[0].status, 'queued')

  const extended = enqueueFiles(initial, [f3])
  assert.equal(extended.length, 3)
  assert.equal(extended[2].heavy, true)
  assert.equal(extended[2].ext, 'pdf')

  const moved = moveQueueItem(extended, extended[2].id, -1)
  assert.deepEqual(
    moved.map((i) => i.name),
    ['a.srt', 'c.pdf', 'b.srt'],
  )

  const updated = updateQueueItem(moved, moved[0].id, (item) => ({
    ...item,
    status: 'done',
    translations: ['一'],
  }))
  assert.equal(updated[0].status, 'done')
  assert.equal(completedSegments(updated[0]), 1)

  const removed = removeQueueItem(updated, updated[1].id)
  assert.deepEqual(
    removed.map((i) => i.name),
    ['a.srt', 'b.srt'],
  )
})

test('exact character counts, CJK-aware token estimates, and metered cost summaries', () => {
  const rows = [
    { source: 'Hello world!' }, // 12 Latin chars -> ceil(12/4) = 3 tokens
    { source: '你好世界' }, // 4 CJK chars -> 4 tokens
  ]
  assert.equal(countChars(rows), 16)
  assert.equal(estimateTextTokens(''), 0)
  assert.equal(estimateTextTokens('Hello world!'), 3)
  assert.equal(estimateTextTokens('你好世界'), 4)
  assert.equal(estimateTokens(rows), 7)

  assert.equal(isLlmKind('chat'), true)
  assert.equal(isLlmKind('gemini'), true)
  assert.equal(isLlmKind('claude'), true)
  assert.equal(isLlmKind('qwen-mt'), true)
  assert.equal(isLlmKind('deepl'), false)
  assert.equal(isLlmProvider('openai'), true)
  assert.equal(isLlmProvider('google'), false)
  assert.equal(isMeteredProvider('google'), false)
  assert.equal(isMeteredProvider('deepl'), true)
  assert.equal(isMeteredProvider('openai'), true)

  const item = {
    ...enqueueFiles([], [new File(['x'], 'doc.txt')])[0],
    status: 'ready' as const,
    rows,
    segmentCount: rows.length,
    charCount: countChars(rows),
    tokenCount: estimateTokens(rows),
    translations: ['你好，世界！', ''],
  }
  assert.equal(completedChars(item), 12)

  // Free provider never computes a metered cost even if a rate is passed
  const freeSummary = summarizeQueue([item], 'google', 20)
  assert.equal(freeSummary.metered, false)
  assert.equal(freeSummary.estimatedCost, null)
  assert.equal(freeSummary.totalChars, 16)
  assert.equal(freeSummary.doneChars, 12)
  assert.equal(freeSummary.remainingChars, 4)

  // Metered non-LLM provider computes cost per 1M chars only when user enters a rate
  const deeplNoRate = summarizeQueue([item], 'deepl')
  assert.equal(deeplNoRate.metered, true)
  assert.equal(deeplNoRate.unit, 'chars')
  assert.equal(deeplNoRate.estimatedCost, null)

  const deeplWithRate = summarizeQueue([item], 'deepl', 25)
  assert.ok(Math.abs((deeplWithRate.estimatedCost ?? 0) - (16 / 1_000_000) * 25) < 1e-12)

  // Metered LLM provider computes cost per 1M tokens when user enters a rate
  const openaiWithRate = summarizeQueue([item], 'openai', 2.5)
  assert.equal(openaiWithRate.isLlm, true)
  assert.equal(openaiWithRate.unit, 'tokens')
  assert.ok(Math.abs((openaiWithRate.estimatedCost ?? 0) - (7 / 1_000_000) * 2.5) < 1e-12)

  assert.equal(parseRateInput(''), undefined)
  assert.equal(parseRateInput('-5'), undefined)
  assert.equal(parseRateInput('abc'), undefined)
  assert.equal(parseRateInput('1.5'), 1.5)
  assert.equal(formatCost(0.0025), '$0.0025')
  assert.equal(formatCost(1.256), '$1.26')
})

test('ThroughputTracker computes rolling character throughput and ETA formatting', () => {
  const tracker = new ThroughputTracker(10_000)
  tracker.start(1000)
  assert.equal(tracker.etaSeconds(500, 1000), null)

  tracker.record(100, 2000)
  tracker.record(200, 4000)
  // Rolling window from t=2000 to t=4000 (2s): 300 chars -> 150 chars/sec
  assert.equal(tracker.charsPerSecond(4000), 150)
  assert.equal(tracker.etaSeconds(300, 4000), 2)
  assert.equal(tracker.etaSeconds(0, 4000), 0)

  assert.equal(formatEta(null, 'en'), 'Estimating…')
  assert.equal(formatEta(null, 'zh'), '计算中…')
  assert.equal(formatEta(0.4, 'en'), '< 1s')
  assert.equal(formatEta(45, 'en'), '45s')
  assert.equal(formatEta(125, 'en'), '2m 5s')
  assert.equal(formatEta(3660, 'zh'), '1 小时 1 分')
})

test('heavy and image extension classification', () => {
  assert.equal(isHeavyExt('pdf'), true)
  assert.equal(isHeavyExt('png'), true)
  assert.equal(isHeavyExt('srt'), false)
  assert.equal(isImageExt('webp'), true)
  assert.equal(isImageExt('pdf'), false)
})

test('shared zip utility packs files, deduplicates colliding names, and decodes data URLs', async () => {
  const used = new Set<string>()
  const n1 = uniqueEntryName(used, 'dir/sub:name', 'srt')
  const n2 = uniqueEntryName(used, 'dir/sub:name', 'srt')
  assert.equal(n1, 'dir_sub_name.srt')
  assert.equal(n2, 'dir_sub_name (2).srt')
  assert.equal(sanitizeZipName('...'), 'file')

  const dataUrl = 'data:image/png;base64,' + Buffer.from([137, 80, 78, 71]).toString('base64')
  assert.deepEqual(Array.from(dataUrlToBytes(dataUrl)), [137, 80, 78, 71])

  const bytes = outputToBytes({ content: 'hello', extension: 'txt', mime: 'text/plain' })
  assert.equal(strFromU8(bytes), 'hello')

  const archive = await pack([
    { name: n1, data: strToU8('first file') },
    { name: n2, data: strToU8('second file'), store: true },
  ])
  const extracted = unzipSync(archive)
  assert.equal(strFromU8(extracted[n1]), 'first file')
  assert.equal(strFromU8(extracted[n2]), 'second file')
})
