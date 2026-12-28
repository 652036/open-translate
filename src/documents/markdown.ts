import type { Lang } from '../shared/languages'
import { hasWords, marker, stripMarkers } from '../shared/text-utils'
import {
  type DocumentModel,
  type Mode,
  type Output,
  type Row,
  createRowLimiter,
  MAX_ROW_CHARS,
} from './model'

import { eachLine, type LineEntry } from './lines'

class LineStream {
  private readonly iter: Generator<LineEntry>
  private buffered: IteratorResult<LineEntry> | null = null

  constructor(text: string) {
    this.iter = eachLine(text)
  }

  peek(): LineEntry | undefined {
    if (this.buffered === null) this.buffered = this.iter.next()
    return this.buffered.done ? undefined : this.buffered.value
  }

  next(): LineEntry | undefined {
    if (this.buffered !== null) {
      const current = this.buffered
      this.buffered = null
      return current.done ? undefined : current.value
    }
    const current = this.iter.next()
    return current.done ? undefined : current.value
  }
}

const ASCII_PUNCT = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/
const AUTOLINK_RE = /(?:<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>|<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>)/y
const EXISTING_MARKER_RE = /⟦\d+⟧/y

const YIELD_LINES = 4096
const YIELD_CHARS = 256 * 1024
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

type BacktickIndex = {
  runs: Map<number, number[]>
  cursors: Map<number, number>
}

function buildBacktickIndex(text: string, from: number): BacktickIndex {
  const runs = new Map<number, number[]>()
  let i = text.indexOf('`', from)
  while (i >= 0) {
    let end = i + 1
    while (end < text.length && text.charCodeAt(end) === 96) end++
    const len = end - i
    let list = runs.get(len)
    if (!list) {
      list = []
      runs.set(len, list)
    }
    list.push(i)
    i = text.indexOf('`', end)
  }
  return { runs, cursors: new Map() }
}

/** Find the end index (exclusive) of a CommonMark code span starting at `start`, or -1 if unclosed. */
function scanCodeSpan(text: string, start: number, index?: BacktickIndex): number {
  let tickEnd = start
  while (tickEnd < text.length && text.charCodeAt(tickEnd) === 96) tickEnd++
  const tickLen = tickEnd - start
  if (index) {
    const list = index.runs.get(tickLen)
    if (!list) return -1
    let cursor = index.cursors.get(tickLen) ?? 0
    while (cursor < list.length && list[cursor] < tickEnd) cursor++
    index.cursors.set(tickLen, cursor)
    return cursor < list.length ? list[cursor] + tickLen : -1
  }
  let i = tickEnd
  while (i < text.length) {
    if (text.charCodeAt(i) === 96) {
      let runEnd = i
      while (runEnd < text.length && text.charCodeAt(runEnd) === 96) runEnd++
      if (runEnd - i === tickLen) return runEnd
      i = runEnd
    } else {
      i++
    }
  }
  return -1
}

type HtmlRawTag = 'pre' | 'script' | 'style' | 'textarea'
type InlineRawTag = 'code' | 'pre' | 'script' | 'style'

const INLINE_RAW_CLOSE_RE: Record<InlineRawTag, RegExp> = {
  code: /<\/code[ \t\r\n]*>/gi,
  pre: /<\/pre[ \t\r\n]*>/gi,
  script: /<\/script[ \t\r\n]*>/gi,
  style: /<\/style[ \t\r\n]*>/gi,
}

const HTML_RAW_BLOCK_OPEN_RE = /^<(pre|script|style|textarea)(?:[ \t>]|$)/i
const HTML_RAW_BLOCK_CLOSE_RE: Record<HtmlRawTag, RegExp> = {
  pre: /<\/pre[ \t]*>/i,
  script: /<\/script[ \t]*>/i,
  style: /<\/style[ \t]*>/i,
  textarea: /<\/textarea[ \t]*>/i,
}

function findClosingHtmlTag(
  text: string,
  tag: InlineRawTag,
  from: number,
  state?: InlineScanState,
): number {
  const cached = state?.htmlClose?.[tag]
  if (cached && from >= cached.from && (cached.pos < 0 || from <= cached.pos)) {
    return cached.end
  }
  const re = INLINE_RAW_CLOSE_RE[tag]
  re.lastIndex = from
  const match = re.exec(text)
  const pos = match ? match.index : -1
  const end = match ? match.index + match[0].length : -1
  if (state) {
    state.htmlClose ??= Object.create(null)
    state.htmlClose![tag] = { from, pos, end }
  }
  return end
}

