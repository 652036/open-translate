import type { PDFPageProxy, PDFDocumentProxy } from 'pdfjs-dist'
import { compact, hasWords } from '../shared/text-utils'
import {
  asText,
  createRowLimiter,
  isRowMuted,
  type DocumentModel,
  type ExportOptions,
  type LayoutPdfOptions,
  type Row,
  type Box,
  type SearchLine,
  type Output,
  type Mode,
} from './model'
import { drawLabels, Recognizer, type OCRLanguage, type Progress } from './vision'

type Word = {
  str: string
  transform: number[]
  width: number
  height: number
  hasEOL: boolean
  dir?: string
}
type Direction = 'ltr' | 'rtl'
interface Segment {
  text: string
  left: number
  right: number
  y: number
  height: number
  dir?: string
  index: number
}
interface Line {
  text: string
  left: number
  right: number
  y: number
  height: number
  dir: Direction
}
interface MutableLine extends Line {
  segments: Segment[]
}
interface Bounds {
  left: number
  bottom: number
  right: number
  top: number
}
interface TextBlock extends Bounds {
  source: string
  fontHeight: number
  dir: Direction
  lines: Line[]
}

const rtlLetterRe = /[\p{Script=Arabic}\p{Script=Hebrew}]/gu
const ltrLetterRe = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/gu

function countMatches(text: string, re: RegExp) {
  let count = 0
  re.lastIndex = 0
  while (re.exec(text)) count++
  return count
}

function isStrictLtrSegment(seg: Segment) {
  if (seg.dir === 'rtl') return false
  const ltr = countMatches(seg.text, ltrLetterRe)
  const rtl = countMatches(seg.text, rtlLetterRe)
  return ltr > 0 && rtl === 0
}

function resolveLineDirection(segments: Segment[], height: number): Direction {
  let explicitRtl = 0
  let explicitLtr = 0
  let rtlLetters = 0
  let ltrLetters = 0
  for (const seg of segments) {
    if (seg.dir === 'rtl') explicitRtl++
    else if (seg.dir === 'ltr') explicitLtr++
    rtlLetters += countMatches(seg.text, rtlLetterRe)
    ltrLetters += countMatches(seg.text, ltrLetterRe)
  }
  if (explicitRtl > 0 && explicitRtl >= explicitLtr) return 'rtl'
  if (rtlLetters > 0 && rtlLetters >= ltrLetters) return 'rtl'
  if (explicitLtr === 0 && segments.length >= 2) {
    let decreasing = 0
    let increasing = 0
    for (let i = 1; i < segments.length; i++) {
      const prev = segments[i - 1]
      const curr = segments[i]
      if (curr.left < prev.left && curr.right <= prev.left + height * 0.5) decreasing++
      else if (curr.left > prev.left && curr.left >= prev.right - height * 0.5) increasing++
    }
    if (decreasing > increasing) return 'rtl'
  }
  return 'ltr'
}

function assembleLineText(segments: Segment[], dir: Direction, height: number): string {
  if (segments.length === 1) return segments[0].text
  const ordered =
    dir === 'rtl'
      ? [...segments].sort((a, b) => b.right - a.right || a.index - b.index)
      : [...segments].sort((a, b) => a.left - b.left || a.index - b.index)

  // Inside an RTL line, keep contiguous runs of strictly LTR-letter segments in left-to-right order.
  const ltrRun = new Uint8Array(ordered.length)
  if (dir === 'rtl') {
    let start = 0
    while (start < ordered.length) {
      if (!isStrictLtrSegment(ordered[start])) {
        start++
        continue
      }
      let end = start + 1
      while (end < ordered.length && isStrictLtrSegment(ordered[end])) end++
      if (end - start >= 2) {
        const sub = ordered.slice(start, end).reverse()
        for (let i = start; i < end; i++) {
          ordered[i] = sub[i - start]
          ltrRun[i] = 1
        }
      }
      start = end
    }
  }

  let text = ordered[0].text
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1]
    const curr = ordered[i]
    const gap =
      dir === 'rtl' && !(ltrRun[i - 1] && ltrRun[i]) ? prev.left - curr.right : curr.left - prev.right
    const needsSpace = gap > height * 0.16 && !/\s$/.test(prev.text) && !/^\s/.test(curr.text)
    text += (needsSpace ? ' ' : '') + curr.text
  }
  return text
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function dominantLineHeight(lines: Line[]): number {
  if (lines.length === 1) return lines[0].height
  const weighted = lines
    .map((l) => ({ height: l.height, weight: Math.max(1, compact(l.text).length) }))
    .sort((a, b) => a.height - b.height)
  const total = weighted.reduce((sum, item) => sum + item.weight, 0)
  let acc = 0
  for (const item of weighted) {
    acc += item.weight
    if (acc >= total / 2) return item.height
  }
  return weighted[weighted.length - 1].height
}

