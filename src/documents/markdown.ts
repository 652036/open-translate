import type { Lang } from '../shared/languages'
import { hasWords, marker, stripMarkers } from '../shared/text'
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

/** Find the end index (exclusive) of an HTML comment, autolink, or HTML tag starting at `start`, or -1. */
function scanHtmlOrAutolink(text: string, start: number): number {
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
    if (ch === '>') return i + 1
  }
  return -1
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

type InlineScanState = {
  lastCloseParen?: number
  parenRun?: ParenRunCache
  titleClose?: Record<string, TitleDelimCache>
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
  if (state && normalStart >= 0 && j - normalStart > 32) {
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
  if (!/[⟦`<\\\]]/u.test(text)) return { source: text, restore: stripMarkers }
  const literals: string[] = []
  const mask = (value: string) => `⟦${literals.push(value) - 1}⟧`
  let backtickIndex: BacktickIndex | undefined
  const scanState: InlineScanState = {}
  let source = ''
  let i = 0

  while (i < text.length) {
    const ch = text[i]

    // Existing placeholder markers: ⟦123⟧
    if (ch === '⟦') {
      EXISTING_MARKER_RE.lastIndex = i
      const existing = EXISTING_MARKER_RE.exec(text)
      if (existing) {
        source += mask(existing[0])
        i = EXISTING_MARKER_RE.lastIndex
        continue
      }
    }

    // Backslash escapes: prevent escaped punctuation from opening a construct
    if (ch === '\\' && i + 1 < text.length && ASCII_PUNCT.test(text[i + 1])) {
      const pair = text.slice(i, i + 2)
      source += inTableCell && text[i + 1] === '|' ? mask(pair) : pair
      i += 2
      continue
    }

    // Multi-backtick inline code spans
    if (ch === '`') {
      backtickIndex ??= buildBacktickIndex(text, i)
      const end = scanCodeSpan(text, i, backtickIndex)
      if (end > 0) {
        source += mask(text.slice(i, end))
        i = end
        continue
      }
      // Unclosed backtick run: emit entire run verbatim so we don't re-scan inner ticks
      let runEnd = i
      while (runEnd < text.length && text.charCodeAt(runEnd) === 96) runEnd++
      source += text.slice(i, runEnd)
      i = runEnd
      continue
    }

    // HTML comments, autolinks, and HTML tags
    if (ch === '<') {
      const end = scanHtmlOrAutolink(text, i)
      if (end > 0) {
        source += mask(text.slice(i, end))
        i = end
        continue
      }
    }

    // Inline link/image destinations `](...)` and reference identifiers `][id]` / `][]`
    if (ch === ']') {
      if (text[i + 1] === '(') {
        const end = scanInlineDestination(text, i, scanState)
        if (end > 0) {
          source += mask(text.slice(i, end))
          i = end
          continue
        }
      } else if (text[i + 1] === '[') {
        const end = scanReferenceLabel(text, i)
        if (end > 0) {
          source += mask(text.slice(i, end))
          i = end
          continue
        }
      }
    }

    source += ch
    i++
  }

  return {
    source,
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

function matchOpeningFence(line: string): { char: '`' | '~'; len: number } | null {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})/)
  if (!match) return null
  const fence = match[1]
  // CommonMark: backtick fence info string cannot contain backticks
  if (fence[0] === '`' && line.indexOf('`', match[0].length) >= 0) return null
  return { char: fence[0] as '`' | '~', len: fence.length }
}

function isClosingFence(line: string, fence: { char: '`' | '~'; len: number }): boolean {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
  return !!match && match[1][0] === fence.char && match[1].length >= fence.len
}

function isIndentedCode(line: string): boolean {
  return /^(?:    |\t)/.test(line)
}

function isLinkRefDef(line: string): boolean {
  return /^ {0,3}\[(?:[^\]\\]|\\.)+\]:/.test(line)
}

function isAtxHeading(line: string): boolean {
  return /^ {0,3}(?:>[ \t]?)*#{1,6}(?:[ \t]|$)/.test(line)
}