/** Find the end index (exclusive) of an HTML comment, autolink, or HTML tag/raw element starting at `start`, or -1. */
function scanHtmlOrAutolink(text: string, start: number, state?: InlineScanState): number {
  if (text.startsWith('<!--', start)) {
    const close = text.indexOf('-->', start + 4)
    return close >= 0 ? close + 3 : -1
  }
  if (text.startsWith('<?', start)) {
    const close = text.indexOf('?>', start + 2)
    return close >= 0 ? close + 2 : -1
  }
  const next = text[start + 1]
  if (!next) return -1
  if (next === '!') {
    // Declaration or CDATA
    if (text.startsWith('<![CDATA[', start)) {
      const close = text.indexOf(']]>', start + 9)
      return close >= 0 ? close + 3 : -1
    }
    if (/[A-Za-z]/.test(text[start + 2] ?? '')) {
      const close = text.indexOf('>', start + 2)
      return close >= 0 ? close + 1 : -1
    }
    return -1
  }
  if (!/[A-Za-z/]/.test(next)) return -1
  if (next === '/' && !/[A-Za-z]/.test(text[start + 2] ?? '')) return -1

  // Autolink: <scheme:...> or <email@domain>
  AUTOLINK_RE.lastIndex = start
  if (AUTOLINK_RE.exec(text)) return AUTOLINK_RE.lastIndex

  // HTML tag (respecting quoted attribute values)
  let quote = ''
  let tagEnd = -1
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '<') return -1
    if (ch === '>') {
      tagEnd = i + 1
      break
    }
  }
  if (tagEnd < 0) return -1

  // Mask complete inline raw/code elements (<code>, <pre>, <script>, <style>) as a single placeholder.
  if (next !== '/' && text[tagEnd - 2] !== '/') {
    let nameEnd = start + 1
    while (nameEnd < tagEnd - 1 && /[A-Za-z0-9-]/.test(text[nameEnd])) nameEnd++
    const delim = text[nameEnd]
    if (
      delim === '>' ||
      delim === '/' ||
      delim === ' ' ||
      delim === '\t' ||
      delim === '\r' ||
      delim === '\n'
    ) {
      const tagName = text.slice(start + 1, nameEnd).toLowerCase()
      if (tagName === 'code' || tagName === 'pre' || tagName === 'script' || tagName === 'style') {
        const closeEnd = findClosingHtmlTag(text, tagName, tagEnd, state)
        if (closeEnd > 0) return closeEnd
      }
    }
  }

  return tagEnd
}

function isInlineSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n'
}

/**
 * Find the end index (exclusive) of an inline LaTeX math span (`$...$` or `$$...$$`) starting at `start`,
 * or -1 if invalid/unclosed. Stops at the first unescaped `$` run to avoid quadratic backtracking and
 * false matches across currency amounts like `$5 and $10`.
 */
function scanInlineMath(text: string, start: number): number {
  let delimEnd = start
  while (delimEnd < text.length && text.charCodeAt(delimEnd) === 36) delimEnd++
  const delimLen = delimEnd - start
  if (delimLen > 2) return -1

  if (delimLen === 1) {
    if (delimEnd >= text.length || isInlineSpace(text[delimEnd])) return -1
  }

  let j = delimEnd
  let hasNonSpace = false
  while (j < text.length) {
    const ch = text[j]
    if (ch === '\\' && j + 1 < text.length) {
      hasNonSpace = true
      j += 2
      continue
    }
    if (ch === '$') {
      let closeEnd = j
      while (closeEnd < text.length && text.charCodeAt(closeEnd) === 36) closeEnd++
      if (closeEnd - j !== delimLen) return -1
      if (delimLen === 1) {
        if (j === delimEnd || isInlineSpace(text[j - 1])) return -1
        const after = text[closeEnd]
        if (after && after >= '0' && after <= '9') return -1
        return closeEnd
      }
      return hasNonSpace ? closeEnd : -1
    }
    if (!hasNonSpace && !isInlineSpace(ch)) hasNonSpace = true
    j++
  }
  return -1
}

function scanHtmlCommentsOutsideCode(text: string): { hasOpener: boolean; unclosed: boolean } {
  if (!text.includes('<!--')) return { hasOpener: false, unclosed: false }
  let backtickIndex: BacktickIndex | undefined
  const scanState: InlineScanState = {}
  let hasOpener = false
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length && ASCII_PUNCT.test(text[i + 1])) {
      i += 2
      continue
    }
    if (ch === '`') {
      backtickIndex ??= buildBacktickIndex(text, i)
      const end = scanCodeSpan(text, i, backtickIndex)
      if (end > 0) {
        i = end
        continue
      }
      while (i < text.length && text.charCodeAt(i) === 96) i++
      continue
    }
    if (ch === '<') {
      if (text.startsWith('<!--', i)) {
        hasOpener = true
        const close = text.indexOf('-->', i + 4)
        if (close < 0) return { hasOpener: true, unclosed: true }
        i = close + 3
        continue
      }
      const next = text[i + 1]
      if (next === 'c' || next === 'C' || next === 'p' || next === 'P' || next === 's' || next === 'S') {
        const end = scanHtmlOrAutolink(text, i, scanState)
        if (end > i) {
          i = end
          continue
        }
      }
    }
    i++
  }
  return { hasOpener, unclosed: false }
}

type ParenRunCache = {
  start: number
  end: number
  matchParen: Map<number, number>
  topAtEnd: number
}

type TitleDelimCache = {
  from: number
  pos: number
}

type HtmlCloseCache = {
  from: number
  pos: number
  end: number
}

type InlineScanState = {
  lastCloseParen?: number
  parenRun?: ParenRunCache
  titleClose?: Record<string, TitleDelimCache>
  htmlClose?: Record<string, HtmlCloseCache>
}

function buildParenRunCache(text: string, runStart: number): ParenRunCache {
  const matchParen = new Map<number, number>()
  const stack: number[] = []
  let k = runStart
  while (k < text.length) {
    const ch = text[k]
    if (ch === ' ' || ch === '\t') break
    if (ch === '\\' && k + 1 < text.length) {
      k += 2
      continue
    }
    if (ch === '(') {
      stack.push(k)
    } else if (ch === ')') {
      if (stack.length > 0) matchParen.set(stack.pop()!, k)
    }
    k++
  }
  return {
    start: runStart,
    end: k,
    matchParen,
    topAtEnd: stack.length > 0 ? stack[stack.length - 1] : -1,
  }
}

