import type { Lang } from '../shared/languages'
import { compact, hasWords, marker } from '../shared/text'
import {
  type DocumentModel,
  type Mode,
  type Output,
  type Row,
  createRowLimiter,
  outputRow,
} from './model'

function* eachLine(text: string): Generator<[number, string, number, number]> {
  let pos = 0
  let index = 0
  let nextLf = text.indexOf('\n', 0)
  let nextCr = text.indexOf('\r', 0)
  while (true) {
    if (nextLf >= 0 && nextLf < pos) nextLf = text.indexOf('\n', pos)
    if (nextCr >= 0 && nextCr < pos) nextCr = text.indexOf('\r', pos)
    const end = nextLf < 0 ? nextCr : nextCr < 0 ? nextLf : Math.min(nextLf, nextCr)
    if (end < 0) {
      yield [index, text.slice(pos), pos, text.length]
      return
    }
    yield [index++, text.slice(pos, end), pos, end]
    pos = text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10 ? end + 2 : end + 1
  }
}

function isHorizontalBlank(text: string, start: number, end: number) {
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i)
    if (code !== 32 && code !== 9) return false
  }
  return true
}

const cueTimestamp = /^((?:\d+:)?\d\d:\d\d[.,]\d{1,3})\s+-->\s+((?:\d+:)?\d\d:\d\d[.,]\d{1,3}\S*)/
const vttIgnoredBlock = /^(?:NOTE|STYLE|REGION)(?:\s|$)/

type SpanKind = 'text' | 'subtitle' | 'ass' | 'lrc' | 'markdown'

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
  md: 'text/markdown',
  ass: 'text/x-ssa',
}
export function plainDocument(
  text: string,
  extension: string,
): Omit<DocumentModel, 'serialize'> & {
  serialize: (values: string[], mode: Mode, lang: Lang) => Output
} {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const rows: Row[] = []
  const spans: Span[] = []
  const limit = createRowLimiter()
  function segment(
    start: number,
    end: number,
    body: string,
    prefix = '',
    sep = newline,
    kind: SpanKind = 'text',
    label?: string,
  ) {
    const masked = protect(body)
    if (!hasWords(masked.source)) return
    limit.add(masked.source)
    const row = rows.length
    rows.push({ source: masked.source, display: masked.restore, label })
    spans.push({ start, end, row, prefix, sep, kind })
  }
  if (extension === 'srt' || extension === 'vtt') {
    let inBlock = false
    let skipBlock = false
    let timestampFound = false
    let label = ''
    let spokenStart = -1
    let spokenEnd = -1
    const spoken: string[] = []
    const flushBlock = () => {
      if (inBlock && !skipBlock && timestampFound && spokenStart >= 0) {
        const joined = spoken.length === 1 ? spoken[0] : spoken.join(' ')
        segment(spokenStart, spokenEnd, compact(joined), '', newline, 'subtitle', label)
      }
      inBlock = false
      skipBlock = false
      timestampFound = false
      label = ''
      spokenStart = -1
      spokenEnd = -1
      spoken.length = 0
    }
    for (const [, line, start, end] of eachLine(text)) {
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
        if (line.includes('-->')) {
          const match = cueTimestamp.exec(line.trim())
          if (match) {
            timestampFound = true
            label = match[1] + ' → ' + match[2]
          }
        }
        continue
      }
      if (spokenStart < 0) spokenStart = start
      spokenEnd = end
      spoken.push(line)
    }
    if (inBlock) flushBlock()
  } else {
    let fence = '',
      frontMatter = false
    for (const [index, line, start, end] of eachLine(text)) {
      if (!line.trim()) continue
      if (extension === 'ass' || extension === 'ssa') {
        const match = line.match(/^(Dialogue:\s*(?:[^,]*,){9})(.*)$/i)
        if (!match) continue
        const label = match[1]
          .split(',')
          .slice(1, 3)
          .map((v) => v.trim())
          .join(' → ')
        segment(start + match[1].length, end, match[2].replace(/\\[Nn]/g, ' '), '', '\\N', 'ass', label)
      } else if (extension === 'lrc') {
        const match = line.match(/^((?:\[\d+:\d+(?:[.:]\d+)?\])+)(.+)$/)
        if (!match) continue
        segment(start + match[1].length, end, match[2], '', ' / ', 'lrc', match[1])
      } else if (extension === 'md' || extension === 'markdown') {
        if ((index === 0 || frontMatter) && /^---\s*$/.test(line)) {
          frontMatter = !frontMatter
          continue
        }
        const token = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1]
        if (token && !frontMatter) {
          if (!fence) fence = token
          else if (token.startsWith(fence)) fence = ''
          continue
        }
        if (fence || frontMatter || /^(?:    |\t| *\[[^\]]+\]:| *\|| *<!--)/.test(line)) continue
        const prefix = line.match(/^(\s*(?:#{1,6} |[-+*] |\d+[.)] |> )?)/)?.[0] ?? ''
        const body = line.slice(prefix.length)
        segment(start, end, body, prefix, newline, 'markdown')
      } else {
        const prefix = line.match(/^\s*/)?.[0] ?? ''
        segment(start, end, line.trim(), prefix)
      }
    }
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
        const restore = rows[span.row].display!
        let replacement: string
        if (span.kind === 'markdown') {
          const translated = restore(value)
          if (!translated) continue
          if (dual) {
            const original = text.slice(span.start, span.end)
            replacement =
              original +
              '  ' +
              newline +
              span.prefix.replace(/(?:#{1,6} |[-+*] |\d+[.)] )$/, (match) => ' '.repeat(match.length)) +
              translated
          } else {
            replacement = span.prefix + translated
          }
        } else {
          let dst = restore(value).trim()
          if (span.kind === 'subtitle' || span.kind === 'ass' || span.kind === 'lrc')
            dst = dst.replace(/\r?\n/g, ' ')
          if (span.kind === 'subtitle') dst = dst.replace(/-->/g, '→')
          const original = text.slice(span.start, span.end)
          replacement = outputRow(original, span.prefix + dst, dual ? 'dual' : 'only', span.sep)
        }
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
