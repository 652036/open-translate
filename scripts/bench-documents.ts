import assert from 'node:assert/strict'
import { plainDocument } from '../src/documents/plain'
import { markdownDocument, protectMarkdown } from '../src/documents/markdown'

// Opt-in absolute wall-clock, CPU, and heap benchmark for document parsers.
// Run outside instrumented coverage runs via `npm run bench:documents`.

function cpuMs() {
  const { user, system } = process.threadCpuUsage?.() ?? process.cpuUsage()
  return (user + system) / 1000
}

function measureWallAndHeap(label: string, maxMs: number, maxHeapMb: number, fn: () => void) {
  const startHeap = process.memoryUsage().heapUsed
  const started = performance.now()
  fn()
  const elapsedMs = performance.now() - started
  const heapDeltaMb = (process.memoryUsage().heapUsed - startHeap) / (1024 * 1024)
  console.log(`${label}: ${elapsedMs.toFixed(1)}ms wall, ${heapDeltaMb.toFixed(1)}MB heap delta`)
  assert.ok(elapsedMs < maxMs, `${label}: expected < ${maxMs}ms, took ${elapsedMs.toFixed(1)}ms`)
  assert.ok(
    heapDeltaMb < maxHeapMb,
    `${label}: expected < ${maxHeapMb}MB heap delta, grew by ${heapDeltaMb.toFixed(1)}MB`,
  )
}

function measureCpu(label: string, maxCpuMs: number, fn: () => void) {
  const start = cpuMs()
  fn()
  const elapsedMs = cpuMs() - start
  console.log(`${label}: ${elapsedMs.toFixed(2)}ms CPU`)
  assert.ok(
    elapsedMs < maxCpuMs,
    `${label}: expected < ${maxCpuMs}ms CPU, took ${elapsedMs.toFixed(2)}ms`,
  )
}

// 1. 500k-line early rejection (txt & md)
const hugeTxtLines = 'Hello world from a very large document line.\n'.repeat(500_000)
measureWallAndHeap('plainDocument 500k-line txt rejection', 1000, 100, () => {
  assert.throws(() => plainDocument(hugeTxtLines, 'txt'), /large/)
})

const hugeMdLines = 'Hello world from a very large Markdown document line.\n'.repeat(500_000)
measureWallAndHeap('markdownDocument 500k-line md rejection', 1000, 100, () => {
  assert.throws(() => markdownDocument(hugeMdLines, 'md'), /large/)
})

// 2. 1M-line non-translatable floods
const fencedMd = 'Intro paragraph\n```\n' + 'x\n'.repeat(1_000_000) + '```\nOutro paragraph\n'
measureWallAndHeap('plainDocument 1M-line fenced md flood', 2000, 40, () => {
  const doc = plainDocument(fencedMd, 'md')
  assert.equal(doc.rows.length, 2)
})

const blankTxt = '  First line\n' + '\n'.repeat(1_000_000) + '  Last line\n'
measureWallAndHeap('plainDocument 1M-line blank txt flood', 2000, 40, () => {
  const doc = plainDocument(blankTxt, 'txt')
  assert.equal(doc.rows.length, 2)
})

// 3. 200k-cue SRT/VTT streaming rejection
const cues = Array.from(
  { length: 200_000 },
  (_, i) => `${i + 1}\n00:00:01,000 --> 00:00:02,000\nHello world\n\n`,
).join('')
for (const [ext, input] of [
  ['srt', cues],
  ['vtt', 'WEBVTT\n\n' + cues.replaceAll(',', '.')],
] as const) {
  measureWallAndHeap(`plainDocument 200k-cue ${ext} rejection`, 1000, 60, () => {
    assert.throws(() => plainDocument(input, ext), /large/)
  })
}

// 4. Linear Markdown inline & table scans
const unclosedLinks = '](a'.repeat(9666)
measureCpu('protectMarkdown unclosed ]( scan', 20, () => {
  assert.equal(protectMarkdown(unclosedLinks).source, unclosedLinks)
})

const trailingClosed = '](a'.repeat(5000) + ')'
measureCpu('protectMarkdown trailing-closed ]( scan', 20, () => {
  assert.equal(protectMarkdown(trailingClosed).source, '](a'.repeat(4999) + '⟦0⟧')
})

const unclosedTitles = '](a ('.repeat(4000) + ')'
measureCpu('protectMarkdown unclosed title scan', 20, () => {
  assert.equal(protectMarkdown(unclosedTitles).source, unclosedTitles)
})

const parts: string[] = []
let totalLen = 0
for (let n = 1; totalLen + n + 2 <= 28919; n++) {
  const chunk = '`'.repeat(n) + ' a'
  parts.push(chunk)
  totalLen += chunk.length
}
const distinctTicks = parts.join('')
measureCpu('protectMarkdown distinct backtick scan', 10, () => {
  assert.equal(protectMarkdown(distinctTicks).source, distinctTicks)
})

const tableMd = `| Col A | Col B |\n| --- | --- |\n| Hello | ${distinctTicks} |\n`
measureCpu('markdownDocument table distinct backtick scan', 10, () => {
  const doc = markdownDocument(tableMd, 'md')
  assert.equal(doc.rows.length, 4)
})

// 5. Oversized single-line and blank-line-free early rejections
const hugeTxt = Buffer.from('Hello world '.repeat(1_661_000)).toString('utf8')
measureCpu('plainDocument 19 MiB single-line txt rejection', 50, () => {
  assert.throws(() => plainDocument(hugeTxt, 'txt'), /large/)
})

const srtLine = 'Hello world from a very long subtitle line.\n'
const hugeSrt = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n' + srtLine.repeat(480_000)).toString(
  'utf8',
)
measureCpu('plainDocument 20 MiB blank-line-free srt rejection', 50, () => {
  assert.throws(() => plainDocument(hugeSrt, 'srt'), /large/)
})

const hugeVtt = Buffer.from(
  'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n' + srtLine.repeat(480_000),
).toString('utf8')
measureCpu('plainDocument 20 MiB blank-line-free vtt rejection', 50, () => {
  assert.throws(() => plainDocument(hugeVtt, 'vtt'), /large/)
})

const hugeAss = '[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,' + 'a'.repeat(1_000_000)
measureCpu('plainDocument 1M-char ass rejection', 50, () => {
  assert.throws(() => plainDocument(hugeAss, 'ass'), /large/)
})

const hugeLrc = '[00:01.00]' + 'a'.repeat(1_000_000)
measureCpu('plainDocument 1M-char lrc rejection', 50, () => {
  assert.throws(() => plainDocument(hugeLrc, 'lrc'), /large/)
})

console.log('All document parser benchmarks passed.')
