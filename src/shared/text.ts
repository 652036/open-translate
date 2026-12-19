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

// Settings updates replace the array. A small index avoids huge generated regular
// expressions and makes a 2,000-entry glossary cheap to reuse across paragraphs.
type Dictionary = { lengths: Map<string, number[]>; terms: Map<string, string> }
const dictionaries = new WeakMap<readonly Term[], Map<Lang, Dictionary>>()
function compile(glossary: readonly Term[], target: Lang): Dictionary {
  let cache = dictionaries.get(glossary)
  const existing = cache?.get(target)
  if (existing) return existing
  if (!cache) {
    cache = new Map()
    dictionaries.set(glossary, cache)
  }
  const terms = new Map<string, string>()
  const lengths = new Map<string, number[]>()
  for (const { from, to, target: lang } of glossary) {
    if (!from || (lang && lang !== target)) continue
    const key = from.toLowerCase()
    if (!terms.has(key) || lang) terms.set(key, to)
    const start = from[0].toLowerCase()
    const list = lengths.get(start) ?? []
    if (!list.includes(from.length)) list.push(from.length)
    lengths.set(start, list)
  }
  for (const list of lengths.values()) list.sort((a, b) => b - a)
  const compiled = { lengths, terms }
  if (cache.size >= 3) cache.delete(cache.keys().next().value!)
  cache.set(target, compiled)
  return compiled
}

const reserved = /⟦\s*(\d+)\s*⟧|https?:\/\/[^\s⟦⟧<>，。！？]+|(?<![\w.+-])[\w.+-]+@[\w.-]+\.\w+/giu
const word = (c: string | undefined) => !!c && /[a-z0-9_]/i.test(c)
export function maskTerms(text: string, glossary: readonly Term[], target: Lang) {
  const { lengths, terms } = compile(glossary, target)
  let counter = 0
  const values = new Map<string, string>()
  const existing = new Set(Array.from(text.matchAll(marker), (m) => m[1]))
  const token = (value: string) => {
    while (existing.has(String(counter))) counter++
    const mark = `⟦${counter++}⟧`
    values.set(mark, value)
    return mark
  }
  // Match longest first within unprotected runs. Never consume an inline token or URL.
  function apply(input: string) {
    if (!terms.size || !input) return input
    let cursor = 0,
      result = ''
    for (let i = 0; i < input.length; i++) {
      if (word(input[i]) && word(input[i - 1])) continue
      const sizes = lengths.get(input[i].toLowerCase())
      if (!sizes) continue
      for (const size of sizes) {
        const end = i + size
        if (end > input.length || (word(input[end - 1]) && word(input[end]))) continue
        const value = terms.get(input.slice(i, end).toLowerCase())
        if (value === undefined) continue
        result += input.slice(cursor, i) + token(value)
        cursor = end
        i = end - 1
        break
      }
    }
    return result + input.slice(cursor)
  }
  let masked = '',
    last = 0
  for (const match of text.matchAll(reserved)) {
    masked += apply(text.slice(last, match.index))
    masked += match[1] !== undefined ? match[0] : token(match[0])
    last = match.index + match[0].length
  }
  masked += apply(text.slice(last))
  return {
    masked,
    restore: (result: string) => result.replace(marker, (m, n) => values.get(`⟦${n}⟧`) ?? m),
  }
}

export function markerList(text: string) {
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