// A glyph-heavy page can contain tens of thousands of unrelated items.
// Bound geometric lookups and retain source order when the layout is ambiguous.
const NEARBY_LINES = 96
const MAX_COLUMNS = 8

function buildLines(items: Word[]): Line[] {
  const lines: MutableLine[] = []
  let index = 0
  for (const item of items) {
    if (!item.str.trim()) continue
    const x = item.transform[4]
    const y = item.transform[5]
    const width = Math.max(0, item.width)
    const height = Math.max(1, Math.abs(item.height))
    const right = x + width
    const seg: Segment = { text: item.str, left: x, right, y, height, dir: item.dir, index: index++ }

    let target: MutableLine | undefined
    let promoteHost = false
    const oldest = Math.max(0, lines.length - NEARBY_LINES)
    for (let i = lines.length - 1; i >= oldest; i--) {
      const candidate = lines[i]
      const refHeight = Math.max(candidate.height, height)
      if (x > candidate.right + refHeight * 1.8 || right < candidate.left - refHeight * 1.8) continue

      const sameBaseline = Math.abs(y - candidate.y) <= refHeight * 0.46
      const isInlineScript =
        height < candidate.height * 0.85 &&
        y >= candidate.y - candidate.height * 0.45 &&
        y <= candidate.y + candidate.height * 0.88
      const isHostAfterLeadingScript =
        candidate.height < height * 0.85 &&
        candidate.right - candidate.left <= height * 4 &&
        candidate.y >= y - height * 0.45 &&
        candidate.y <= y + height * 0.88

      if (sameBaseline || isInlineScript || isHostAfterLeadingScript) {
        target = candidate
        promoteHost = isHostAfterLeadingScript
        break
      }
    }

    if (!target) {
      lines.push({
        text: item.str,
        left: x,
        right,
        y,
        height,
        dir: 'ltr',
        segments: [seg],
      })
    } else {
      target.segments.push(seg)
      target.left = Math.min(target.left, x)
      target.right = Math.max(target.right, right)
      if (promoteHost) {
        target.y = y
        target.height = height
      }
    }
  }

  return lines.map((line) => {
    const dir = resolveLineDirection(line.segments, line.height)
    return {
      text: assembleLineText(line.segments, dir, line.height),
      left: line.left,
      right: line.right,
      y: line.y,
      height: line.height,
      dir,
    }
  })
}

/** Partition a page into vertical bands around full-width spanning lines and detect
 * vertical whitespace gutters via horizontal projections to support 2, 3, or asymmetric
 * columns while keeping short multi-column tables in row order. */
