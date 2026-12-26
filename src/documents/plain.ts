import { eachLine } from './lines'
import { markdownDocument, markdownDocumentAsync } from './markdown'
import type { Lang } from '../shared/languages'
import { compact, hasWords, marker, stripMarkers } from '../shared/text'
import {
  type DocumentModel,
  type Mode,
  type Output,
  type Row,
  MAX_ROW_CHARS,
  createRowLimiter,
  outputRow,
} from './model'

// Reject grossly oversized raw rows/cues before regex masking or string joins,
// while still allowing borderline lines that shrink below MAX_ROW_CHARS after
// trimming, compacting, or placeholder masking.
const MAX_RAW_ROW_CHARS = MAX_ROW_CHARS * 4
const YIELD_LINES = 4096
const YIELD_CHARS = 256 * 1024
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function isHorizontalBlank(text: string, start: number, end: number) {
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i)
    if (code !== 32 && code !== 9) return false
  }
  return true
}

function isWhitespaceCode(code: number): boolean {
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13)
  if (code < 160) return false
  return (
    code === 160 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  )
}

function trimmedBounds(text: string, from = 0): [number, number] {
  let start = from
  let end = text.length
  while (start < end && isWhitespaceCode(text.charCodeAt(start))) start++
  while (end > start && isWhitespaceCode(text.charCodeAt(end - 1))) end--
  return [start, end]
}

function findAssDialoguePrefixEnd(line: string): number {
  if (line.length < 10) return -1
  const first = line.charCodeAt(0)
  if (first !== 68 && first !== 100) return -1
  if (line.slice(0, 9).toLowerCase() !== 'dialogue:') return -1
  let pos = 9
  for (let i = 0; i < 9; i++) {
    const comma = line.indexOf(',', pos)
    if (comma < 0) return -1
    pos = comma + 1
  }
  return pos
}

const cueTimestamp = /^((?:\d+:)?\d\d:\d\d[.,]\d{1,3})\s+-->\s+((?:\d+:)?\d\d:\d\d[.,]\d{1,3}\S*)/
const vttIgnoredBlock = /^(?:NOTE|STYLE|REGION)(?:\s|$)/
const lrcTimestampPrefix = /^(?:\[\d+:\d+(?:[.:]\d+)?\])+/

type SpanKind = 'text' | 'subtitle' | 'ass' | 'lrc'

type Span = {
  start: number
  end: number
  row: number
  prefix: string
  sep: string
  kind: SpanKind
}

export function decode(bytes: Uint8Array) {
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}
function protect(line: string) {
  // Most lines have no inline syntax. Skip the scanner and reuse the same restore function.
  if (!/[⟦`<{\]]/u.test(line)) return { source: line, restore: stripMarkers }
  const literals: string[] = []
  const source = line.replace(
    /⟦\d+⟧|`[^`]*`|!\[[^\]]*\]\([^)]*\)|\]\([^)]*\)|<[^>]+>|\{\\[^}]*\}/g,
    (value) => `⟦${literals.push(value) - 1}⟧`,
  )
  return {
    source,
    restore: (result: string) => result.replace(marker, (_, id) => literals[Number(id)] ?? ''),
  }
}
const mime: Record<string, string> = {
  srt: 'application/x-subrip',
  vtt: 'text/vtt',
  ass: 'text/x-ssa',
}

type PlainDocumentModel = Omit<DocumentModel, 'serialize'> & {
  serialize: (values: string[], mode: Mode, lang: Lang) => Output
}

