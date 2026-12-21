import { compact, hasWords, marker } from '../shared/text'
import { type DocumentModel, type Row, checkRows, outputRow } from './model'

export function decode(bytes: Uint8Array) {
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}
function scanCodeSpanEnd(s: string, start: number) {
  let ticks = 0
  while (start + ticks < s.length && s[start + ticks] === '`') ticks++
  let j = start + ticks
  while (j < s.length) {
    if (s[j] === '`') {
      let run = 0
      while (j + run < s.length && s[j + run] === '`') run++
      if (run === ticks) return j + run
      j += run
      continue
    }
    j++
  }
  return -1
}

function scanBalancedBrackets(s: string, openIdx: number) {
  let depth = 0
  for (let j = openIdx; j < s.length; j++) {
    if (s[j] === '\\' && j + 1 < s.length) {
      j++
      continue
    }
    if (s[j] === '`') {
      const codeEnd = scanCodeSpanEnd(s, j)
      if (codeEnd !== -1) {
        j = codeEnd - 1
        continue
      }
    }
    if (s[j] === '[') depth++
    else if (s[j] === ']') {
      depth--
      if (depth === 0) return j
    }
  }
  return -1
}

function scanBalancedParens(s: string, openIdx: number) {
  let depth = 0
  for (let j = openIdx; j < s.length; j++) {
    if (s[j] === '\\' && j + 1 < s.length) {
      j++
      continue
    }
    if (s[j] === '(') depth++
    else if (s[j] === ')') {
      depth--
      if (depth === 0) return j
    }
  }
  return -1
}

function protect(line: string) {
  const literals: string[] = []
  const mask = (value: string) => `⟦${literals.push(value) - 1}⟧`
  const scan = (input: string): string => {
    let out = ''
    for (let i = 0; i < input.length;) {
      const ch = input[i]
      if (ch === '⟦') {
        const m = /^⟦\d+⟧/.exec(input.slice(i))
        if (m) {
          out += mask(m[0])
          i += m[0].length
          continue
        }
      }
      if (ch === '`') {
        const end = scanCodeSpanEnd(input, i)
        if (end !== -1) {
          out += mask(input.slice(i, end))
          i = end
          continue
        }
      }
      if (ch === '!' && input[i + 1] === '[') {
        const closeBracket = scanBalancedBrackets(input, i + 1)
        if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
          const closeParen = scanBalancedParens(input, closeBracket + 1)
          if (closeParen !== -1) {
            out += mask(input.slice(i, closeParen + 1))
            i = closeParen + 1
            continue
          }
        }
      }
      if (ch === '[') {
        const closeBracket = scanBalancedBrackets(input, i)
        if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
          const closeParen = scanBalancedParens(input, closeBracket + 1)
          if (closeParen !== -1) {
            out += mask('[')
            out += scan(input.slice(i + 1, closeBracket))
            out += mask(input.slice(closeBracket, closeParen + 1))
            i = closeParen + 1
            continue
          }
        }
      }
      if (ch === '<') {
        const m = /^<[^>]+>/.exec(input.slice(i))
        if (m) {
          out += mask(m[0])
          i += m[0].length
          continue
        }
      }
      if (ch === '{' && input[i + 1] === '\\') {
        const m = /^\{\\[^}]*\}/.exec(input.slice(i))
        if (m) {
          out += mask(m[0])
          i += m[0].length
          continue
        }
      }
      out += ch
      i++
    }
    return out
  }
  const source = scan(line)
  return {
    source,
    restore: (result: string) => result.replace(marker, (_, id) => literals[Number(id)] ?? ''),
  }
}

type BlockPrefix = {
  full: string
  continuation: string
  quote: string
  isHeading: boolean
  isList: boolean
}

