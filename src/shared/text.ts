import type { Lang, Source } from './languages'
import { companyHeadline, profileTerms, technicalMeanings } from './brands'
import { chineseClauses, connectChinese, localizeVersus } from './phrasing'
import { clarifyMeasures, repairTrends } from './trends'
import { clarifyAssignment, clarifyPost } from './social'
import {
  changeTitle,
  chineseSpacing,
  clarifyCredits,
  isIdentity,
  modelAliases,
  protectIdentities,
  protectNames,
  translateLabel,
} from './quality'
import type { GlossarySet, Term } from './settings'
import { needsSense, resolveSenses, type SelectionFrame } from './senses'
import { compact, hasWords, marker, markerList, stripMarkers, unspacedScript } from './text-utils'
export { compact, hasWords, marker, markerList, stripMarkers, unspacedScript }
export type TranslateFn = (text: string) => Promise<string>

const utf8 = new TextEncoder()
/** Prefer complete paragraphs, sentences and clauses. Keep UTF-8 and markup intact. */
export function chunks(text: string, limit: number): string[] {
  if (limit < 32) throw new RangeError('Chunk limit too small')
  if (utf8.encode(text).length <= limit) return [text]
  const output: string[] = []
  let buffer = '',
    bytes = 0,
    space = 0,
    clause = 0,
    sentence = 0,
    paragraph = 0
  for (const [part] of text.matchAll(/⟦\d{1,12}⟧|./gsu)) {
    const size = utf8.encode(part).length
    // A boundary measured in UTF-16 characters may not free enough UTF-8
    // bytes for the next token in a mixed script paragraph.
    while (size + bytes > limit) {
      const min = buffer.length * 0.42
      const cut =
        paragraph > min
          ? paragraph
          : sentence > min
            ? sentence
            : clause > min
              ? clause
              : space > min
                ? space
                : buffer.length
      output.push(buffer.slice(0, cut))
      buffer = buffer.slice(cut)
      bytes = utf8.encode(buffer).length
      paragraph = Math.max(0, paragraph - cut)
      sentence = Math.max(0, sentence - cut)
      clause = Math.max(0, clause - cut)
      space = Math.max(0, space - cut)
    }
    const previous = buffer.at(-1)
    buffer += part
    bytes += size
    if (part === '\n') paragraph = buffer.length
    if (/[，：—]/u.test(part)) clause = buffer.length
    if (/\s/u.test(part)) {
      space = buffer.length
      if (previous === ',' || previous === ':' || previous === '—') clause = buffer.length
      if (
        previous === '.' &&
        !/(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|e\.g|i\.e)|\b[A-Za-z](?:\.[A-Za-z])*)\.\s$/i.test(
          buffer.slice(-24),
        )
      )
        sentence = buffer.length
    } else if (
      /[。！？!?；;]/u.test(part) ||
      (sentence === buffer.length - 1 && /[”’」』"')）]/u.test(part))
    ) {
      sentence = buffer.length
    }
  }
  if (buffer) output.push(buffer)
  return output
}
// Settings updates replace the array. A small index avoids huge generated regular
// expressions and makes a 2,000-entry glossary cheap to reuse across paragraphs.
type CompiledRule = { to: string; doNotTranslate: boolean; specific: boolean }
type Dictionary = {
  lengths: Map<string, number[]>
  exact: Map<string, CompiledRule>
  folded: Map<string, CompiledRule>
}
const NO_SETS: readonly GlossarySet[] = []
const dictionaries = new WeakMap<
  readonly Term[],
  WeakMap<readonly GlossarySet[], Map<Lang, Dictionary>>
>()
function compile(
  glossary: readonly Term[],
  target: Lang,
  glossarySets?: readonly GlossarySet[],
): Dictionary {
  const setsKey = glossarySets ?? NO_SETS
  let bySets = dictionaries.get(glossary)
  if (!bySets) {
    bySets = new WeakMap()
    dictionaries.set(glossary, bySets)
  }
  let cache = bySets.get(setsKey)
  const existing = cache?.get(target)
  if (existing) return existing
  if (!cache) {
    cache = new Map()
    bySets.set(setsKey, cache)
  }
  const disabledSets = new Set<string>()
  if (glossarySets) {
    for (const set of glossarySets) if (!set.enabled) disabledSets.add(set.id)
  }
  const exact = new Map<string, CompiledRule>()
  const folded = new Map<string, CompiledRule>()
  const lengths = new Map<string, number[]>()
  for (const term of glossary) {
    const { from, to, target: lang, caseSensitive, doNotTranslate, enabled, setId } = term
    if (enabled === false) continue
    if (setId && disabledSets.has(setId)) continue
    if (!from || (!doNotTranslate && !to) || (lang && lang !== target)) continue
    const specific = !!lang
    const rule: CompiledRule = { to, doNotTranslate: !!doNotTranslate, specific }
    const bucket = caseSensitive ? exact : folded
    const key = caseSensitive ? from : from.toLowerCase()
    const prev = bucket.get(key)
    if (!prev || (specific && !prev.specific)) bucket.set(key, rule)
    const start = from[0].toLowerCase()
    const list = lengths.get(start) ?? []
    if (!list.includes(from.length)) list.push(from.length)
    lengths.set(start, list)
  }
  for (const list of lengths.values()) list.sort((a, b) => b - a)
  const compiled = { lengths, exact, folded }
  if (cache.size >= 3) cache.delete(cache.keys().next().value!)
  cache.set(target, compiled)
  return compiled
}

const reserved = /⟦\s*(\d+)\s*⟧|https?:\/\/[^\s⟦⟧<>，。！？]+|(?<![\w.+@-])[\w.+-]+@[\w.-]+\.\w+/giu
const wordChar = /[\p{L}\p{M}\p{N}_]/u
const word = (c: string | undefined) => !!c && wordChar.test(c) && !unspacedScript.test(c)
function codePointAtIndex(text: string, index: number) {
  if (index < 0 || index >= text.length) return undefined
  const high = text.charCodeAt(index)
  if (high >= 0xd800 && high <= 0xdbff && index + 1 < text.length) {
    const low = text.charCodeAt(index + 1)
    if (low >= 0xdc00 && low <= 0xdfff) return text.slice(index, index + 2)
  }
  return text[index]
}
function codePointBefore(text: string, index: number) {
  if (index <= 0 || index > text.length) return undefined
  const prev = index - 1
  const low = text.charCodeAt(prev)
  if (low >= 0xdc00 && low <= 0xdfff && prev > 0) {
    const high = text.charCodeAt(prev - 1)
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(prev - 1, index)
  }
  return text[prev]
}
export type TranslationOptions = {
  source: Source
  webMT?: boolean
  webLabels?: boolean
  webBio?: boolean
  literal?: boolean
  senses?: string[]
}
export function maskTerms(
  text: string,
  glossary: readonly Term[],
  target: Lang,
  options?: TranslationOptions,
  glossarySets?: readonly GlossarySet[],
) {
  const { lengths, exact, folded } = compile(glossary, target, glossarySets)
  const chinese = !!options && (target === 'zh-CN' || target === 'zh-TW')
  const names = options ? modelAliases(text) : undefined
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
    if ((!exact.size && !folded.size) || !input) return input
    let cursor = 0,
      result = ''
    for (let i = 0; i < input.length; i++) {
      if (word(codePointAtIndex(input, i)) && word(codePointBefore(input, i))) continue
      const sizes = lengths.get(input[i].toLowerCase())
      if (!sizes) continue
      for (const size of sizes) {
        const end = i + size
        if (
          end > input.length ||
          (word(codePointBefore(input, end)) && word(codePointAtIndex(input, end)))
        )
          continue
        const raw = input.slice(i, end)
        const rule = exact.get(raw) ?? folded.get(raw.toLowerCase())
        if (!rule) continue
        result += input.slice(cursor, i) + token(rule.doNotTranslate ? raw : rule.to)
        cursor = end
        i = end - 1
        break
      }
    }
    return result + input.slice(cursor)
  }
  function protect(input: string) {
    if (!options) return apply(input)
    const safe = protectIdentities(input, token)
    // The personal glossary sees only readable text, never an identifier or a marker ID.
    return safe
      .split(/(⟦\d+⟧)/u)
      .map((part, i) => (i % 2 ? part : apply(part)))
      .join('')
  }
  let masked = '',
    last = 0
  for (const match of text.matchAll(reserved)) {
    masked += protect(text.slice(last, match.index))
    masked += match[1] !== undefined ? match[0] : token(match[0])
    last = match.index + match[0].length
  }
  masked += protect(text.slice(last))
  const lookup = (key: string) => values.get(key) ?? key
  const fixed = new Set(existing)
  const local = new Set<string>()
  const webChinese = options?.webMT && chinese && (options.source === 'auto' || options.source === 'en')
  // Two mentions of one name should look like one noun to MT. Keep markup,
  // identities and glossary entries independent even if their labels agree.
  const repeated = new Map<string, string>()
  const nameKeys = new Set<string>()
  const protectName = (value: string) => {
    if (!/^[A-Za-z][\w .·+-]*$/u.test(value) || /^v\d/i.test(value)) return token(value)
    const key = repeated.get(value) ?? token(value)
    repeated.set(value, key)
    if (!/^(?:agent|prompt|chatbot|plugin|API|CPU|GPU|LLM|SDK|CLI|IDE)s?$/i.test(value))
      nameKeys.add(key)
    return key
  }
  if (options) {
    if (webChinese) {
      if (options.webBio) masked = profileTerms(masked, token, target === 'zh-TW')
      if (!options.literal)
        masked = clarifyPost(
          clarifyMeasures(masked),
          (v) => {
            const key = token(v)
            local.add(key)
            return key
          },
          target === 'zh-TW',
          options.senses,
        )
      masked = technicalMeanings(masked, token, target === 'zh-TW')
    }
    if (options.webMT && needsSense(masked, options.source, target))
      masked = resolveSenses(masked, protectName, target, options.senses, names)
    masked = protectNames(
      masked,
      options.webMT ? protectName : token,
      options.source,
      target,
      names,
      options.senses,
    )
    if (webChinese && !options.literal) masked = clarifyAssignment(masked, nameKeys, lookup)
    // Collapse a fully masked link or a run of nested tags. Its position relative
    // to other formatting stays fixed; adjacent readable text remains translatable.
    masked = masked.replace(/(?:⟦\d+⟧){2,}/gu, (group) => {
      const marks = [...group.matchAll(marker)]
      if (!marks.some((m) => existing.has(m[1]))) return group
      const key = token(group.replace(marker, (m) => lookup(m)))
      const content = marks.filter((m) => !existing.has(m[1]))
      if (content.length === 1 && nameKeys.has(content[0][0])) nameKeys.add(key)
      fixed.add(key.slice(1, -1))
      return key
    })
  }
  const plain = (key: string) => stripMarkers(lookup(key))
  if (webChinese) masked = clarifyCredits(masked, lookup)
  let parts: { prefix: string; body: string; suffix: string; line?: string } = webChinese
    ? changeTitle(masked, plain, target)
    : { prefix: '', body: masked, suffix: '' }
  if (webChinese && !options?.literal && parts.body === masked) {
    const plan = chineseClauses(masked, nameKeys, plain, target === 'zh-TW')
    if (plan && markerList(plan.prefix + plan.body + plan.suffix) === markerList(masked)) {
      parts = plan
    }
  }
  // Some services transliterate an isolated marker at the edge of a post.
  // Keep fully local headings and closing lines out of the request. Preserve
  // the original break markers and send the remaining prose as one passage.
  if (local.size && parts.body.includes('\n')) {
    const lines = parts.body.split('\n')
    const ready = (line: string) => {
      const match = /^(⟦\d+⟧)(?:[ \t]+(?:⟦\d+⟧)+)?$/u.exec(line)
      return !!match && local.has(match[1])
    }
    let first = 0,
      last = lines.length - 1
    while (first < last && ready(lines[first])) first++
    while (last > first && ready(lines[last])) last--
    if (first) parts.prefix += lines.slice(0, first).join('\n') + '\n'
    if (last < lines.length - 1) parts.suffix = '\n' + lines.slice(last + 1).join('\n') + parts.suffix
    parts.body = lines.slice(first, last + 1).join('\n')
  }
  // A word-shaped alias behaves like a noun in web MT. Bracketed numbers
  // often end a clause. Keep ordinary markup markers intact for validation.
  const aliases = new Map<string, string>()
  if (options?.webMT && !/OTX\s*\d+\s*Q/i.test(masked)) {
    for (const [key] of parts.body.matchAll(marker)) {
      const value = plain(key)
      if (!value || !values.has(key) || aliases.has(key)) continue
      const prefix = isIdentity(value) ? value[0] : ''
      aliases.set(key, prefix + 'OTX' + aliases.size + 'Q')
    }
  }
  return {
    masked,
    parts,
    fixed: options ? fixed : undefined,
    aliases,
    restore: (result: string) => {
      if (!chinese) return result.replace(marker, (m, n: string) => values.get('⟦' + n + '⟧') ?? m)
      if (webChinese && !options?.literal) {
        if (nameKeys.size >= 2) result = localizeVersus(masked, result, nameKeys, target === 'zh-TW')
        result = repairTrends(masked, result, target === 'zh-TW')
      }
      const parts = chineseSpacing(result).split(/(⟦\s*\d+\s*⟧)/gu)
      for (let i = 1; i < parts.length; i += 2) {
        const key = parts[i].replace(marker, '⟦$1⟧')
        if (!values.has(key)) continue
        const word = plain(key)
        parts[i] = lookup(key)
        if (!word) continue
        if (/^\p{Script=Han}/u.test(word))
          parts[i - 1] = parts[i - 1].replace(/(\p{Script=Han})[ \t]+$/u, '$1')
        if (/\p{Script=Han}$/u.test(word))
          parts[i + 1] = parts[i + 1].replace(/^[ \t]+(?=\p{Script=Han})/u, '')
        if (/^[#@A-Za-z0-9]/.test(word) && /\p{Script=Han}$/u.test(parts[i - 1])) parts[i - 1] += ' '
        if (/[A-Za-z0-9]$/.test(word) && /^\p{Script=Han}/u.test(parts[i + 1]))
          parts[i + 1] = ' ' + parts[i + 1]
      }
      return parts.join('')
    },
  }
}

type Protection = Pick<ReturnType<typeof maskTerms>, 'aliases' | 'fixed'>
async function translatePiece(
  input: string,
  translate: TranslateFn,
  protection: Protection,
  allowSplit = true,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new Error('cancelled')
  if (!hasWords(input)) return input
  const core = input.trim()
  const { aliases, fixed } = protection
  const sent = new Map<string, string>()
  const payload = core.replace(marker, (key) => {
    const word = aliases.get(key)
    if (!word) return key
    sent.set(word.replace(/^[@#]/, ''), key)
    return word
  })
  let output = ''
  let markerError = false
  try {
    if (signal?.aborted) throw new Error('cancelled')
    output = (await translate(payload)).trim()
  } catch (err) {
    if (err instanceof Error && err.message === 'markers') markerError = true
    else throw err
  }
  if (!markerError && !output) throw new Error('empty')
  if (!markerError && sent.size) {
    output = output.replace(
      /(?:[@#＠＃][ \t]*)?OTX\s*(\d{1,8})\s*Q/gi,
      (m, n: string) => sent.get('OTX' + n + 'Q') ?? m,
    )
  }
  const expected = markerList(core)
  const matches = (value: string) => {
    const found = markerList(value)
    if (found === expected) return true
    if (!fixed || !expected || !found) return false
    const a = found.split(','),
      b = expected.split(',')
    if (a.length !== b.length) return false
    // A name can move within a sentence, never across a marked line break.
    // In particular, don't swap two ranked items in a translated list.
    const structure = (list: string[]) => list.filter((id) => fixed.has(id)).join(',')
    if (structure(a) !== structure(b)) return false
    const breaks = new Set(
      [...core.matchAll(/⟦(\d+)⟧\n/gu)].map((m) => m[1]).filter((id) => fixed.has(id)),
    )
    const positions = (list: string[]) => {
      let line = 0
      return list
        .map((id) => (breaks.has(id) ? ++line : line) + ':' + id)
        .sort()
        .join(',')
    }
    return positions(a) === positions(b)
  }
  if (!markerError && fixed && expected && !matches(output)) {
    // Only accept normalized brackets when they restore the entire expected set.
    const repaired = output.replace(/【\s*(\d{1,8})\s*】|［［\s*(\d{1,8})\s*］］/gu, '⟦$1$2⟧')
    if (matches(repaired) && !/[【［]\s*\d/.test(core)) output = repaired
  }
  if (markerError || !matches(output) || (sent.size && /OTX\s*\d+\s*Q/i.test(output))) {
    if (!allowSplit || !core.includes('⟦')) throw new Error('markers')
    const runs = input.split(/(⟦\s*\d+\s*⟧)/gu)
    if (runs.length > 121) throw new Error('markers')
    // On web services, try the complete sentence with ordinary
    // bracketed markers before losing context to multiple short requests.
    if (sent.size && (runs.length >= 5 || runs.filter(hasWords).length > 1)) {
      return translatePiece(input, translate, { fixed, aliases: new Map() }, true, signal)
    }
    // Other providers keep the existing bounded, readable-run fallback.
    const translated: string[] = []
    for (const run of runs) {
      if (signal?.aborted) throw new Error('cancelled')
      translated.push(await translatePiece(run, translate, protection, false, signal))
    }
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
  options?: TranslationOptions,
  webFrame?: SelectionFrame,
  signal?: AbortSignal,
  glossarySets?: readonly GlossarySet[],
) {
  if (signal?.aborted) throw new Error('cancelled')
  const protection = maskTerms(text, glossary, target, options, glossarySets)
  const { masked, restore, parts } = protection
  if (
    options?.webMT &&
    (options.source === 'auto' || options.source === 'en') &&
    (target === 'zh-CN' || target === 'zh-TW') &&
    masked.includes('⟦')
  ) {
    const headline = companyHeadline(masked, (key) => stripMarkers(restore(key)))
    if (headline) return restore(headline)
  }
  if (options?.webLabels && masked === text && text.length <= 128) {
    const label = text.match(/^((?:⟦\d+⟧)*)([^⟦⟧]+)((?:⟦\d+⟧)*)$/u)
    const local = label && translateLabel(label[2], options.source, target)
    if (label && local) return label[1] + local + label[3]
  }
  // The web translation services have no context field. When the user has opted in,
  // ask for the highlighted phrase in its sentence. Only accept an unambiguous
  // pair of boundaries and an intact inner marker set. If missing, retry just
  // the selection through the normal queue. Never show the entire reference sentence as the answer.
  if (
    webFrame &&
    !parts.prefix &&
    !parts.suffix &&
    !parts.line &&
    !/[⟦⟧]/.test(text) &&
    !/[⟦⟧]/.test(webFrame.before) &&
    !/[⟦⟧]/.test(webFrame.after) &&
    hasWords(masked)
  ) {
    const innerIds = [...masked.matchAll(marker)].map((m) => Number(m[1]))
    const startId = innerIds.length ? Math.max(...innerIds) + 1 : 0
    const endId = startId + 1
    const sent = new Map<string, string>()
    const useAliases =
      protection.aliases.size > 0 && !/OTX\s*\d+\s*Q/i.test(webFrame.before + ' ' + webFrame.after)
    const payload = useAliases
      ? masked.replace(marker, (key) => {
          const word = protection.aliases.get(key)
          if (!word) return key
          sent.set(word.replace(/^[@#]/, ''), key)
          return word
        })
      : masked
    const input = [webFrame.before, `⟦${startId}⟧${payload}⟦${endId}⟧`, webFrame.after]
      .filter(Boolean)
      .join(' ')
    if (utf8.encode(input).length <= limit) {
      if (signal?.aborted) throw new Error('cancelled')
      let output: string | undefined
      try {
        output = await translate(input)
      } catch (err) {
        if (!(err instanceof Error && err.message === 'markers')) throw err
      }
      if (signal?.aborted) throw new Error('cancelled')
      if (output !== undefined) {
        const boundary = new RegExp(
          `^[^⟦⟧]*⟦\\s*${startId}\\s*⟧([\\s\\S]+?)⟦\\s*${endId}\\s*⟧[^⟦⟧]*$`,
          'u',
        )
        const match = boundary.exec(output)
        let selected = match?.[1].trim()
        if (selected && sent.size) {
          selected = selected.replace(
            /(?:[@#＠＃][ \t]*)?OTX\s*(\d{1,8})\s*Q/gi,
            (m, n: string) => sent.get('OTX' + n + 'Q') ?? m,
          )
        }
        if (selected) selected = selected.replace(marker, '⟦$1⟧')
        const sortedIds = (value: string) =>
          [...value.matchAll(marker)]
            .map((m) => m[1])
            .sort()
            .join(',')
        if (
          selected &&
          !(sent.size && /OTX\s*\d+\s*Q/i.test(selected)) &&
          !/[⟦⟧]/.test(stripMarkers(selected)) &&
          sortedIds(selected) === sortedIds(masked) &&
          selected.length <= Math.max(24, text.length * 5) &&
          hasWords(selected)
        )
          return restore(selected)
      }
    }
  }
  const translated: string[] = []
  for (const chunk of chunks(parts.body, limit)) {
    if (signal?.aborted) throw new Error('cancelled')
    translated.push(await translatePiece(chunk, translate, protection, true, signal))
  }
  const output = translated.join('')
  const body = parts.line ? connectChinese(output, parts.line) : output
  return restore(parts.prefix + body + parts.suffix)
}
/** Reduce a separately authorised source segment to a small, plain-text hint.
 * Strip locally held values before truncating so an address cannot be cut in half. */
export function contextExcerpt(
  previous: unknown,
  glossary: Term[],
  target: Lang,
  glossarySets?: readonly GlossarySet[],
) {
  if (typeof previous !== 'string' || previous.length > 30000) return
  const { masked } = maskTerms(previous, glossary, target, undefined, glossarySets)
  const plain = protectIdentities(masked.replace(marker, ' '), () => ' ')
  return (
    compact(plain)
      .slice(-480)
      .replace(/^[\uDC00-\uDFFF]/, '') || undefined
  )
}

// Redact full sides before clipping. A partial URL or email is harder to
// recognise. Avoid sending context for a substring of an address or handle.
export function selectionFrame(
  raw: SelectionFrame | undefined,
  text: string,
  glossary: Term[],
  target: Lang,
  glossarySets?: readonly GlossarySet[],
) {
  if (
    !raw ||
    typeof raw.before !== 'string' ||
    typeof raw.after !== 'string' ||
    raw.before.length + raw.after.length > 30000 ||
    text.length > 80 ||
    /[@#⟦⟧\r\n]|https?:\/\//i.test(text)
  )
    return
  if (/(?:https?:\/\/|[@#])\S*$/i.test(raw.before) || /^\S*@/.test(raw.after)) return
  const strip = (value: string) => {
    const { masked } = maskTerms(value, glossary, target, undefined, glossarySets)
    return compact(protectIdentities(masked.replace(marker, ' '), () => ' '))
  }
  const before = strip(raw.before)
    .slice(-120)
    .replace(/^[\uDC00-\uDFFF]/, '')
  const after = strip(raw.after)
    .slice(0, 120)
    .replace(/[\uD800-\uDBFF]$/, '')
  return hasWords(before + after) ? { before, after } : undefined
}