function findUnescapedDelim(text: string, delim: string, from: number, state?: InlineScanState): number {
  const cached = state?.titleClose?.[delim]
  if (cached && from >= cached.from && (cached.pos < 0 || from <= cached.pos)) {
    return cached.pos
  }
  let j = from
  let found = -1
  while (j < text.length) {
    const ch = text[j]
    if (ch === '\\' && j + 1 < text.length) {
      j += 2
      continue
    }
    if (ch === delim) {
      found = j
      break
    }
    j++
  }
  if (state) {
    state.titleClose ??= Object.create(null)
    state.titleClose![delim] = { from, pos: found }
  }
  return found
}

/**
 * Find the end index (exclusive) of an inline link/image destination `](...)` starting at `start` (`]`),
 * supporting balanced parentheses, angle-bracketed destinations, and optional titles.
 */
function scanInlineDestination(text: string, start: number, state?: InlineScanState): number {
  if (state) {
    if (state.lastCloseParen === undefined) state.lastCloseParen = text.lastIndexOf(')')
    if (start + 2 > state.lastCloseParen) return -1
  }

  let j = start + 2 // skip `](`
  while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++

  let normalStart = -1
  if (j < text.length && text[j] === '<') {
    // Angle-bracketed destination: <...>
    j++
    let closed = false
    while (j < text.length) {
      const ch = text[j]
      if (ch === '\\' && j + 1 < text.length) {
        j += 2
        continue
      }
      if (ch === '<') return -1
      if (ch === '>') {
        j++
        closed = true
        break
      }
      j++
    }
    if (!closed) return -1
  } else {
    // Normal destination with balanced parentheses
    const openPos = start + 1
    const run = state?.parenRun
    if (run && j === start + 2 && openPos >= run.start && openPos < run.end) {
      const closePos = run.matchParen.get(openPos)
      if (closePos !== undefined) {
        j = closePos
      } else if (run.topAtEnd === openPos) {
        j = run.end
      } else {
        return -1
      }
    } else {
      normalStart = j
      let parenDepth = 0
      while (j < text.length) {
        const ch = text[j]
        if (ch === '\\' && j + 1 < text.length) {
          j += 2
          continue
        }
        if (ch === '(') {
          parenDepth++
          j++
          continue
        }
        if (ch === ')') {
          if (parenDepth === 0) break
          parenDepth--
          j++
          continue
        }
        if (ch === ' ' || ch === '\t') break
        j++
      }
      if (parenDepth !== 0) {
        if (state)
          state.parenRun = buildParenRunCache(text, normalStart === start + 2 ? openPos : normalStart)
        return -1
      }
    }
  }

  // Cache only the bare destination. A long optional title already has its own
  // delimiter cache and may be shared by thousands of short failed links.
  const destinationEnd = j
  // Optional whitespace + optional title before closing `)`
  while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++
  if (j < text.length && (text[j] === '"' || text[j] === "'" || text[j] === '(')) {
    const closeDelim = text[j] === '(' ? ')' : text[j]
    const closePos = findUnescapedDelim(text, closeDelim, j + 1, state)
    if (closePos < 0) return -1
    j = closePos + 1
    while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++
  }

  if (j < text.length && text[j] === ')') return j + 1
  if (state && normalStart >= 0 && destinationEnd - normalStart > 32) {
    state.parenRun = buildParenRunCache(text, normalStart === start + 2 ? start + 1 : normalStart)
  }
  return -1
}

/**
 * Find the end index (exclusive) of a reference link/image identifier `][id]` or `][]` starting at `start` (`]`).
 */
function scanReferenceLabel(text: string, start: number): number {
  let j = start + 2 // skip `][`
  while (j < text.length) {
    const ch = text[j]
    if (ch === '\\' && j + 1 < text.length) {
      j += 2
      continue
    }
    if (ch === '[') return -1
    if (ch === ']') return j + 1
    j++
  }
  return -1
}

/**
 * Left-to-right inline Markdown scanner that masks syntax-sensitive tokens with `⟦n⟧` placeholders.
 */
export function protectMarkdown(text: string, inTableCell = false) {
  // Most lines have no inline syntax. Skip the scanner and reuse the same restore function.
  if (!/[⟦`<\\\]$]/u.test(text)) return { source: text, restore: stripMarkers }
  const literals: string[] = []
  let backtickIndex: BacktickIndex | undefined
  const scanState: InlineScanState = {}
  // Leave literal runs in the input until a token actually needs masking.
  let source = ''
  let literalStart = 0
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    let end = -1
    if (ch === '⟦') {
      EXISTING_MARKER_RE.lastIndex = i
      if (EXISTING_MARKER_RE.test(text)) end = EXISTING_MARKER_RE.lastIndex
    } else if (ch === '\\' && i + 1 < text.length && ASCII_PUNCT.test(text[i + 1])) {
      // Escaped punctuation cannot open a construct. Only a table pipe needs masking.
      if (!inTableCell || text[i + 1] !== '|') {
        i += 2
        continue
      }
      end = i + 2
    } else if (ch === '`') {
      backtickIndex ??= buildBacktickIndex(text, i)
      end = scanCodeSpan(text, i, backtickIndex)
      if (end < 0) {
        while (i < text.length && text.charCodeAt(i) === 96) i++
        continue
      }
    } else if (ch === '$') {
      end = scanInlineMath(text, i)
      if (end < 0) {
        while (i < text.length && text.charCodeAt(i) === 36) i++
        continue
      }
    } else if (ch === '<') {
      end = scanHtmlOrAutolink(text, i, scanState)
    } else if (ch === ']') {
      if (text[i + 1] === '(') end = scanInlineDestination(text, i, scanState)
      else if (text[i + 1] === '[') end = scanReferenceLabel(text, i)
    }

    if (end <= i) {
      i++
      continue
    }
    const id = literals.push(text.slice(i, end)) - 1
    source += text.slice(literalStart, i) + `⟦${id}⟧`
    i = end
    literalStart = end
  }

  return {
    source: source + text.slice(literalStart),
    restore: (result: string) => result.replace(marker, (_, id) => literals[Number(id)] ?? ''),
  }
}