function parseBlockPrefix(line: string): BlockPrefix {
  let cursor = 0
  let continuation = ''
  let quote = ''
  let isHeading = false
  let isList = false
  while (cursor < line.length) {
    const rest = line.slice(cursor)
    const quoteMatch = /^ {0,3}> ?/.exec(rest)
    if (quoteMatch) {
      cursor += quoteMatch[0].length
      continuation += quoteMatch[0]
      quote += quoteMatch[0]
      continue
    }
    const listMatch = /^( *)([-+*]|\d+[.)]) +/.exec(rest)
    if (listMatch && (listMatch[1].length < 4 || isList)) {
      isList = true
      cursor += listMatch[0].length
      continuation += ' '.repeat(listMatch[0].length)
      const taskMatch = /^\[[ xX]\] +/.exec(line.slice(cursor))
      if (taskMatch) cursor += taskMatch[0].length
      continue
    }
    const headingMatch = /^ {0,3}#{1,6} +/.exec(rest)
    if (headingMatch) {
      isHeading = true
      cursor += headingMatch[0].length
      break
    }
    break
  }
  return { full: line.slice(0, cursor), continuation, quote, isHeading, isList }
}

function splitTableRow(line: string) {
  const parts: string[] = []
  let start = 0
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) {
      i++
      continue
    }
    if (line[i] === '`') {
      const end = scanCodeSpanEnd(line, i)
      if (end !== -1) {
        i = end - 1
        continue
      }
    }
    if (line[i] === '|') {
      parts.push(line.slice(start, i))
      start = i + 1
    }
  }
  parts.push(line.slice(start))
  return parts
}

function isTableDelimiter(line: string) {
  if (!line.includes('|')) return false
  const trimmed = line.trim()
  if (!trimmed) return false
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  const cells = stripped.split('|')
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell.trim()))
}

function isTableStart(lines: string[], index: number) {
  if (index + 1 >= lines.length) return false
  const header = lines[index]
  if (!header.trim() || !header.includes('|')) return false
  return isTableDelimiter(lines[index + 1])
}

function isThematicBreak(line: string) {
  return /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)
}

function isLinkRefDef(line: string) {
  return /^ {0,3}\[[^\]]+\]:/.test(line)
}

function fenceToken(line: string) {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line)
  return match?.[1] ?? ''
}