function columnOrder(lines: Line[]): Line[] {
  if (lines.length < 6) return lines
  const pageStart = lines.reduce((a, l) => Math.min(a, l.left), Infinity)
  const pageEnd = lines.reduce((a, l) => Math.max(a, l.right), -Infinity)
  const pageSpan = pageEnd - pageStart
  if (!Number.isFinite(pageSpan) || pageSpan <= 0) return lines

  const pageMedianHeight = median(lines.map((l) => l.height))

  function hasParallelSibling(target: Line, idx: number): boolean {
    const end = Math.min(lines.length, idx + NEARBY_LINES + 1)
    for (let i = Math.max(0, idx - NEARBY_LINES); i < end; i++) {
      if (i === idx) continue
      const other = lines[i]
      if (
        Math.abs(other.y - target.y) < Math.max(target.height, other.height) * 0.8 &&
        (other.right <= target.left || other.left >= target.right)
      )
        return true
    }
    return false
  }

  function isSpanningSeparator(row: Line, idx: number): boolean {
    if (row.right - row.left > pageSpan * 0.78) return true
    if (row.height > pageMedianHeight * 1.2 && !hasParallelSibling(row, idx)) return true
    return false
  }

  interface Entry {
    row: Line
    idx: number
  }

  interface Gutter {
    left: number
    right: number
    cut: number
  }

  function detectGutters(wordLines: Line[]): Gutter[] {
    if (wordLines.length < 6) return []
    const start = wordLines.reduce((a, l) => Math.min(a, l.left), Infinity)
    const end = wordLines.reduce((a, l) => Math.max(a, l.right), -Infinity)
    const span = end - start
    if (!Number.isFinite(span) || span <= 0) return []
    const bandHeight = median(wordLines.map((l) => l.height))
    const minGutter = Math.max(bandHeight * 0.8, span * 0.015)
    const maxCrossings = Math.max(
      1,
      Math.min(3, Math.floor(wordLines.length * 0.2)),
      Math.floor(wordLines.length * 0.08),
    )

    const events: { x: number; delta: number }[] = []
    for (const l of wordLines) {
      if (l.right <= l.left) continue
      events.push({ x: l.left, delta: 1 }, { x: l.right, delta: -1 })
    }
    events.sort((a, b) => a.x - b.x || a.delta - b.delta)

    let coverage = 0
    let seenDense = false
    let gutterStart: number | undefined
    const gutters: Gutter[] = []
    let i = 0
    while (i < events.length) {
      const x = events[i].x
      while (i < events.length && events[i].x === x) {
        coverage += events[i].delta
        i++
      }
      if (coverage > maxCrossings) {
        if (seenDense && gutterStart !== undefined && x - gutterStart >= minGutter) {
          gutters.push({ left: gutterStart, right: x, cut: (gutterStart + x) / 2 })
        }
        seenDense = true
        gutterStart = undefined
      } else if (seenDense && gutterStart === undefined) {
        gutterStart = x
      }
    }

    if (gutters.length === 0 || gutters.length + 1 > MAX_COLUMNS) return []
    return gutters
  }

  function isCenteredSeparator(
    entry: Entry,
    gutters: Gutter[],
    bandMid: number,
    bandSpan: number,
  ): boolean {
    const { row, idx } = entry
    if (!gutters.some((g) => row.left < g.right && row.right > g.left)) return false
    if (hasParallelSibling(row, idx)) return false
    const mid = (row.left + row.right) / 2
    return Math.abs(mid - bandMid) <= bandSpan * 0.1
  }

  function assignColumn(row: Line, cuts: number[], rtl: boolean): number {
    let bestCol = 0
    let bestOverlap = 0
    for (let j = 0; j <= cuts.length; j++) {
      const colLeft = j === 0 ? -Infinity : cuts[j - 1]
      const colRight = j === cuts.length ? Infinity : cuts[j]
      const overlap = Math.max(0, Math.min(row.right, colRight) - Math.max(row.left, colLeft))
      if (overlap > bestOverlap || (rtl && overlap > 0 && overlap === bestOverlap)) {
        bestOverlap = overlap
        bestCol = j
      }
    }
    if (bestOverlap > 0) return bestCol
    let colIdx = 0
    if (rtl) {
      while (colIdx < cuts.length && row.right > cuts[colIdx]) colIdx++
    } else {
      while (colIdx < cuts.length && row.left >= cuts[colIdx]) colIdx++
    }
    return colIdx
  }

  function prose(column: Line[], rtl: boolean): boolean {
    if (column.length < 3) return false
    const colStart = column.reduce((a, l) => Math.min(a, l.left), Infinity)
    const colEnd = column.reduce((a, l) => Math.max(a, l.right), -Infinity)
    const colSpan = colEnd - colStart
    let pairs = 0
    for (let i = 1; i < column.length; i++) {
      const prev = column[i - 1]
      const row = column[i]
      const distance = (prev.y - row.y) / row.height
      const marginDelta = rtl ? Math.abs(prev.right - row.right) : Math.abs(prev.left - row.left)
      const prevWidth = prev.right - prev.left
      if (
        distance > 0.75 &&
        distance <= 1.75 &&
        marginDelta < row.height * 2.4 &&
        prevWidth >= colSpan * 0.55 &&
        prevWidth > row.height * 6 &&
        prev.text.trim().length >= 12 &&
        hasWords(prev.text)
      )
        pairs++
    }
    return pairs >= 2
  }

  const result: Line[] = []
  let pending: Entry[] = []

  function orderBand(group: Entry[], allowCenteredSplit: boolean) {
    if (group.length < 6) {
      for (const entry of group) result.push(entry.row)
      return
    }
    const wordLines = group.filter((e) => hasWords(e.row.text)).map((e) => e.row)
    const gutters = detectGutters(wordLines)
    if (!gutters.length) {
      for (const entry of group) result.push(entry.row)
      return
    }

    if (allowCenteredSplit) {
      const bandStart = wordLines.reduce((a, l) => Math.min(a, l.left), Infinity)
      const bandEnd = wordLines.reduce((a, l) => Math.max(a, l.right), -Infinity)
      const bandSpan = bandEnd - bandStart
      const bandMid = (bandStart + bandEnd) / 2
      const separators: Entry[] = []
      const remaining: Entry[] = []
      for (const entry of group) {
        if (isCenteredSeparator(entry, gutters, bandMid, bandSpan)) separators.push(entry)
        else remaining.push(entry)
      }
      if (separators.length > 0) {
        separators.sort((a, b) => b.row.y - a.row.y || a.idx - b.idx)
        const buckets: Entry[][] = Array.from({ length: separators.length + 1 }, () => [])
        for (const entry of remaining) {
          let bucket = 0
          while (bucket < separators.length && entry.row.y <= separators[bucket].row.y) bucket++
          buckets[bucket].push(entry)
        }
        for (let b = 0; b < separators.length; b++) {
          orderBand(buckets[b], false)
          result.push(separators[b].row)
        }
        orderBand(buckets[separators.length], false)
        return
      }
    }

    const cuts = gutters.map((g) => g.cut)
    const rtlCount = wordLines.filter((l) => l.dir === 'rtl').length
    const rtl = rtlCount > wordLines.length / 2

    const columns: Line[][] = Array.from({ length: cuts.length + 1 }, () => [])
    for (const entry of group) {
      columns[assignColumn(entry.row, cuts, rtl)].push(entry.row)
    }

    if (columns.some((col) => col.length === 0)) {
      for (const entry of group) result.push(entry.row)
      return
    }

    const minTop = Math.min(...columns.map((c) => c[0].y))
    const maxBottom = Math.max(...columns.map((c) => c.at(-1)!.y))

    if (!(minTop > maxBottom) || !columns.every((col) => prose(col, rtl))) {
      for (const entry of group) result.push(entry.row)
      return
    }

    const orderedColumns = rtl ? [...columns].reverse() : columns
    for (const column of orderedColumns) for (const row of column) result.push(row)
  }

  function flush() {
    const group = pending
    pending = []
    orderBand(group, true)
  }

  for (let i = 0; i < lines.length; i++) {
    const row = lines[i]
    if (isSpanningSeparator(row, i)) {
      flush()
      result.push(row)
    } else {
      pending.push({ row, idx: i })
    }
  }
  flush()
  return result
}
const hyphenatedEnd = /\p{L}\p{M}*[-\u00ad\u2010\u2011]$/u
const softHyphenEnd = /\p{L}\p{M}*\u00ad$/u
const hardHyphenEnd = /\p{L}\p{M}*[-\u2010\u2011]$/u
const cjkNoSpaceAfter =
  /[\p{Script=Han}\u3040-\u30ff\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]$/u