type ParsedTableRow = {
  offset: number
  cells: string[]
}

/**
 * Split a candidate GFM table row into cells, respecting backslash-escaped pipes (`\|`)
 * and single/multi-backtick inline code spans. Returns null if the line has no unescaped pipe.
 */
function parseTableRow(line: string): ParsedTableRow | null {
  if (!line.includes('|')) return null
  if (line.length > MAX_ROW_CHARS) throw new Error('large')
  const pipes: number[] = []
  let backtickIndex: BacktickIndex | undefined
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\' && i + 1 < line.length) {
      i += 2
      continue
    }
    if (ch === '`') {
      backtickIndex ??= buildBacktickIndex(line, i)
      const end = scanCodeSpan(line, i, backtickIndex)
      if (end > 0) {
        i = end
        continue
      }
      while (i < line.length && line.charCodeAt(i) === 96) i++
      continue
    }
    if (ch === '|') pipes.push(i)
    i++
  }

  if (!pipes.length) return null

  let firstNonSpace = 0
  while (firstNonSpace < line.length && (line[firstNonSpace] === ' ' || line[firstNonSpace] === '\t'))
    firstNonSpace++
  let lastNonSpace = line.length - 1
  while (lastNonSpace >= 0 && (line[lastNonSpace] === ' ' || line[lastNonSpace] === '\t')) lastNonSpace--

  let pipeStart = 0
  let pipeEnd = pipes.length
  let contentStart = 0
  let contentEnd = line.length

  if (pipes[0] === firstNonSpace) {
    contentStart = firstNonSpace + 1
    pipeStart = 1
  }
  if (pipeEnd > pipeStart && pipes[pipeEnd - 1] === lastNonSpace) {
    contentEnd = lastNonSpace
    pipeEnd--
  }

  const cells: string[] = []
  let cellStart = contentStart
  for (let p = pipeStart; p < pipeEnd; p++) {
    cells.push(line.slice(cellStart, pipes[p]))
    cellStart = pipes[p] + 1
  }
  cells.push(line.slice(cellStart, contentEnd))

  return { offset: contentStart, cells }
}

function isDelimiterRow(parsed: ParsedTableRow | null): parsed is ParsedTableRow {
  return (
    parsed !== null &&
    parsed.cells.length > 0 &&
    parsed.cells.every((cell) => /^:?-{1,}:?$/.test(cell.trim()))
  )
}

type LeafBlock =
  | {
      kind: 'fence'
      containerDepth: number
      quotes: number
      char: '`' | '~'
      len: number
      maxIndent: number
    }
  | {
      kind: 'math'
      containerDepth: number
      quotes: number
      maxIndent: number
    }
  | {
      kind: 'html'
      containerDepth: number
      quotes: number
      tag: HtmlRawTag
    }
  | {
      kind: 'comment'
      containerDepth: number
      quotes: number
    }