function isBlockStarter(line: string): boolean {
  return (
    !line.trim() ||
    isIndentedCode(line) ||
    matchOpeningFence(line) !== null ||
    /^ {0,3}<!--/.test(line) ||
    isLinkRefDef(line) ||
    isAtxHeading(line) ||
    /^ {0,3}>/.test(line) ||
    /^ {0,3}(?:[-+*] |\d+[.)] )/.test(line) ||
    /^ {0,3}(?:[-*_][ \t]*){3,}$/.test(line)
  )
}

function sanitizeTableCellTranslation(raw: string): string {
  // Escape any unescaped `|` introduced by translation (placeholders `⟦n⟧` are still intact so code spans are untouched)
  return raw
    .replace(/(\\*)(\|)/g, (_, slashes: string, pipe: string) =>
      slashes.length % 2 === 0 ? slashes + '\\' + pipe : slashes + pipe,
    )
    .replace(/\r?\n/g, '<br>')
}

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
  function add(start: number, body: string, separator: string, cell = false) {
    if (!body) return
    const mask = protectMarkdown(body, cell)
    if (!hasWords(mask.source)) return
    limit.add(mask.source)
    spans.push({ start, end: start + body.length, separator, cell })
    rows.push({ source: mask.source, display: mask.restore })
  }
  function addTableRow(parsed: ParsedTableRow, start: number) {
    let pos = start + parsed.offset
    for (const cell of parsed.cells) {
      const lead = cell.length - cell.trimStart().length
      add(pos + lead, cell.trim(), '<br>', true)
      pos += cell.length + 1
    }
  }

  const stream = new LineStream(text)
  let inFrontMatter = false
  let fence: ReturnType<typeof matchOpeningFence> = null
  let inHtmlComment = false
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
    if (fence) {
      if (isClosingFence(line, fence)) fence = null
      continue
    }
    if (inHtmlComment) {
      if (line.includes('-->')) inHtmlComment = false
      continue
    }
    if (!line.trim() || isIndentedCode(line)) continue
    fence = matchOpeningFence(line)
    if (fence) continue
    // A comment can start after prose. Omit the entire line when it carries
    // the start of an unfinished comment so its contents never leave the device.
    if (line.lastIndexOf('<!--') > line.lastIndexOf('-->')) {
      inHtmlComment = true
      continue
    }
    if (/^ {0,3}<!--/.test(line) || isLinkRefDef(line)) continue
    if (line.length > MAX_ROW_CHARS) throw new Error('large')

    if (line.includes('|') && !isBlockStarter(line)) {
      const next = stream.peek()
      const divider = next && !isIndentedCode(next.text) ? parseTableRow(next.text) : null
      if (isDelimiterRow(divider)) {
        const header = parseTableRow(line)
        if (header && header.cells.length === divider.cells.length) {
          addTableRow(header, start)
          stream.next()
          while (true) {
            const body = stream.peek()
            if (!body || isBlockStarter(body.text) || body.text.includes('<!--')) break
            const parsed = parseTableRow(body.text)
            if (!parsed) break
            stream.next()
            addTableRow(parsed, body.start)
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

    // The original prefix and suffix lie outside the span. Insert a second
    // heading of equal depth instead of indenting a translated code block.
    const heading = line.match(/^( {0,3}(?:>[ \t]?)*#{1,6}[ \t]+)(.*?)([ \t]+#+[ \t]*)?$/)
    const lineSep = eol || docNewline
    if (heading) {
      const [, prefix, body, suffix = ''] = heading
      add(start + prefix.length, body, suffix + lineSep + prefix)
      continue
    }
    const prefix = line.match(/^([ \t]*(?:>[ \t]?)*)((?:[-+*] |\d+[.)] )(?:\[[ xX]\] )?)?/)
    const quote = prefix?.[1] ?? ''
    const list = prefix?.[2] ?? ''
    const offset = quote.length + list.length
    add(start + offset, line.slice(offset), '  ' + lineSep + quote + ' '.repeat(list.length))
  }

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