function isClosingFence(line: string, open: string) {
  const ch = open[0]
  const match = new RegExp(`^ {0,3}${ch === '`' ? '`' : '~'}{${open.length},}\\s*$`).exec(line)
  return !!match
}
const mime: Record<string, string> = {
  srt: 'application/x-subrip',
  vtt: 'text/vtt',
  md: 'text/markdown',
  ass: 'text/x-ssa',
}
export function plainDocument(text: string, extension: string): DocumentModel {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const rows: Row[] = []
  const formatters: Array<(values: string[], dual: boolean) => string> = []
  function literal(value: string) {
    formatters.push(() => value)
  }
  function segment(
    original: string,
    body: string,
    prefix = '',
    sep = newline,
    kind = 'text',
    label?: string,
  ) {
    const masked = protect(body)
    if (!hasWords(masked.source)) {
      literal(original)
      return
    }
    const i = rows.length
    rows.push({ source: masked.source, display: masked.restore, label })
    formatters.push((values, dual) => {
      if (!values[i]) return original
      let dst = masked.restore(values[i]).trim()
      if (['subtitle', 'ass', 'lrc'].includes(kind)) dst = dst.replace(/\r?\n/g, ' ')
      if (kind === 'subtitle') dst = dst.replace(/-->/g, '→')
      return outputRow(original, prefix + dst, dual ? 'dual' : 'only', sep)
    })
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (extension === 'srt' || extension === 'vtt') {
    const blocks = lines.join('\n').split(/(\n(?:[ \t]*\n)+|\n$)/)
    for (const block of blocks) {
      const raw = block.replaceAll('\n', newline)
      if (!block.trim() || /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(block)) {
        literal(raw)
        continue
      }
      const parts = block.split('\n')
      const timestamp = parts.findIndex((line) =>
        /^(?:\d+:)?\d\d:\d\d[.,]\d{1,3}\s+-->\s+(?:\d+:)?\d\d:\d\d[.,]\d{1,3}/.test(line.trim()),
      )
      if (timestamp < 0 || timestamp === parts.length - 1) {
        literal(raw)
        continue
      }
      literal(parts.slice(0, timestamp + 1).join(newline) + newline)
      const spoken = parts.slice(timestamp + 1)
      const label = parts[timestamp].trim().split(/\s+/).slice(0, 3).join(' ').replace('-->', '→')
      segment(spoken.join(newline), compact(spoken.join(' ')), '', newline, 'subtitle', label)
    }
  } else if (extension === 'md' || extension === 'markdown') {
    const emitTableRow = (line: string) => {
      const parts = splitTableRow(line)
      const hasLeadingPipe = parts.length > 1 && !parts[0].trim()
      const hasTrailingPipe = parts.length > 1 && !parts[parts.length - 1].trim()
      const startIdx = hasLeadingPipe ? 1 : 0
      const endIdx = hasTrailingPipe ? parts.length - 1 : parts.length
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) literal('|')
        const cell = parts[p]
        if (p < startIdx || p >= endIdx) {
          literal(cell)
          continue
        }
        const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(cell)!
        const [, lead, content, trail] = match
        if (!content) {
          literal(cell)
          continue
        }
        const masked = protect(content)
        if (!hasWords(masked.source)) {
          literal(cell)
          continue
        }
        const rowIdx = rows.length
        rows.push({ source: masked.source, display: masked.restore })
        formatters.push((values, dual) => {
          const translated = values[rowIdx]
          if (!translated) return cell
          const escaped = translated.replace(/\r?\n/g, ' ').replace(/(?<!\\)\|/g, '\\|')
          const safe = masked.restore(escaped).trim()
          if (!safe) return cell
          return dual ? lead + content + '<br>' + safe + trail : lead + safe + trail
        })
      }
    }

    let i = 0
    while (i < lines.length) {
      if (i > 0) literal(newline)
      const line = lines[i]

      if (i === 0 && /^---\s*$/.test(line)) {
        literal(line)
        i++
        while (i < lines.length) {
          literal(newline)
          literal(lines[i])
          const close = /^(?:---|\.\.\.)\s*$/.test(lines[i])
          i++
          if (close) break
        }
        continue
      }

      if (!line.trim()) {
        literal(line)
        i++
        continue
      }

      const commentStart = line.indexOf('<!--')
      if (commentStart !== -1 && !line.slice(0, commentStart).trim()) {
        literal(line)
        const closedOnSameLine = line.indexOf('-->', commentStart + 4) !== -1
        i++
        if (!closedOnSameLine) {
          while (i < lines.length) {
            literal(newline)
            literal(lines[i])
            const closed = lines[i].includes('-->')
            i++
            if (closed) break
          }
        }
        continue
      }

      const quoteLead = /^(?: {0,3}> ?)*/.exec(line)?.[0] ?? ''
      const openFence = fenceToken(line.slice(quoteLead.length))
      if (openFence) {
        literal(line)
        i++
        while (i < lines.length) {
          const next = lines[i]
          if (quoteLead && !next.startsWith(quoteLead.trimEnd())) break
          literal(newline)
          literal(next)
          const rest = quoteLead && next.startsWith(quoteLead) ? next.slice(quoteLead.length) : next
          const closed = isClosingFence(rest, openFence)
          i++
          if (closed) break
        }
        continue
      }

      if (/^(?:    |\t)/.test(line) || isThematicBreak(line) || isLinkRefDef(line)) {
        literal(line)
        i++
        continue
      }

      if (isTableStart(lines, i)) {
        emitTableRow(lines[i])
        literal(newline)
        literal(lines[i + 1])
        i += 2
        while (i < lines.length) {
          const rowLine = lines[i]
          if (
            !rowLine.trim() ||
            !rowLine.includes('|') ||
            /^(?:    |\t)/.test(rowLine) ||
            fenceToken(rowLine) ||
            /^ {0,3}#{1,6} +/.test(rowLine) ||
            /^ {0,3}>/.test(rowLine)
          ) {
            break
          }
          literal(newline)
          emitTableRow(rowLine)
          i++
        }
        continue
      }

      if (/^ *\|/.test(line)) {
        literal(line)
        i++
        continue
      }

      const prefix = parseBlockPrefix(line)
      const blockLines = [line]
      const bodies = [line.slice(prefix.full.length).trim()]
      i++

      if (!prefix.isHeading && !/(?:  |\\)$/.test(line)) {
        while (i < lines.length) {
          const next = lines[i]
          if (!next.trim()) break
          const nextComment = next.indexOf('<!--')
          if (nextComment !== -1 && !next.slice(0, nextComment).trim()) break
          const nextQuoteLead = /^(?: {0,3}> ?)*/.exec(next)?.[0] ?? ''
          if (fenceToken(next.slice(nextQuoteLead.length))) break
          if (isThematicBreak(next) || isLinkRefDef(next) || isTableStart(lines, i)) break
          if (/^ *\|/.test(next)) break

          if (prefix.quote) {
            if (nextQuoteLead.replace(/\s+/g, '') !== prefix.quote.replace(/\s+/g, '')) break
          } else {
            if (nextQuoteLead) break
            if (!prefix.isList && /^(?:    |\t)/.test(next)) break
          }

          const rest = next.slice(nextQuoteLead.length)
          if (!rest.trim()) break
          if (
            /^ {0,3}#{1,6} +/.test(rest) ||
            /^ {0,3}(?:[-+*]|\d+[.)]) +/.test(rest) ||
            /^ {0,3}>/.test(rest) ||
            isThematicBreak(rest)
          ) {
            break
          }

          blockLines.push(next)
          bodies.push(rest.trim())
          i++
          if (/(?:  |\\)$/.test(next)) break
        }
      }

      const original = blockLines.join(newline)
      const body = compact(bodies.join(' '))
      const mask = protect(body)
      if (!hasWords(mask.source)) {
        literal(original)
        continue
      }
      const rowIdx = rows.length
      rows.push({ source: mask.source, display: mask.restore })
      formatters.push((values, dual) => {
        const translated = values[rowIdx] && mask.restore(values[rowIdx]).trim()
        if (!translated) return original
        return dual
          ? original + '  ' + newline + prefix.continuation + translated
          : prefix.full + translated
      })
    }
  } else {
    for (const [index, line] of lines.entries()) {
      if (index) literal(newline)
      if (!line.trim()) {
        literal(line)
        continue
      }
      if (extension === 'ass' || extension === 'ssa') {
        const match = line.match(/^(Dialogue:\s*(?:[^,]*,){9})(.*)$/i)
        if (!match) {
          literal(line)
          continue
        }
        literal(match[1])
        const label = match[1]
          .split(',')
          .slice(1, 3)
          .map((v) => v.trim())
          .join(' → ')
        segment(match[2], match[2].replace(/\\[Nn]/g, ' '), '', '\\N', 'ass', label)
      } else if (extension === 'lrc') {
        const match = line.match(/^((?:\[\d+:\d+(?:[.:]\d+)?\])+)(.+)$/)
        if (!match) {
          literal(line)
          continue
        }
        literal(match[1])
        segment(match[2], match[2], '', ' / ', 'lrc', match[1])
      } else {
        const prefix = line.match(/^\s*/)?.[0] ?? ''
        segment(line, line.trim(), prefix)
      }
    }
  }
  checkRows(rows)
  return {
    rows,
    serialize(values, mode) {
      return {
        mime: (mime[extension] || 'text/plain') + ';charset=utf-8',
        extension,
        content: formatters.map((fn) => fn(values, mode === 'dual')).join(''),
      }
    },
  }
}