function matchOpeningFence(rest: string): { char: '`' | '~'; len: number } | null {
  const match = rest.match(/^(`{3,}|~{3,})/)
  if (!match) return null
  const fence = match[1]
  // CommonMark: backtick fence info string cannot contain backticks
  if (fence[0] === '`' && rest.indexOf('`', match[0].length) >= 0) return null
  return { char: fence[0] as '`' | '~', len: fence.length }
}

function isTopLevelClosingFence(line: string, fence: { char: '`' | '~'; len: number }): boolean {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
  return !!match && match[1][0] === fence.char && match[1].length >= fence.len
}

function isClosingFenceRest(rest: string, fence: { char: '`' | '~'; len: number }): boolean {
  const match = rest.match(/^(`{3,}|~{3,})[ \t]*$/)
  return !!match && match[1][0] === fence.char && match[1].length >= fence.len
}

function matchOpeningMathBlock(rest: string): 'single' | 'open' | null {
  if (!rest.startsWith('$$') || rest[2] === '$') return null
  let j = 2
  while (j < rest.length) {
    const ch = rest[j]
    if (ch === '\\' && j + 1 < rest.length) {
      j += 2
      continue
    }
    if (ch === '$') {
      let closeEnd = j
      while (closeEnd < rest.length && rest.charCodeAt(closeEnd) === 36) closeEnd++
      if (closeEnd - j === 2) {
        // Only treat as a single-line display math block when nothing except whitespace follows.
        // Otherwise let inline math masking handle `$$...$$ prose`.
        return /^[ \t]*$/.test(rest.slice(closeEnd)) ? 'single' : null
      }
      j = closeEnd
      continue
    }
    j++
  }
  return 'open'
}

function isClosingMathBlock(rest: string, col: number, maxIndent: number): boolean {
  if (col <= maxIndent && /^\$\$[ \t]*$/.test(rest)) return true
  const trimmed = rest.trimEnd()
  if (!trimmed.endsWith('$$')) return false
  const dollarPos = trimmed.length - 2
  if (dollarPos > 0 && trimmed[dollarPos - 1] === '$') return false
  let slashes = 0
  for (let k = dollarPos - 1; k >= 0 && trimmed[k] === '\\'; k--) slashes++
  return slashes % 2 === 0
}

function matchOpeningHtmlRawBlock(rest: string): HtmlRawTag | null {
  const match = HTML_RAW_BLOCK_OPEN_RE.exec(rest)
  return match ? (match[1].toLowerCase() as HtmlRawTag) : null
}

function isClosingHtmlRawBlock(line: string, tag: HtmlRawTag): boolean {
  return HTML_RAW_BLOCK_CLOSE_RE[tag].test(line)
}

function measureIndent(line: string, startIdx = 0, startCol = 0): { idx: number; col: number } {
  let idx = startIdx
  let col = startCol
  while (idx < line.length) {
    const ch = line.charCodeAt(idx)
    if (ch === 32) {
      col++
      idx++
    } else if (ch === 9) {
      col += 4 - (col & 3)
      idx++
    } else {
      break
    }
  }
  return { idx, col }
}

function isLinkRefDef(rest: string): boolean {
  return /^\[(?!\^[^\s\]]+\]:)(?:[^\]\\]|\\.)+\]:/.test(rest)
}

function matchFootnoteDef(rest: string): { label: string; spaces: string } | null {
  const match = rest.match(/^(\[\^[^\s\]]+\]:)([ \t]*)/)
  return match ? { label: match[1], spaces: match[2] } : null
}

function isThematicBreak(rest: string): boolean {
  return /^(?:-[ \t]*){3,}$|^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/.test(rest)
}

function isAtxHeading(rest: string): boolean {
  return /^#{1,6}(?:[ \t]|$)/.test(rest)
}

function matchListMarker(
  rest: string,
  startCol: number,
): { markerLen: number; contentCol: number; taskLen: number; taskCols: number } | null {
  const match = rest.match(/^([-+*]|\d{1,9}[.)])(?:([ \t]+)|$)/)
  if (!match) return null
  const marker = match[1]
  const ws = match[2] ?? ''
  const afterMarkerCol = startCol + marker.length
  let wsCol = afterMarkerCol
  for (let i = 0; i < ws.length; i++) {
    wsCol += ws.charCodeAt(i) === 9 ? 4 - (wsCol & 3) : 1
  }
  const wsWidth = wsCol - afterMarkerCol
  const restAfterMarker = rest.slice(marker.length + ws.length)
  // CommonMark: empty item or >=5 spaces after marker sets content indent to marker + 1
  const contentCol = !restAfterMarker || wsWidth >= 5 ? afterMarkerCol + 1 : afterMarkerCol + wsWidth
  const markerLen = marker.length + (wsWidth >= 5 ? 1 : ws.length)
  const taskMatch = rest.slice(markerLen).match(/^\[[ xX]\] /)
  const taskLen = taskMatch ? taskMatch[0].length : 0
  return { markerLen, contentCol, taskLen, taskCols: taskLen }
}

function isRestBlockStarter(rest: string): boolean {
  return (
    !rest.trim() ||
    matchOpeningFence(rest) !== null ||
    matchOpeningMathBlock(rest) !== null ||
    matchOpeningHtmlRawBlock(rest) !== null ||
    rest.startsWith('<!--') ||
    isLinkRefDef(rest) ||
    matchFootnoteDef(rest) !== null ||
    isAtxHeading(rest) ||
    rest[0] === '>' ||
    isThematicBreak(rest) ||
    matchListMarker(rest, 0) !== null
  )
}

function stripHardBreak(body: string): { text: string; hardBreak: boolean; trimLen: number } {
  const spaceMatch = body.match(/( {2,})$/)
  if (spaceMatch) {
    return {
      text: body.slice(0, -spaceMatch[1].length),
      hardBreak: true,
      trimLen: spaceMatch[1].length,
    }
  }
  const slashMatch = body.match(/(\\+)$/)
  if (slashMatch && slashMatch[1].length % 2 === 1) {
    return {
      text: body.slice(0, -1),
      hardBreak: true,
      trimLen: 1,
    }
  }
  return { text: body, hardBreak: false, trimLen: 0 }
}

function sanitizeTableCellTranslation(raw: string): string {
  // Escape any unescaped `|` introduced by translation (placeholders `⟦n⟧` are still intact so code spans are untouched)
  return raw
    .replace(/(\\*)(\|)/g, (_, slashes: string, pipe: string) =>
      slashes.length % 2 === 0 ? slashes + '\\' + pipe : slashes + pipe,
    )
    .replace(/\r?\n/g, '<br>')
}

type Container =
  { kind: 'blockquote' } | { kind: 'list'; indent: number } | { kind: 'footnote'; indent: number }

type MarkdownDocumentModel = Omit<DocumentModel, 'serialize'> & {
  serialize: (values: string[], mode: Mode, lang: Lang) => Output
}

function* markdownDocumentSteps(
  text: string,
  extension = 'md',
): Generator<void, MarkdownDocumentModel, void> {
  const docNewline = text.includes('\r\n') ? '\r\n' : '\n'
  const rows: Row[] = []
  const limit = createRowLimiter()
  // Only retain translatable spans. Fences, comments, empty rows and skipped
  // table cells are copied directly from the original string during export.
  type Span = { start: number; end: number; separator: string; cell: boolean }
  const spans: Span[] = []
  function addSpan(start: number, end: number, body: string, separator: string, cell = false) {
    if (!body) return
    const mask = protectMarkdown(body, cell)
    if (!hasWords(mask.source)) return
    limit.add(mask.source)
    spans.push({ start, end, separator, cell })
    rows.push({ source: mask.source, display: mask.restore })
  }
  function add(start: number, body: string, separator: string, cell = false) {
    addSpan(start, start + body.length, body, separator, cell)
  }
  function addTableRow(parsed: ParsedTableRow, start: number) {
    let pos = start + parsed.offset
    for (const cell of parsed.cells) {
      const lead = cell.length - cell.trimStart().length
      add(pos + lead, cell.trim(), '<br>', true)
      pos += cell.length + 1
    }
  }

  type ParagraphBuffer = {
    start: number
    end: number
    eol: string
    dualPrefix: string
    lines: string[]
    chars: number
  }
  let activeParagraph: ParagraphBuffer | null = null
  const containers: Container[] = []

  function flushParagraph() {
    if (!activeParagraph) return
    const p = activeParagraph
    activeParagraph = null
    const joined = p.lines.length === 1 ? p.lines[0] : p.lines.join(' ')
    const lineSep = p.eol || docNewline
    addSpan(p.start, p.end, joined, '  ' + lineSep + p.dualPrefix)
  }

  function appendParagraphLine(lineStart: number, rawBody: string, eol: string, dualPrefix: string) {
    const { text: cleanBody, hardBreak, trimLen } = stripHardBreak(rawBody)
    const bodyEnd = lineStart + rawBody.length - trimLen
    // Soft-wrapping a long paragraph must not turn valid lines into one oversized row.
    if (activeParagraph && activeParagraph.chars + cleanBody.length + 1 > MAX_ROW_CHARS) flushParagraph()
    if (!activeParagraph) {
      activeParagraph = {
        start: lineStart,
        end: bodyEnd,
        eol,
        dualPrefix,
        lines: [cleanBody],
        chars: cleanBody.length,
      }
    } else {
      const prev = activeParagraph.lines[activeParagraph.lines.length - 1]
      if (prev.endsWith(' ') || prev.endsWith('\t')) {
        activeParagraph.lines[activeParagraph.lines.length - 1] = prev.trimEnd()
      }
      const nextText = cleanBody.trimStart()
      activeParagraph.chars += nextText.length + 1
      activeParagraph.lines.push(nextText)
      activeParagraph.end = bodyEnd
      activeParagraph.eol = eol
    }
    if (hardBreak) flushParagraph()
  }

  function matchContainers(line: string): {
    matched: number
    idx: number
    col: number
    activeIndent: number
    quoteCount: number
  } {
    let idx = 0
    let col = 0
    let activeIndent = 0
    let matched = 0
    let quoteCount = 0
    for (let i = 0; i < containers.length; i++) {
      const c = containers[i]
      const m = measureIndent(line, idx, col)
      if (c.kind === 'blockquote') {
        if (m.col - activeIndent >= 4 || line[m.idx] !== '>') break
        idx = m.idx + 1
        col = m.col + 1
        if (line[idx] === ' ') {
          idx++
          col = 0
        } else if (line[idx] === '\t') {
          col = 4 - (col & 3) - 1
          idx++
        } else {
          col = 0
        }
        activeIndent = 0
        quoteCount++
        matched++
      } else {
        if (m.col < c.indent) break
        activeIndent = c.indent
        matched++
      }
    }
    const after = measureIndent(line, idx, col)
    return {
      matched,
      idx: after.idx,
      col: after.col,
      activeIndent,
      quoteCount,
    }
  }

  function stripContainerPrefixForTable(
    line: string,
    targetQuotes: number,
    targetIndent: number,
  ): { offset: number; rest: string } | null {
    let idx = 0
    let col = 0
    for (let q = 0; q < targetQuotes; q++) {
      const m = measureIndent(line, idx, col)
      if (m.col >= 4 || line[m.idx] !== '>') return null
      idx = m.idx + 1
      col = m.col + 1
      if (line[idx] === ' ') {
        idx++
        col = 0
      } else if (line[idx] === '\t') {
        col = 4 - (col & 3) - 1
        idx++
      } else {
        col = 0
      }
    }
    const m = measureIndent(line, idx, col)
    if (m.col < targetIndent || m.col - targetIndent >= 4) return null
    return { offset: m.idx, rest: line.slice(m.idx) }
  }

  const stream = new LineStream(text)
  let inFrontMatter = false
  let leaf: LeafBlock | null = null
  let sinceYieldLines = 0
  let sinceYieldChars = 0

  for (let entry = stream.next(); entry; entry = stream.next()) {
    sinceYieldLines++
    sinceYieldChars += entry.end - entry.start + 1
    if (sinceYieldLines >= YIELD_LINES || sinceYieldChars >= YIELD_CHARS) {
      sinceYieldLines = 0
      sinceYieldChars = 0
      yield
    }
    const { index, text: line, eol, start } = entry
    if (index === 0 && /^---[ \t]*$/.test(line)) {
      inFrontMatter = true
      continue
    }
    if (inFrontMatter) {
      if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) inFrontMatter = false
      continue
    }

    // Fast path for top-level leaf blocks (no active containers to match or exit).
    if (leaf && leaf.containerDepth === 0) {
      if (leaf.kind === 'fence') {
        if (isTopLevelClosingFence(line, leaf)) leaf = null
      } else if (leaf.kind === 'math') {
        const m = measureIndent(line)
        if (isClosingMathBlock(line.slice(m.idx), m.col, leaf.maxIndent)) leaf = null
      } else if (leaf.kind === 'html') {
        if (isClosingHtmlRawBlock(line, leaf.tag)) leaf = null
      } else if (line.includes('-->')) {
        leaf = null
      }
      continue
    }

    // Completely blank line closes any open blockquotes (and any leaf blocks inside them),
    // while keeping top-level list/footnote containers and their leaf blocks open.
    if (!line.trim()) {
      if (leaf) {
        if (leaf.quotes > 0) {
          leaf = null
          const firstQuote = containers.findIndex((c) => c.kind === 'blockquote')
          if (firstQuote >= 0) containers.length = firstQuote
        }
        continue
      }
      flushParagraph()
      const firstQuote = containers.findIndex((c) => c.kind === 'blockquote')
      if (firstQuote >= 0) containers.length = firstQuote
      continue
    }

    let { matched, idx, col, activeIndent, quoteCount } = matchContainers(line)
    let rest = line.slice(idx)

    // Evaluate container exit before active leaf block continuation so unquoted or
    // under-indented lines close nested fences, math blocks, HTML blocks, or comments
    // and reprocess the current line in the outer container.
    if (leaf) {
      if (matched < leaf.containerDepth) {
        leaf = null
        containers.length = matched
      } else {
        if (rest) {
          if (leaf.kind === 'fence') {
            if (col <= leaf.maxIndent && isClosingFenceRest(rest, leaf)) leaf = null
          } else if (leaf.kind === 'math') {
            if (isClosingMathBlock(rest, col, leaf.maxIndent)) leaf = null
          } else if (leaf.kind === 'html') {
            if (isClosingHtmlRawBlock(rest, leaf.tag)) leaf = null
          } else if (rest.includes('-->')) {
            leaf = null
          }
        }
        continue
      }
    }

    // Blank line inside a blockquote (e.g. `>` or `>   `)
    if (!rest) {
      flushParagraph()
      containers.length = matched
      continue
    }

    // Check lazy paragraph continuation when fewer containers matched than were open
    const allMatched = matched === containers.length
    if (!allMatched) {
      const canLazyContinue =
        activeParagraph !== null &&
        col - activeIndent < 4 &&
        !isRestBlockStarter(rest) &&
        !scanHtmlCommentsOutsideCode(rest).unclosed &&
        !(
          rest.includes('|') &&
          (() => {
            const next = stream.peek()
            const stripped = next
              ? stripContainerPrefixForTable(next.text, quoteCount, activeIndent)
              : null
            return stripped ? isDelimiterRow(parseTableRow(stripped.rest)) : false
          })()
        )
      if (canLazyContinue) {
        if (line.length > MAX_ROW_CHARS) throw new Error('large')
        appendParagraphLine(start + idx, rest, eol, activeParagraph!.dualPrefix)
        continue
      }
      flushParagraph()
      containers.length = matched
    }

    // Open any new nested containers on this line (blockquotes, list items, footnote definitions)
    let openedContainer = false
    let dualPrefix = line.slice(0, idx)
    while (col - activeIndent < 4 && rest) {
      if (rest[0] === '>') {
        flushParagraph()
        openedContainer = true
        containers.push({ kind: 'blockquote' })
        quoteCount++
        idx++
        col++
        if (line[idx] === ' ') {
          idx++
          col = 0
        } else if (line[idx] === '\t') {
          col = 4 - (col & 3) - 1
          idx++
        } else {
          col = 0
        }
        activeIndent = 0
        const after = measureIndent(line, idx, col)
        idx = after.idx
        col = after.col
        rest = line.slice(idx)
        dualPrefix = line.slice(0, idx)
        continue
      }
      if (isThematicBreak(rest)) break
      const listMatch = matchListMarker(rest, col)
      if (listMatch) {
        flushParagraph()
        openedContainer = true
        containers.push({ kind: 'list', indent: listMatch.contentCol })
        const rawBeforeMarker = line.slice(0, idx)
        idx += listMatch.markerLen + listMatch.taskLen
        activeIndent = listMatch.contentCol
        const afterMarker = measureIndent(line, idx, listMatch.contentCol)
        const extraSpaces = afterMarker.idx - idx
        idx = afterMarker.idx
        col = afterMarker.col
        rest = line.slice(idx)
        dualPrefix = rawBeforeMarker + ' '.repeat(listMatch.markerLen + listMatch.taskLen + extraSpaces)
        continue
      }
      const fnMatch = matchFootnoteDef(rest)
      if (fnMatch) {
        flushParagraph()
        openedContainer = true
        const fnIndent = col + 4
        containers.push({ kind: 'footnote', indent: fnIndent })
        const rawBeforeFn = line.slice(0, idx)
        idx += fnMatch.label.length + fnMatch.spaces.length
        activeIndent = fnIndent
        col = fnIndent
        rest = line.slice(idx)
        dualPrefix = rawBeforeFn + '    '
        continue
      }
      break
    }

    // Marker-only line (e.g. `-`, `[^1]:`, or `> -`)
    if (!rest) continue

    // Indented code block: >= 4 columns past the active container indent, outside a paragraph
    if (col - activeIndent >= 4 && !activeParagraph) continue

    if (col - activeIndent < 4) {
      const openingFence = matchOpeningFence(rest)
      if (openingFence) {
        flushParagraph()
        leaf = {
          kind: 'fence',
          containerDepth: containers.length,
          quotes: quoteCount,
          char: openingFence.char,
          len: openingFence.len,
          maxIndent: activeIndent + 3,
        }
        continue
      }
      const openingMath = matchOpeningMathBlock(rest)
      if (openingMath) {
        flushParagraph()
        if (openingMath === 'open') {
          leaf = {
            kind: 'math',
            containerDepth: containers.length,
            quotes: quoteCount,
            maxIndent: activeIndent + 3,
          }
        }
        continue
      }
      const openingHtmlTag = matchOpeningHtmlRawBlock(rest)
      if (openingHtmlTag) {
        flushParagraph()
        if (!isClosingHtmlRawBlock(rest, openingHtmlTag)) {
          leaf = {
            kind: 'html',
            containerDepth: containers.length,
            quotes: quoteCount,
            tag: openingHtmlTag,
          }
        }
        continue
      }
    }

    // A comment can start after prose. Omit the entire line when it carries
    // the start of an unfinished comment outside inline code spans.
    if (scanHtmlCommentsOutsideCode(rest).unclosed) {
      flushParagraph()
      leaf = {
        kind: 'comment',
        containerDepth: containers.length,
        quotes: quoteCount,
      }
      continue
    }

    if (col - activeIndent < 4) {
      if (rest.startsWith('<!--') || isLinkRefDef(rest) || isThematicBreak(rest)) {
        flushParagraph()
        continue
      }
    }

    if (line.length > MAX_ROW_CHARS) throw new Error('large')

    // GFM table detection
    if (col - activeIndent < 4 && rest.includes('|') && !isRestBlockStarter(rest)) {
      const next = stream.peek()
      const nextStripped = next
        ? stripContainerPrefixForTable(next.text, quoteCount, activeIndent)
        : null
      const divider = nextStripped ? parseTableRow(nextStripped.rest) : null
      if (isDelimiterRow(divider)) {
        const header = parseTableRow(rest)
        if (header && header.cells.length === divider.cells.length) {
          flushParagraph()
          addTableRow(header, start + idx)
          stream.next()
          while (true) {
            const body = stream.peek()
            if (!body || scanHtmlCommentsOutsideCode(body.text).unclosed) break
            const bodyStripped = stripContainerPrefixForTable(body.text, quoteCount, activeIndent)
            if (!bodyStripped || isRestBlockStarter(bodyStripped.rest)) break
            const parsed = parseTableRow(bodyStripped.rest)
            if (!parsed) break
            stream.next()
            addTableRow(parsed, body.start + bodyStripped.offset)
            sinceYieldLines++
            sinceYieldChars += body.end - body.start + 1
            if (sinceYieldLines >= YIELD_LINES || sinceYieldChars >= YIELD_CHARS) {
              sinceYieldLines = 0
              sinceYieldChars = 0
              yield
            }
          }
          continue
        }
      }
    }

    // ATX heading: repeat heading hashes in dual mode instead of indenting
    if (col - activeIndent < 4) {
      const heading = rest.match(/^(#{1,6}[ \t]+)(.*?)([ \t]+#+[ \t]*)?$/)
      if (heading) {
        flushParagraph()
        const [, hashes, body, suffix = ''] = heading
        const lineSep = eol || docNewline
        const headingPrefix = (openedContainer ? dualPrefix : line.slice(0, idx)) + hashes
        add(start + idx + hashes.length, body, suffix + lineSep + headingPrefix)
        continue
      }
      if (isAtxHeading(rest)) {
        flushParagraph()
        continue
      }
    }

    appendParagraphLine(start + idx, rest, eol, dualPrefix)
  }

  flushParagraph()
  limit.finish()
  return {
    rows,
    serialize(values, mode) {
      const out: string[] = []
      let pos = 0
      for (const [i, span] of spans.entries()) {
        const value = values[i]
        if (!value) continue
        const restored = rows[i].display!(span.cell ? sanitizeTableCellTranslation(value) : value)
        const translated = span.cell ? restored.trim() : restored
        if (!translated) continue
        if (mode === 'dual') out.push(text.slice(pos, span.end), span.separator)
        else out.push(text.slice(pos, span.start))
        out.push(translated)
        pos = span.end
      }
      out.push(text.slice(pos))
      return { mime: 'text/markdown;charset=utf-8', extension, content: out.join('') }
    },
  }
}

export function markdownDocument(text: string, extension = 'md'): MarkdownDocumentModel {
  const gen = markdownDocumentSteps(text, extension)
  let step = gen.next()
  while (!step.done) step = gen.next()
  return step.value
}

export async function markdownDocumentAsync(
  text: string,
  extension = 'md',
  signal?: AbortSignal,
): Promise<MarkdownDocumentModel> {
  if (signal?.aborted) throw new Error('cancelled')
  const gen = markdownDocumentSteps(text, extension)
  let step = gen.next()
  while (!step.done) {
    await tick()
    if (signal?.aborted) throw new Error('cancelled')
    step = gen.next()
  }
  return step.value
}
