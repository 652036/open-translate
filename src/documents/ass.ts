import type { Lang } from '../shared/languages'
import { hasWords, marker } from '../shared/text-utils'
import { eachLine } from './lines'
import {
  type DocumentModel,
  type Mode,
  type Output,
  type Row,
  MAX_ROW_CHARS,
  createRowLimiter,
  outputRow,
} from './model'

type EventFormat = {
  startIndex: number
  endIndex: number
  textIndex: number
  fieldCount: number
}

const DEFAULT_FORMAT: EventFormat = {
  startIndex: 1,
  endIndex: 2,
  textIndex: 9,
  fieldCount: 10,
}

// Non-repeatable layout and drawing tags stripped from the translated half in dual mode.
const DUAL_STRIP_TAG = /^\\(?:pos|move|org|an|a|fade?|i?clip|p|pbo)(?![A-Za-z])/i
// Karaoke timing tags stripped in both translation-only and dual modes.
const KARAOKE_TAG = /^\\k[fot]?(?![A-Za-z])/i
const DRAWING_MODE_TAG = /^\\p(\d*)(?![A-Za-z])/i

type MaskedToken =
  | { kind: 'literal'; raw: string }
  | { kind: 'drawing'; raw: string }
  | { kind: 'block'; only: string; dual: string }

/** Split the tag portion of an ASS override block (starting at the first `\`), respecting nested parentheses (e.g. `\t(...)`). */
function splitOverrideTags(tagSection: string): string[] {
  const tags: string[] = []
  let start = 0
  let parenDepth = 0
  for (let i = 1; i < tagSection.length; i++) {
    const ch = tagSection[i]
    if (ch === '(') {
      parenDepth++
    } else if (ch === ')') {
      if (parenDepth > 0) parenDepth--
    } else if (ch === '\\' && parenDepth === 0) {
      tags.push(tagSection.slice(start, i))
      start = i
    }
  }
  tags.push(tagSection.slice(start))
  return tags
}

function analyzeBraceBlock(
  raw: string,
  drawing: boolean,
): { only: string; dual: string; drawing: boolean; hasStyleOverride: boolean } {
  const inner = raw.slice(1, -1)
  if (!inner) return { only: '', dual: '', drawing, hasStyleOverride: false }
  const firstSlash = inner.indexOf('\\')
  if (firstSlash < 0) {
    // Pure inline comment: keep in translation-only mode, strip in bilingual mode.
    return { only: raw, dual: '', drawing, hasStyleOverride: false }
  }
  const commentPrefix = inner.slice(0, firstSlash)
  const tags = splitOverrideTags(inner.slice(firstSlash))
  let nextDrawing = drawing
  let hasStyleOverride = false
  const keptOnly: string[] = []
  const keptDual: string[] = []
  for (const tag of tags) {
    const pMatch = DRAWING_MODE_TAG.exec(tag)
    if (pMatch) {
      nextDrawing = pMatch[1].length > 0 && Number(pMatch[1]) > 0
    }
    if (KARAOKE_TAG.test(tag)) continue
    keptOnly.push(tag)
    if (!DUAL_STRIP_TAG.test(tag)) {
      keptDual.push(tag)
      hasStyleOverride = true
    }
  }
  const only =
    keptOnly.length > 0
      ? `{${commentPrefix}${keptOnly.join('')}}`
      : commentPrefix
        ? `{${commentPrefix}}`
        : ''
  const dual = keptDual.length > 0 ? `{${keptDual.join('')}}` : ''
  return { only, dual, drawing: nextDrawing, hasStyleOverride }
}

/** Collapse runs of horizontal spaces outside `{...}` override blocks. */
function collapseSpacesOutsideBraces(text: string): string {
  if (!text.includes('  ') && !text.includes('\t')) return text
  let out = ''
  const lastBrace = text.lastIndexOf('}')
  let i = 0
  while (i < text.length) {
    if (text[i] === '{' && i < lastBrace) {
      const close = text.indexOf('}', i + 1)
      if (close >= 0) {
        out += text.slice(i, close + 1)
        i = close + 1
        continue
      }
    }
    if (text[i] === ' ' || text[i] === '\t') {
      while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++
      out += ' '
      continue
    }
    out += text[i]
    i++
  }
  return out
}

