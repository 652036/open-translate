import type { Lang } from '../shared/languages'
import { hasWords, marker } from '../shared/text'
import { type DocumentModel, type Mode, type Output, type Row, createRowLimiter } from './model'

type LineEntry = {
  index: number
  text: string
  eol: string
}

function* eachLineWithEol(text: string): Generator<LineEntry> {
  let pos = 0
  let index = 0
  let nextLf = text.indexOf('\n', 0)
  let nextCr = text.indexOf('\r', 0)
  while (true) {
    if (nextLf >= 0 && nextLf < pos) nextLf = text.indexOf('\n', pos)
    if (nextCr >= 0 && nextCr < pos) nextCr = text.indexOf('\r', pos)
    const end = nextLf < 0 ? nextCr : nextCr < 0 ? nextLf : Math.min(nextLf, nextCr)
    if (end < 0) {
      yield { index, text: text.slice(pos), eol: '' }
      return
    }
    const isCrlf = text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10
    const eol = isCrlf ? '\r\n' : text[end]
    yield { index: index++, text: text.slice(pos, end), eol }
    pos = end + eol.length
  }
}

class LineStream {
  private readonly iter: Generator<LineEntry>
  private buffered: IteratorResult<LineEntry> | null = null

  constructor(text: string) {
    this.iter = eachLineWithEol(text)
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

/** Find the end index (exclusive) of a CommonMark code span starting at `start`, or -1 if unclosed. */
function scanCodeSpan(text: string, start: number): number {
  let tickEnd = start
  while (tickEnd < text.length && text.charCodeAt(tickEnd) === 96) tickEnd++
  const tickLen = tickEnd - start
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
  const autolinkMatch = text
    .slice(start)
    .match(/^(?:<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>|<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>)/)
  if (autolinkMatch) return start + autolinkMatch[0].length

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

/**
 * Find the end index (exclusive) of an inline link/image destination `](...)` starting at `start` (`]`),
 * supporting balanced parentheses, angle-bracketed destinations, and optional titles.
 */
function scanInlineDestination(text: string, start: number): number {
  let j = start + 2 // skip `](`
  while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++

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
    if (parenDepth !== 0) return -1
  }

  // Optional whitespace + optional title before closing `)`
  while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++
  if (j < text.length && (text[j] === '"' || text[j] === "'" || text[j] === '(')) {
    const closeDelim = text[j] === '(' ? ')' : text[j]
    j++
    let closedTitle = false
    while (j < text.length) {
      const ch = text[j]
      if (ch === '\\' && j + 1 < text.length) {
        j += 2
        continue
      }
      if (ch === closeDelim) {
        j++
        closedTitle = true
        break
      }
      j++
    }
    if (!closedTitle) return -1
    while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++
  }

  return j < text.length && text[j] === ')' ? j + 1 : -1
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
  const literals: string[] = []
  const mask = (value: string) => `⟦${literals.push(value) - 1}⟧`
  let source = ''
  let i = 0

  while (i < text.length) {
    const ch = text[i]

    // Existing placeholder markers: ⟦123⟧
    if (ch === '⟦') {
      const existing = text.slice(i).match(/^⟦\d+⟧/)
      if (existing) {
        source += mask(existing[0])
        i += existing[0].length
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
      const end = scanCodeSpan(text, i)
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
        const end = scanInlineDestination(text, i)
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
  leadPrefix: string
  trailSuffix: string
  cells: string[]
}

/**
 * Split a candidate GFM table row into cells, respecting backslash-escaped pipes (`\|`)
 * and single/multi-backtick inline code spans. Returns null if the line has no unescaped pipe.
 */
function parseTableRow(line: string): ParsedTableRow | null {
  const pipes: number[] = []
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\' && i + 1 < line.length) {
      i += 2
      continue
    }
    if (ch === '`') {
      const end = scanCodeSpan(line, i)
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
  let leadPrefix = ''
  let trailSuffix = ''
  let contentStart = 0
  let contentEnd = line.length

  if (pipes[0] === firstNonSpace) {
    leadPrefix = line.slice(0, firstNonSpace + 1)
    contentStart = firstNonSpace + 1
    pipeStart = 1
  }
  if (pipeEnd > pipeStart && pipes[pipeEnd - 1] === lastNonSpace) {
    trailSuffix = line.slice(lastNonSpace)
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

  return { leadPrefix, trailSuffix, cells }
}

function isDelimiterRow(parsed: ParsedTableRow | null): parsed is ParsedTableRow {
  return (
    parsed !== null &&
    parsed.cells.length > 0 &&
    parsed.cells.every((cell) => /^:?-{1,}:?$/.test(cell.trim()))
  )
}

function matchOpeningFence(line: string): { char: '`' | '~'; len: number } | null {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
  if (!match) return null
  const fence = match[1]
  const info = match[2]
  // CommonMark: backtick fence info string cannot contain backticks
  if (fence[0] === '`' && info.includes('`')) return null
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

export function markdownDocument(
  text: string,
  extension = 'md',
): Omit<DocumentModel, 'serialize'> & {
  serialize: (values: string[], mode: Mode, lang: Lang) => Output
} {
  const docNewline = text.includes('\r\n') ? '\r\n' : '\n'
  const rows: Row[] = []
  const limit = createRowLimiter()
  const formatters: Array<(values: string[], dual: boolean) => string> = []

  const literal = (value: string) => {
    formatters.push(() => value)
  }

  function addTableRow(parsed: ParsedTableRow, eol: string) {
    const cellFormatters: Array<(values: string[], dual: boolean) => string> = []
    for (const rawCell of parsed.cells) {
      const leadLen = rawCell.length - rawCell.trimStart().length
      const trailLen = rawCell.length - rawCell.trimEnd().length
      const inner = rawCell.trim()
      if (!inner) {
        cellFormatters.push(() => rawCell)
        continue
      }
      const lead = rawCell.slice(0, leadLen)
      const trail = trailLen ? rawCell.slice(rawCell.length - trailLen) : ''
      const mask = protectMarkdown(inner, true)
      if (!hasWords(mask.source)) {
        cellFormatters.push(() => rawCell)
        continue
      }
      limit.add(mask.source)
      const rowIndex = rows.length
      rows.push({ source: mask.source, display: mask.restore })
      cellFormatters.push((values, dual) => {
        const value = values[rowIndex]
        if (!value) return rawCell
        const translated = mask.restore(sanitizeTableCellTranslation(value)).trim()
        if (!translated) return rawCell
        return dual ? `${lead}${inner}<br>${translated}${trail}` : `${lead}${translated}${trail}`
      })
    }
    formatters.push((values, dual) => {
      const rendered = cellFormatters.map((fn) => fn(values, dual)).join('|')
      return parsed.leadPrefix + rendered + parsed.trailSuffix + eol
    })
  }

  const stream = new LineStream(text)
  let inFrontMatter = false
  let fence: { char: '`' | '~'; len: number } | null = null
  let inHtmlComment = false

  while (true) {
    const entry = stream.next()
    if (!entry) break
    const { index, text: line, eol } = entry

    // YAML front matter
    if (index === 0 && /^---[ \t]*$/.test(line)) {
      inFrontMatter = true
      literal(line + eol)
      continue
    }
    if (inFrontMatter) {
      if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) inFrontMatter = false
      literal(line + eol)
      continue
    }

    // Fenced code blocks
    if (fence) {
      if (isClosingFence(line, fence)) fence = null
      literal(line + eol)
      continue
    }
    const openingFence = matchOpeningFence(line)
    if (openingFence) {
      fence = openingFence
      literal(line + eol)
      continue
    }

    // Multi-line or single-line HTML comments
    if (inHtmlComment) {
      if (line.includes('-->')) inHtmlComment = false
      literal(line + eol)
      continue
    }
    if (/^ {0,3}<!--/.test(line)) {
      if (!line.includes('-->')) inHtmlComment = true
      literal(line + eol)
      continue
    }

    // Blank lines, indented code blocks, and link reference definitions
    if (!line.trim() || isIndentedCode(line) || isLinkRefDef(line)) {
      literal(line + eol)
      continue
    }

    // GFM table detection: candidate header row paired with valid delimiter row on next line
    if (!isBlockStarter(line)) {
      const nextEntry = stream.peek()
      if (nextEntry && !isIndentedCode(nextEntry.text)) {
        const headerRow = parseTableRow(line)
        const delimRow = headerRow ? parseTableRow(nextEntry.text) : null
        if (headerRow && isDelimiterRow(delimRow) && headerRow.cells.length === delimRow.cells.length) {
          addTableRow(headerRow, eol)
          const consumedDelim = stream.next()!
          literal(consumedDelim.text + consumedDelim.eol)

          // Consume table body rows
          while (true) {
            const bodyPeek = stream.peek()
            if (!bodyPeek || isBlockStarter(bodyPeek.text)) break
            const parsedBody = parseTableRow(bodyPeek.text)
            if (!parsedBody) break
            const bodyEntry = stream.next()!
            addTableRow(parsedBody, bodyEntry.eol)
          }
          continue
        }
      }
    }

    // ATX headings (# through ######, optionally inside blockquotes)
    const headingMatch = line.match(/^( {0,3}(?:>[ \t]?)*#{1,6}[ \t]+)(.*?)([ \t]+#+[ \t]*)?$/)
    if (headingMatch) {
      const prefix = headingMatch[1]
      const body = headingMatch[2]
      const suffix = headingMatch[3] ?? ''
      const mask = protectMarkdown(body)
      if (!hasWords(mask.source)) {
        literal(line + eol)
        continue
      }
      limit.add(mask.source)
      const rowIndex = rows.length
      rows.push({ source: mask.source, display: mask.restore })
      const lineSep = eol || docNewline
      formatters.push((values, dual) => {
        const value = values[rowIndex]
        const translated = value && mask.restore(value)
        if (!translated) return line + eol
        return dual
          ? line + lineSep + prefix + translated + suffix + eol
          : prefix + translated + suffix + eol
      })
      continue
    }

    // Regular lines (paragraphs, blockquotes, list items, task lists)
    const prefixMatch = line.match(/^([ \t]*(?:>[ \t]?)*)((?:[-+*] |\d+[.)] )(?:\[[ xX]\] )?)?/)
    const quoteAndIndent = prefixMatch?.[1] ?? ''
    const listMarker = prefixMatch?.[2] ?? ''
    const prefix = quoteAndIndent + listMarker
    const body = line.slice(prefix.length)
    const mask = protectMarkdown(body)
    if (!hasWords(mask.source)) {
      literal(line + eol)
      continue
    }
    limit.add(mask.source)
    const rowIndex = rows.length
    rows.push({ source: mask.source, display: mask.restore })
    const lineSep = eol || docNewline
    const dualPrefix = listMarker ? quoteAndIndent + ' '.repeat(listMarker.length) : quoteAndIndent
    formatters.push((values, dual) => {
      const value = values[rowIndex]
      const translated = value && mask.restore(value)
      if (!translated) return line + eol
      return dual ? line + '  ' + lineSep + dualPrefix + translated + eol : prefix + translated + eol
    })
  }

  limit.finish()
  return {
    rows,
    serialize(values, mode) {
      return {
        mime: 'text/markdown;charset=utf-8',
        extension,
        content: formatters.map((fn) => fn(values, mode === 'dual')).join(''),
      }
    },
  }
}