function* plainDocumentSteps(
  text: string,
  extension: string,
): Generator<void, PlainDocumentModel, void> {
  let hasCrlf = false
  const rows: Row[] = []
  const spans: Span[] = []
  const limit = createRowLimiter()
  function segment(
    start: number,
    end: number,
    body: string,
    prefix = '',
    sep = '',
    kind: SpanKind = 'text',
    label?: string,
  ) {
    if (body.length > MAX_RAW_ROW_CHARS) throw new Error('large')
    const masked = protect(body)
    if (!hasWords(masked.source)) return
    limit.add(masked.source)
    const row = rows.length
    rows.push({ source: masked.source, display: masked.restore, label })
    spans.push({ start, end, row, prefix, sep, kind })
  }
  let sinceYieldLines = 0
  let sinceYieldChars = 0
  if (extension === 'srt' || extension === 'vtt') {
    let inBlock = false
    let skipBlock = false
    let timestampFound = false
    let label = ''
    let spokenStart = -1
    let spokenEnd = -1
    let spokenChars = 0
    const spoken: string[] = []
    const flushBlock = () => {
      if (inBlock && !skipBlock && timestampFound && spokenStart >= 0) {
        const joined = spoken.length === 1 ? spoken[0] : spoken.join(' ')
        segment(spokenStart, spokenEnd, compact(joined), '', '', 'subtitle', label)
      }
      inBlock = false
      skipBlock = false
      timestampFound = false
      label = ''
      spokenStart = -1
      spokenEnd = -1
      spokenChars = 0
      spoken.length = 0
    }
    for (const { text: line, start, end, eol } of eachLine(text)) {
      if (eol === '\r\n') hasCrlf = true
      sinceYieldLines++
      sinceYieldChars += end - start + 1
      if (sinceYieldLines >= YIELD_LINES || sinceYieldChars >= YIELD_CHARS) {
        sinceYieldLines = 0
        sinceYieldChars = 0
        yield
      }
      if (isHorizontalBlank(text, start, end)) {
        if (inBlock) flushBlock()
        continue
      }
      if (!inBlock) {
        inBlock = true
        const first = line.charCodeAt(0)
        if ((first === 78 || first === 83 || first === 82) && vttIgnoredBlock.test(line)) {
          skipBlock = true
          continue
        }
      } else if (skipBlock) {
        continue
      }
      if (!timestampFound) {
        if (line.length <= MAX_ROW_CHARS && line.includes('-->')) {
          const match = cueTimestamp.exec(line.trim())
          if (match) {
            timestampFound = true
            label = match[1] + ' → ' + match[2]
          }
        }
        continue
      }
      const [trimStart, trimEnd] = trimmedBounds(line)
      const trimmedLen = trimEnd - trimStart
      if (trimmedLen > 0) {
        spokenChars += (spokenChars > 0 ? 1 : 0) + trimmedLen
        if (spokenChars > MAX_RAW_ROW_CHARS) throw new Error('large')
      }
      if (spokenStart < 0) spokenStart = start
      spokenEnd = end
      spoken.push(line)
    }
    if (inBlock) flushBlock()
  } else {
    for (const { text: line, start, end, eol } of eachLine(text)) {
      if (eol === '\r\n') hasCrlf = true
      sinceYieldLines++
      sinceYieldChars += end - start + 1
      if (sinceYieldLines >= YIELD_LINES || sinceYieldChars >= YIELD_CHARS) {
        sinceYieldLines = 0
        sinceYieldChars = 0
        yield
      }
      const [trimStart, trimEnd] = trimmedBounds(line)
      if (trimStart >= trimEnd) continue
      if (extension === 'ass' || extension === 'ssa') {
        const prefixEnd = findAssDialoguePrefixEnd(line)
        if (prefixEnd < 0) continue
        const [bodyStart, bodyEnd] = trimmedBounds(line, prefixEnd)
        if (bodyEnd - bodyStart > MAX_RAW_ROW_CHARS) throw new Error('large')
        const header = line.slice(0, prefixEnd)
        const label = header
          .split(',')
          .slice(1, 3)
          .map((v) => v.trim())
          .join(' → ')
        segment(
          start + prefixEnd,
          end,
          line.slice(prefixEnd).replace(/\\[Nn]/g, ' '),
          '',
          '\\N',
          'ass',
          label,
        )
      } else if (extension === 'lrc') {
        if (line.charCodeAt(0) !== 91) continue
        const match = lrcTimestampPrefix.exec(line)
        if (!match || match[0].length === line.length) continue
        const prefixLen = match[0].length
        const [bodyStart, bodyEnd] = trimmedBounds(line, prefixLen)
        if (bodyEnd - bodyStart > MAX_RAW_ROW_CHARS) throw new Error('large')
        segment(start + prefixLen, end, line.slice(prefixLen), '', ' / ', 'lrc', match[0])
      } else {
        if (trimEnd - trimStart > MAX_RAW_ROW_CHARS) throw new Error('large')
        const prefix = line.slice(0, trimStart)
        segment(start, end, line.slice(trimStart, trimEnd), prefix)
      }
    }
  }
  limit.finish()
  const newline = hasCrlf ? '\r\n' : '\n'
  return {
    rows,
    serialize(values, mode) {
      const dual = mode === 'dual'
      const out: string[] = []
      let cursor = 0
      for (const span of spans) {
        const value = values[span.row]
        if (!value) continue
        const restore = rows[span.row].display!
        let dst = restore(value).trim()
        if (span.kind === 'subtitle' || span.kind === 'ass' || span.kind === 'lrc')
          dst = dst.replace(/\r?\n/g, ' ')
        if (span.kind === 'subtitle') dst = dst.replace(/-->/g, '→')
        const original = text.slice(span.start, span.end)
        const replacement = outputRow(
          original,
          span.prefix + dst,
          dual ? 'dual' : 'only',
          span.sep || newline,
        )
        if (span.start > cursor) out.push(text.slice(cursor, span.start))
        out.push(replacement)
        cursor = span.end
      }
      if (cursor < text.length) out.push(text.slice(cursor))
      return {
        mime: (mime[extension] || 'text/plain') + ';charset=utf-8',
        extension,
        content: out.join(''),
      }
    },
  }
}

export function plainDocument(text: string, extension: string): PlainDocumentModel {
  if (extension === 'md' || extension === 'markdown') return markdownDocument(text, extension)
  const gen = plainDocumentSteps(text, extension)
  let step = gen.next()
  while (!step.done) step = gen.next()
  return step.value
}

export async function plainDocumentAsync(
  text: string,
  extension: string,
  signal?: AbortSignal,
): Promise<PlainDocumentModel> {
  if (extension === 'md' || extension === 'markdown')
    return markdownDocumentAsync(text, extension, signal)
  if (signal?.aborted) throw new Error('cancelled')
  const gen = plainDocumentSteps(text, extension)
  let step = gen.next()
  while (!step.done) {
    await tick()
    if (signal?.aborted) throw new Error('cancelled')
    step = gen.next()
  }
  return step.value
}