/**
 * Tokenize an ASS/SSA dialogue text field:
 * - Strips karaoke timing tags (`\k`, `\K`, `\kf`, `\ko`, `\kt`) and omits empty brace blocks
 * - Masks remaining `{...}` brace blocks (override blocks and inline comments)
 * - Tracks whether the line contains non-comment, non-layout inline style overrides
 * - Tracks `\p<n>` vector drawing mode and masks drawing command spans
 * - Masks existing `⟦n⟧` literal markers
 * - Normalizes `\N`, `\n`, and `\h` escapes to clean spaces outside drawing spans
 */
export function protectAss(text: string) {
  const tokens: MaskedToken[] = []
  const mask = (token: MaskedToken) => `⟦${tokens.push(token) - 1}⟧`
  let source = ''
  let drawing = false
  let hasStyleOverrides = false
  const lastBrace = text.lastIndexOf('}')
  let i = 0

  while (i < text.length) {
    const ch = text[i]

    // Existing placeholder markers: ⟦123⟧
    if (ch === '⟦') {
      const existing = text.slice(i).match(/^⟦\d+⟧/)
      if (existing) {
        source += mask({ kind: 'literal', raw: existing[0] })
        i += existing[0].length
        continue
      }
    }

    // Brace block `{...}` (override tags or inline comment)
    if (ch === '{' && i < lastBrace) {
      const close = text.indexOf('}', i + 1)
      if (close >= 0) {
        const raw = text.slice(i, close + 1)
        const analyzed = analyzeBraceBlock(raw, drawing)
        drawing = analyzed.drawing
        if (analyzed.hasStyleOverride) hasStyleOverrides = true
        if (analyzed.only || analyzed.dual) {
          source += mask({ kind: 'block', only: analyzed.only, dual: analyzed.dual })
        }
        i = close + 1
        continue
      }
    }

    // Vector drawing commands between `\p<n>` (n > 0) and `\p0` (or end of line)
    if (drawing) {
      const nextBrace = i < lastBrace ? text.indexOf('{', i + 1) : -1
      const end = nextBrace >= 0 ? nextBrace : text.length
      source += mask({ kind: 'drawing', raw: text.slice(i, end) })
      i = end
      continue
    }

    // ASS line break / hard space escapes: \N, \n, \h
    if (ch === '\\' && i + 1 < text.length) {
      const next = text[i + 1]
      if (next === 'N' || next === 'n' || next === 'h') {
        if (!source.endsWith(' ')) source += ' '
        i += 2
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++
        continue
      }
    }

    source += ch
    i++
  }

  const display = (value: string) =>
    value
      .replace(marker, (_, id) => {
        const token = tokens[Number(id)]
        return token?.kind === 'literal' ? token.raw : ''
      })
      .replace(/[ \t]{2,}/g, ' ')
      .trim()

  // Only protected tokens from the original subtitle may introduce ASS instructions.
  const escapeText = (value: string) =>
    value
      .replace(/\r\n?|\n/g, ' ')
      .replace(/\{/g, '｛')
      .replace(/\}/g, '｝')
      .replace(/\\/g, '＼')

  const restoreOnly = (value: string) =>
    escapeText(value)
      .replace(marker, (_, id) => {
        const token = tokens[Number(id)]
        if (!token) return ''
        return token.kind === 'block' ? token.only : token.raw
      })
      .trim()

  const restoreDual = (value: string) => {
    const restored = escapeText(value).replace(marker, (_, id) => {
      const token = tokens[Number(id)]
      if (!token) return ''
      if (token.kind === 'literal') return token.raw
      if (token.kind === 'block') return token.dual
      return ''
    })
    return collapseSpacesOutsideBraces(restored).trim()
  }

  return { source, hasStyleOverrides, display, restoreOnly, restoreDual }
}

function parseEventFormat(line: string): EventFormat | null {
  const match = /^\s*Format\s*:(.*)$/i.exec(line)
  if (!match) return null
  const fields = match[1].split(',').map((f) => f.trim().toLowerCase())
  return {
    startIndex: fields.indexOf('start'),
    endIndex: fields.indexOf('end'),
    textIndex: fields.indexOf('text'),
    fieldCount: fields.length,
  }
}

