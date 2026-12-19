import type { Lang } from './languages'
import type { Term } from './settings'
export type TranslateFn = (text: string) => Promise<string>
export const marker = /⟦\s*(\d+)\s*⟧/gu
export function stripMarkers(text: string) {
  return text.replace(marker, '')
}
export function hasWords(text: string) {
  return /\p{L}/u.test(stripMarkers(text))
}
export function compact(text: string) {
  return text.replace(/\s+/gu, ' ').trim()
}

const utf8 = new TextEncoder()
/** Split by UTF-8 payload size. Prefer paragraph then sentence boundaries and keep tokens atomic. */
export function chunks(text: string, limit: number): string[] {
  if (limit < 32) throw new RangeError('Chunk limit too small')
  if (utf8.encode(text).length <= limit) return [text]
  const output: string[] = []
  let buffer = '',
    bytes = 0,
    space = 0,
    sentence = 0
  for (const [part] of text.matchAll(/⟦\d{1,12}⟧|./gsu)) {
    const size = utf8.encode(part).length
    if (size + bytes > limit) {
      const cut =
        sentence > buffer.length * 0.42 ? sentence : space > buffer.length * 0.42 ? space : buffer.length
      output.push(buffer.slice(0, cut))
      buffer = buffer.slice(cut)
      bytes = utf8.encode(buffer).length
      sentence = Math.max(0, sentence - cut)
      space = Math.max(0, space - cut)
    }
    buffer += part
    bytes += size
    if (/\s/u.test(part)) space = buffer.length
    if (/[。！？!?；;\n]/u.test(part) || /\.\s$/.test(buffer)) sentence = buffer.length
  }
  if (buffer) output.push(buffer)
  return output
}

function escapeLiteral(input: string) {
  return input.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
}
export function maskTerms(text: string, glossary: Term[], target: Lang) {
  const terms = new Map<string, string>()
  for (const term of glossary) {
    if (term.target && term.target !== target) continue
    const key = term.from.toLowerCase()
    if (!terms.has(key) || term.target) terms.set(key, term.to)
  }
  let counter = 0
  const values = new Map<string, string>()
  const alternatives = [...terms.keys()]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((key) => {
      const start = /^[a-z0-9_]/i.test(key) ? '(?<![a-z0-9_])' : ''
      const end = /[a-z0-9_]$/i.test(key) ? '(?![a-z0-9_])' : ''
      return start + escapeLiteral(key) + end
    })
  // Existing DOM markers cannot be replaced by glossary entries.
  const pattern = new RegExp(
    [
      marker.source,
      String.raw`https?://[^\s⟦⟧<>，。！？]+`,
      String.raw`[\w.+-]+@[\w.-]+\.\w+`,
      ...alternatives,
    ].join('|'),
    'giu',
  )
  const masked = text.replace(pattern, (match, id) => {
    if (id !== undefined) return match
    let token = `⟦${counter++}⟧`
    while (text.includes(token) || values.has(token)) token = `⟦${counter++}⟧`
    values.set(token, terms.get(match.toLowerCase()) ?? match)
    return token
  })
  return {
    masked,
    restore: (result: string) => result.replace(marker, (m, n) => values.get(`⟦${n}⟧`) ?? m),
  }
}

function markerList(text: string) {
  return [...text.matchAll(marker)].map((m) => m[1]).join(',')
}
async function translatePiece(
  input: string,
  translate: TranslateFn,
  allowSplit = true,
): Promise<string> {
  if (!hasWords(input)) return input
  const core = input.trim()
  const output = (await translate(core)).trim()
  if (!output) throw new Error('empty')
  if (markerList(core) !== markerList(output)) {
    // If an engine drops or changes inline markers, retry just the readable runs.
    if (!allowSplit || !core.includes('⟦')) throw new Error('markers')
    const runs = input.split(/(⟦\s*\d+\s*⟧)/gu)
    if (runs.length > 121) throw new Error('markers')
    const translated: string[] = []
    for (const run of runs) translated.push(await translatePiece(run, translate, false))
    return translated.join('')
  }
  const start = input.length - input.trimStart().length
  return input.slice(0, start) + output.replace(marker, '⟦$1⟧') + input.slice(start + core.length)
}

export async function translateText(
  text: string,
  translate: TranslateFn,
  glossary: Term[],
  target: Lang,
  limit: number,
) {
  const { masked, restore } = maskTerms(text, glossary, target)
  const translated: string[] = []
  for (const chunk of chunks(masked, limit)) translated.push(await translatePiece(chunk, translate))
  return restore(translated.join(''))
}
