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
function protect(line: string) {
  const literals: string[] = []
  const source = line.replace(
    /⟦\d+⟧|`[^`]*`|!\[[^\]]*\]\([^)]*\)|\]\([^)]*\)|<[^>]+>|\{\\[^}]*\}/g,
    (value) => `⟦${literals.push(value) - 1}⟧`,
  )
  return {
    source,
    markers: literals,
    restore: (result: string) => result.replace(marker, (_, id) => literals[Number(id)] ?? ''),
  }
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
    rows.push({ source: masked.source, display: masked.restore, label, markers: masked.markers })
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
  } else {
    let fence = '',
      frontMatter = false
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
      } else if (extension === 'md' || extension === 'markdown') {
        if ((index === 0 || frontMatter) && /^---\s*$/.test(line)) {
          frontMatter = !frontMatter
          literal(line)
          continue
        }
        const token = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1]
        if (token && !frontMatter) {
          if (!fence) fence = token
          else if (token.startsWith(fence)) fence = ''
          literal(line)
          continue
        }
        if (fence || frontMatter || /^(?:    |\t| *\[[^\]]+\]:| *\|| *<!--)/.test(line)) {
          literal(line)
          continue
        }
        const prefix = line.match(/^(\s*(?:#{1,6} |[-+*] |\d+[.)] |> )?)/)?.[0] ?? ''
        const body = line.slice(prefix.length)
        const mask = protect(body)
        if (!hasWords(mask.source)) {
          literal(line)
          continue
        }
        const i = rows.length
        rows.push({ source: mask.source, display: mask.restore, markers: mask.markers })
        formatters.push((values, dual) => {
          const translated = values[i] && mask.restore(values[i])
          return translated
            ? dual
              ? line +
                '  ' +
                newline +
                prefix.replace(/(?:#{1,6} |[-+*] |\d+[.)] )$/, (match) => ' '.repeat(match.length)) +
                translated
              : prefix + translated
            : line
        })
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