const cjkNoSpaceBefore =
  /^[\p{Script=Han}\u3040-\u30ff\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/u

function pdfBlocks(items: Word[]) {
  const lines = buildLines(items)
  const paragraphs: TextBlock[] = []
  let last: Line | undefined
  let bodyMargin: number | undefined
  for (const row of columnOrder(lines)) {
    const text = compact(row.text)
    if (!text) continue
    const prior = paragraphs.at(-1)
    const rtl = (prior?.dir ?? row.dir) === 'rtl'
    const rowMargin = rtl ? row.right : row.left
    const shift = bodyMargin !== undefined ? (rtl ? bodyMargin - rowMargin : rowMargin - bodyMargin) : 0
    const indentedStart = shift >= row.height * 0.5 && shift <= row.height * 3.5
    const returnedToBody = !!prior && prior.lines.length === 1 && shift < 0 && -shift <= row.height * 3.5
    const abruptShift = !returnedToBody && Math.abs(shift) > row.height * 2.4
    const newParagraph =
      !last ||
      !prior ||
      last.y <= row.y ||
      last.y - row.y > Math.max(row.height, last.height) * 1.68 ||
      Math.abs(row.height - last.height) > last.height * 0.17 ||
      indentedStart ||
      abruptShift ||
      /^\s*(?:[•●◉▪]|\d+\. )/.test(text) ||
      prior.source.length > 1700
    // PDF text positions are baselines. Include approximate ascent and descent.
    const top = row.y + row.height * 0.88
    const bottom = row.y - row.height * 0.24
    if (newParagraph) {
      paragraphs.push({
        source: text,
        left: row.left,
        right: row.right,
        top,
        bottom,
        fontHeight: row.height,
        dir: row.dir,
        lines: [row],
      })
      bodyMargin = row.dir === 'rtl' ? row.right : row.left
    } else {
      prior.lines.push(row)
      if (returnedToBody) bodyMargin = rowMargin
      if (
        (hyphenatedEnd.test(prior.source) && /^\p{Ll}/u.test(text)) ||
        (softHyphenEnd.test(prior.source) && /^\p{L}/u.test(text))
      )
        prior.source = prior.source.slice(0, -1) + text
      else if (hardHyphenEnd.test(prior.source) && /^[\p{Lu}\p{Nd}]/u.test(text)) prior.source += text
      else
        prior.source +=
          (cjkNoSpaceAfter.test(prior.source) || cjkNoSpaceBefore.test(text) ? '' : ' ') + text
      prior.left = Math.min(prior.left, row.left)
      prior.right = Math.max(prior.right, row.right)
      prior.bottom = Math.min(prior.bottom, bottom)
      prior.top = Math.max(prior.top, top)
    }
    last = row
  }
  for (const paragraph of paragraphs) {
    paragraph.fontHeight = dominantLineHeight(paragraph.lines)
  }
  return paragraphs.filter((r) => hasWords(r.source))
}
export function pdfParagraphs(items: Word[]) {
  return pdfBlocks(items).map((p) => p.source)
}
type Viewport = ReturnType<PDFPageProxy['getViewport']>
export function pdfRows(
  items: Word[],
  viewport: Pick<Viewport, 'width' | 'height' | 'convertToViewportPoint'>,
  section: number,
): Row[] {
  const clamp = (v: number) => Math.max(0, Math.min(1, v))
  function bounds({ left, bottom, right, top }: Bounds, fontHeight: number): Box | undefined {
    const [x0, y0] = viewport.convertToViewportPoint(left, bottom)
    const [x1, y1] = viewport.convertToViewportPoint(right, top)
    const x = clamp(Math.min(x0, x1) / viewport.width)
    const y = clamp(Math.min(y0, y1) / viewport.height)
    const width = clamp(Math.max(x0, x1) / viewport.width) - x
    const height = clamp(Math.max(y0, y1) / viewport.height) - y
    const box: Box | undefined =
      width > 0 && height > 0
        ? {
            x,
            y,
            width,
            height,
            // Keep paragraph text close to its source font size across resolutions.
            lineHeight: height * Math.min(1, fontHeight / (top - bottom)),
          }
        : undefined
    return box
  }
  return pdfBlocks(items).map((block) => {
    const box = bounds(block, block.fontHeight)
    const lines = block.lines.flatMap((line) => {
      const lineBox = bounds(
        {
          ...line,
          top: line.y + line.height * 0.8,
          bottom: line.y - line.height * 0.2,
        },
        line.height,
      )
      return lineBox ? [{ text: compact(line.text), box: lineBox }] : []
    })
    return { source: block.source, section, box, lines }
  })
}
export async function renderPage(page: PDFPageProxy, desiredWidth: number, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
  } catch {
    throw new Error('cancelled')
  }
  const size = page.getViewport({ scale: 1 })
  const scale = Math.min(4, desiredWidth / size.width, 3000 / size.height)
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('invalid')
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  let renderTask: ReturnType<PDFPageProxy['render']> | undefined
  let rejectAbort: ((reason?: unknown) => void) | undefined
  const aborted = signal
    ? new Promise<never>((_, reject) => {
        rejectAbort = reject
      })
    : undefined
  aborted?.catch(() => {})
  const onAbort = () => {
    try {
      renderTask?.cancel()
    } catch {
      // Ignore cancellation errors if the render task already settled.
    }
    rejectAbort?.(new Error('cancelled'))
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    signal?.throwIfAborted()
    renderTask = page.render({ canvas, viewport, annotationMode: 0 })
    const rendering = renderTask.promise
    rendering.catch(() => {})
    await (aborted ? Promise.race([rendering, aborted]) : rendering)
    signal?.throwIfAborted()
    return canvas
  } catch (e) {
    canvas.width = 0
    if (signal?.aborted) throw new Error('cancelled')
    throw e
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

export function createPdfLifecycle(destroy: () => Promise<unknown>) {
  let active = 0
  let disposed = false
  let destroyed = false
  const controller = new AbortController()
  const finish = () => {
    if (disposed && active === 0 && !destroyed) {
      destroyed = true
      void destroy().catch(() => {})
    }
  }
  return {
    run<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (disposed || signal?.aborted) return Promise.reject(new Error('cancelled'))
      const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
      active++
      let task: Promise<T>
      try {
        task = fn(combined)
      } catch (e) {
        active--
        finish()
        return Promise.reject(e)
      }
      return task.finally(() => {
        active--
        finish()
      })
    },
    dispose() {
      disposed = true
      if (!controller.signal.aborted) controller.abort()
      finish()
    },
  }
}

export async function pdfDocument(
  bytes: Uint8Array,
  lang: OCRLanguage,
  progress: Progress,
  signal: AbortSignal,
  forceOCR = false,
  {
    loadPdf = () => import('./pdf/pdf.min.mjs'),
    makeRecognizer = (language) => new Recognizer(language),
  }: {
    loadPdf?: () => Promise<typeof import('pdfjs-dist')>
    makeRecognizer?: (language: OCRLanguage) => Recognizer
  } = {},
): Promise<DocumentModel> {
  if (signal.aborted) throw new Error('cancelled')
  const pdf = await loadPdf()
  if (signal.aborted) throw new Error('cancelled')
  pdf.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdf/pdf.worker.min.mjs')
  const task = pdf.getDocument({
    data: Uint8Array.from(bytes),
    cMapUrl: chrome.runtime.getURL('pdf/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: chrome.runtime.getURL('pdf/standard_fonts/'),
    wasmUrl: chrome.runtime.getURL('pdf/wasm/'),
    disableWorkerRendering: true,
    enableXfa: false,
    stopAtErrors: false,
    maxImageSize: 32000000,
  })
  let destroyPromise: Promise<void> | undefined
  const destroyTask = () => {
    if (!destroyPromise) {
      destroyPromise = Promise.resolve()
        .then(() => task.destroy())
        .then(
          () => {},
          () => {},
        )
    }
    return destroyPromise
  }
  const reader = makeRecognizer(lang)
  try {
    let doc: PDFDocumentProxy
    let rejectAbort: ((reason?: unknown) => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = reject
    })
    aborted.catch(() => {})
    const onAbort = () => {
      void destroyTask()
      rejectAbort?.(new Error('cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      signal.throwIfAborted()
      const docPromise = task.promise
      docPromise.catch(() => {})
      doc = await Promise.race([docPromise, aborted])
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    if (doc.numPages > 500) throw new Error('large')
    const rows: Row[] = []
    const limit = createRowLimiter()
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted()
      const page = await doc.getPage(n)
      try {
        signal.throwIfAborted()
        const text = forceOCR
          ? []
          : ((await page.getTextContent()).items.filter((item) => 'str' in item) as Word[])
        signal.throwIfAborted()
        const paragraphs = pdfRows(text, page.getViewport({ scale: 1 }), n)
        const append = (row: Row) => {
          limit.add(row.source)
          rows.push(row)
        }
        if (paragraphs.length) paragraphs.forEach(append)
        else {
          const image = await renderPage(page, 1750, signal)
          try {
            const recognized = await reader.read(
              image,
              (p) => progress((n - 1 + p) / doc.numPages),
              signal,
            )
            for (const row of recognized) append({ ...row, section: n })
          } finally {
            image.width = 0
          }
        }
      } finally {
        page.cleanup()
      }
      progress(n / doc.numPages)
    }
    limit.finish()
    const lifecycle = createPdfLifecycle(() => destroyTask())
    return {
      rows,
      pages: doc.numPages,
      dispose: () => lifecycle.dispose(),
      image: (n, abort) =>
        lifecycle.run(async (runSignal) => {
          if (runSignal.aborted) throw new Error('cancelled')
          const page = await doc.getPage(n)
          let canvas: HTMLCanvasElement | undefined
          try {
            if (runSignal.aborted) throw new Error('cancelled')
            canvas = await renderPage(page, 1300, runSignal)
            if (runSignal.aborted) throw new Error('cancelled')
            return canvas.toDataURL('image/jpeg', 0.92)
          } finally {
            if (canvas) canvas.width = 0
            page.cleanup()
          }
        }, abort),
      layoutPdf: (values, mode, onProgress, abort, searchable, options?: LayoutPdfOptions) =>
        lifecycle.run(
          (runSignal) =>
            layoutPdf(
              doc,
              options?.rows ?? rows,
              values,
              mode,
              onProgress,
              runSignal,
              searchable,
              options,
            ),
          abort,
        ),
      serialize: (values, mode, _lang, _signal, options?: ExportOptions) =>
        asText(options?.rows ?? rows, values, mode, options?.muted),
    }
  } catch (e) {
    await destroyTask()
    if (signal.aborted) throw new Error('cancelled')
    if (e instanceof Error && e.name === 'PasswordException') throw new Error('encrypted')
    throw e
  } finally {
    await reader.close()
  }
}
/** Rebuild locally without inheriting links, scripts, fonts or attachments from the source. */
export async function layoutPdf(
  doc: PDFDocumentProxy,
  rows: Row[],
  values: string[],
  mode: Mode,
  progress: Progress,
  signal: AbortSignal,
  searchable: boolean,
  options?: LayoutPdfOptions,
): Promise<Output> {
  if (signal.aborted) throw new Error('cancelled')
  const { PDFDocument } = await import('pdf-lib')
  if (signal.aborted) throw new Error('cancelled')
  const search = searchable ? await import('./pdf-layer') : undefined
  if (signal.aborted) throw new Error('cancelled')
  const output = await PDFDocument.create()
  output.setCreator('Open Translate')
  const dual = mode === 'dual'
  let remaining = 120 * 1024 * 1024
  async function embed(canvas: HTMLCanvasElement) {
    if (signal.aborted) throw new Error('cancelled')
    const jpeg = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('large'))), 'image/jpeg', 0.94),
    )
    remaining -= jpeg.size
    if (remaining < 0) throw new Error('large')
    if (signal.aborted) throw new Error('cancelled')
    return output.embedJpg(await jpeg.arrayBuffer())
  }
  const activeRows = options?.rows ?? rows
  const muted = options?.muted
  const byPage = new Map<number, number[]>()
  for (const [i, row] of activeRows.entries()) {
    if (isRowMuted(muted, i)) continue
    const number = row.section ?? 1
    if (!byPage.has(number)) byPage.set(number, [])
    byPage.get(number)!.push(i)
  }
  for (let n = 1; n <= doc.numPages; n++) {
    if (signal.aborted) throw new Error('cancelled')
    const page = await doc.getPage(n)
    let canvas: HTMLCanvasElement | undefined
    try {
      if (signal.aborted) throw new Error('cancelled')
      const { width, height } = page.getViewport({ scale: 1 })
      const factor = Math.min(1, 14000 / Math.max(width * (dual ? 2 : 1), height))
      const w = width * factor,
        h = height * factor
      canvas = await renderPage(page, 1800, signal)
      if (signal.aborted) throw new Error('cancelled')
      const dest = output.addPage([dual ? w * 2 : w, h])
      if (dual) dest.drawImage(await embed(canvas), { x: 0, y: 0, width: w, height: h })
      const indices = byPage.get(n) ?? []
      const pageRows = indices.map((i) => activeRows[i])
      const translatedLines: SearchLine[] | undefined = search ? [] : undefined
      drawLabels(
        canvas,
        pageRows,
        indices.map((i) => values[i]),
        true,
        translatedLines,
        options?.style ? { style: options.style } : undefined,
      )
      dest.drawImage(await embed(canvas), { x: dual ? w : 0, y: 0, width: w, height: h })
      if (search && translatedLines) {
        if (dual) {
          const originals = pageRows.flatMap((row) =>
            row.lines?.length ? row.lines : row.box ? [{ text: row.source, box: row.box }] : [],
          )
          search.addTextLayer(dest, originals, w)
        }
        search.addTextLayer(dest, translatedLines, w, dual ? w : 0)
      }
      progress(n / doc.numPages)
    } finally {
      if (canvas) canvas.width = 0
      page.cleanup()
    }
  }
  if (signal.aborted) throw new Error('cancelled')
  return {
    content: await output.save({ objectsPerTick: 30 }),
    extension: 'pdf',
    mime: 'application/pdf',
  }
}