function parseDialogueLine(
  line: string,
  format: EventFormat,
): { textStart: number; textEnd: number; label?: string } | null {
  // Only the final field may contain commas. Leave ambiguous custom formats untouched.
  if (format.textIndex < 0 || format.textIndex !== format.fieldCount - 1) return null
  const prefixMatch = /^\s*Dialogue\s*:\s*/i.exec(line)
  if (!prefixMatch) return null
  let textStart = prefixMatch[0].length
  const fields: string[] = []
  for (let i = 0; i < format.textIndex; i++) {
    const comma = line.indexOf(',', textStart)
    if (comma < 0) return null
    fields.push(line.slice(textStart, comma))
    textStart = comma + 1
  }
  const textEnd = line.length
  const startVal = format.startIndex >= 0 ? fields[format.startIndex]?.trim() : ''
  const endVal = format.endIndex >= 0 ? fields[format.endIndex]?.trim() : ''
  const label = startVal && endVal ? `${startVal} → ${endVal}` : undefined

  return { textStart, textEnd, label }
}

type AssSpan = {
  start: number
  end: number
  row: number
  hasStyleOverrides: boolean
  restoreOnly: (value: string) => string
  restoreDual: (value: string) => string
}

type AssModel = Omit<DocumentModel, 'serialize'> & {
  serialize: (values: string[], mode: Mode, lang: Lang) => Output
}

export function* assDocumentSteps(text: string, extension = 'ass'): Generator<void, AssModel, void> {
  const rows: Row[] = []
  const spans: AssSpan[] = []
  const limit = createRowLimiter()

  let section = ''
  let format: EventFormat = DEFAULT_FORMAT

  let lines = 0
  let chars = 0
  for (const { index, text: line, start } of eachLine(text)) {
    if (line.length > MAX_ROW_CHARS * 4) throw new Error('large')
    lines++
    chars += line.length + 1
    if (lines >= 4096 || chars >= 256 * 1024) {
      lines = chars = 0
      yield
    }
    const bom = index === 0 && line.charCodeAt(0) === 0xfeff ? 1 : 0
    const candidate = bom ? line.slice(1) : line
    const trimmed = candidate.trim()
    if (!trimmed || trimmed.startsWith(';')) continue

    const sectionMatch = /^\[([^\]]+)\]$/.exec(trimmed)
    if (sectionMatch) {
      section = sectionMatch[1].trim().toLowerCase()
      if (section === 'events') format = DEFAULT_FORMAT
      continue
    }

    if (section === 'events') {
      const parsedFormat = parseEventFormat(candidate)
      if (parsedFormat) {
        format = parsedFormat
        continue
      }
    }

    if (section !== '' && section !== 'events') continue

    const dialogue = parseDialogueLine(candidate, format)
    if (!dialogue) continue

    const rawText = candidate.slice(dialogue.textStart, dialogue.textEnd)
    const masked = protectAss(rawText)
    if (!hasWords(masked.source)) continue

    limit.add(masked.source)
    const row = rows.length
    rows.push({ source: masked.source, display: masked.display, label: dialogue.label })
    spans.push({
      start: start + bom + dialogue.textStart,
      end: start + bom + dialogue.textEnd,
      row,
      hasStyleOverrides: masked.hasStyleOverrides,
      restoreOnly: masked.restoreOnly,
      restoreDual: masked.restoreDual,
    })
  }

  limit.finish()

  return {
    rows,
    serialize(values, mode) {
      const dual = mode === 'dual'
      const out: string[] = []
      let cursor = 0
      for (const span of spans) {
        const value = values[span.row]
        if (!value) continue
        const dst = dual ? span.restoreDual(value) : span.restoreOnly(value)
        const original = text.slice(span.start, span.end)
        const separator = span.hasStyleOverrides ? '\\N{\\r}' : '\\N'
        const replacement = outputRow(original, dst, dual ? 'dual' : 'only', separator)
        if (span.start > cursor) out.push(text.slice(cursor, span.start))
        out.push(replacement)
        cursor = span.end
      }
      if (cursor < text.length) out.push(text.slice(cursor))
      return {
        mime: 'text/x-ssa;charset=utf-8',
        extension,
        content: out.join(''),
      }
    },
  }
}

export function assDocument(text: string, extension = 'ass'): AssModel {
  const steps = assDocumentSteps(text, extension)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}
