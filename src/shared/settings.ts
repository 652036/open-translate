import { normalizeShortcut, userscriptCommands, type ShortcutSettings } from './shortcuts'
import { type Lang, type Source, langCodes } from './languages'
import {
  type EngineId,
  type WebProvider,
  type Profile,
  engineIds,
  engine,
  validEndpoint,
  supportsPrompt,
  supportsContext,
  supportsSelectionContext,
} from './catalog'

export const translationStyles = ['line', 'tint', 'plain', 'underline', 'blur'] as const
export type Rule = {
  domain: string
  action: 'manual' | 'auto' | 'never'
  include?: string
  exclude?: string
  captionSelector?: string
  style?: (typeof translationStyles)[number]
  target?: Lang
  disableShortcuts?: boolean
}
export type GlossarySet = {
  id: string
  name: string
  enabled: boolean
}
export type Term = {
  from: string
  to: string
  target?: Lang
  caseSensitive?: boolean
  doNotTranslate?: boolean
  enabled?: boolean
  setId?: string
}
export type Bookmark = {
  id: string
  original: string
  translation: string
  source: Source
  target: Lang
  created: number
}
export type Settings = {
  /** Runtime version for rejecting requests from tabs with stale service settings. */
  connectionId?: string
  provider: EngineId
  profiles: Partial<Record<EngineId, Profile>>
  minuteLimits: Partial<Record<WebProvider, number>>
  source: Source
  target: Lang
  writing: Lang
  mode: 'dual' | 'only'
  scope: 'article' | 'full'
  style: (typeof translationStyles)[number]
  scale: number
  accent: string
  theme: 'system' | 'light' | 'dark'
  locale: 'zh' | 'en'
  tone: 'natural' | 'academic' | 'concise' | 'literal'
  floating: boolean
  selection: boolean
  hover: boolean
  hoverKey: 'Alt' | 'Shift' | 'Control'
  tripleSpace: boolean
  subtitles: boolean
  pageCaptions: boolean
  captionPreload: boolean
  captionScale: number
  skipTarget: boolean
  enhance: boolean
  cache: boolean
  autoTranslate: boolean
  rules: Rule[]
  glossary: Term[]
  glossarySets: GlossarySet[]
  shortcuts: ShortcutSettings
}
export function defaults(locale = 'zh'): Settings {
  const chinese = locale.toLowerCase().startsWith('zh')
  return {
    provider: 'google',
    profiles: {},
    minuteLimits: {},
    source: 'auto',
    target: chinese ? 'zh-CN' : 'en',
    writing: chinese ? 'en' : 'zh-CN',
    mode: 'dual',
    scope: 'article',
    style: 'line',
    scale: 100,
    accent: '#078373',
    theme: 'system',
    locale: chinese ? 'zh' : 'en',
    tone: 'natural',
    floating: true,
    selection: true,
    hover: false,
    hoverKey: 'Alt',
    tripleSpace: false,
    subtitles: false,
    pageCaptions: true,
    captionPreload: true,
    captionScale: 100,
    skipTarget: true,
    enhance: true,
    cache: true,
    autoTranslate: false,
    rules: [],
    glossary: [],
    glossarySets: [],
    shortcuts: { enabled: true, bindings: {} },
  }
}
function pick<T extends string>(list: readonly T[], value: unknown, fallback: T): T {
  return list.includes(value as T) ? (value as T) : fallback
}
function clamp(value: unknown, min: number, max: number, fallback = 100) {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value as number))) : fallback
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function clean(s: unknown, max = 300) {
  return typeof s === 'string' ? s.trim().slice(0, max) : ''
}

export function normalizeDomain(raw: string) {
  const input = raw.trim().toLowerCase()
  const wildcard = input.startsWith('*.')
  try {
    const value = wildcard ? input.slice(2) : input
    const url = new URL(value.includes('://') ? value : 'https://' + value)
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      url.hostname.includes('*') ||
      !/^[a-z0-9_.-]+$|^\[[a-f0-9:]+\]$/.test(url.hostname)
    )
      return ''
    if (wildcard && !url.hostname.includes('.')) return ''
    return (wildcard ? '*.' : '') + url.hostname
  } catch {
    return ''
  }
}
export function matchingRule(rules: Rule[], host: string): Rule | undefined {
  const name = host.toLowerCase()
  return (
    rules.find((rule) => rule.domain === name) ??
    rules
      .filter((r) => r.domain.startsWith('*.') && name.endsWith(r.domain.slice(1)))
      .sort((a, b) => b.domain.length - a.domain.length)[0]
  )
}

export function normalizeSettings(value: unknown, locale = 'zh'): Settings {
  const result = defaults(locale)
  if (!record(value)) return result
  result.provider = pick(engineIds, value.provider, result.provider)
  result.source = pick(['auto', ...langCodes], value.source, result.source)
  result.target = pick(langCodes, value.target, result.target)
  result.writing = pick(langCodes, value.writing, result.writing)
  result.mode = pick(['dual', 'only'], value.mode, result.mode)
  result.scope = pick(['article', 'full'], value.scope, result.scope)
  result.style = pick(translationStyles, value.style, result.style)
  result.hoverKey = pick(['Alt', 'Shift', 'Control'], value.hoverKey, result.hoverKey)
  result.theme = pick(['system', 'light', 'dark'], value.theme, result.theme)
  result.locale = pick(['zh', 'en'], value.locale, result.locale)
  result.tone = pick(['natural', 'academic', 'concise', 'literal'], value.tone, result.tone)
  result.accent =
    typeof value.accent === 'string' && /^#[0-9a-f]{6}$/i.test(value.accent)
      ? value.accent
      : result.accent
  result.scale = clamp(value.scale, 70, 160)
  result.captionScale = clamp(value.captionScale, 70, 180)
  if (record(value.minuteLimits)) {
    for (const id of ['google', 'bing'] as const) {
      const n = value.minuteLimits[id]
      if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) result.minuteLimits[id] = n
    }
  }
  for (const key of [
    'floating',
    'selection',
    'hover',
    'tripleSpace',
    'subtitles',
    'pageCaptions',
    'captionPreload',
    'skipTarget',
    'enhance',
    'cache',
    'autoTranslate',
  ] as const) {
    if (typeof value[key] === 'boolean') result[key] = value[key]
  }
  if (record(value.profiles)) {
    for (const id of engineIds) {
      const p = value.profiles[id]
      if (!record(p)) continue
      const url = clean(p.url, 1024)
      result.profiles[id] = {
        url: engine(id).custom && validEndpoint(url) ? url : undefined,
        model: clean(p.model, 128) || undefined,
        region: clean(p.region, 64) || undefined,
        guide: supportsPrompt(id) ? clean(p.guide, 500) || undefined : undefined,
        context: supportsContext(id) && p.context === true ? true : undefined,
        pageContext: supportsContext(id) && p.pageContext === true ? true : undefined,
        selectionContext: supportsSelectionContext(id) && p.selectionContext === true ? true : undefined,
      }
    }
  }
  if (Array.isArray(value.rules)) {
    for (const raw of value.rules.slice(0, 500)) {
      if (!record(raw)) continue
      const domain = normalizeDomain(clean(raw.domain))
      if (!domain || result.rules.some((r) => r.domain === domain)) continue
      result.rules.push({
        domain,
        action: pick(['auto', 'never', 'manual'], raw.action, 'manual'),
        include: clean(raw.include, 512),
        exclude: clean(raw.exclude, 512),
        captionSelector: clean(raw.captionSelector, 256) || undefined,
        style: translationStyles.find((v) => v === raw.style),
        target: langCodes.includes(raw.target as Lang) ? (raw.target as Lang) : undefined,
        disableShortcuts: raw.disableShortcuts === true ? true : undefined,
      })
    }
  }
  if (record(value.shortcuts)) {
    if (typeof value.shortcuts.enabled === 'boolean') result.shortcuts.enabled = value.shortcuts.enabled
    if (record(value.shortcuts.bindings)) {
      for (const cmd of userscriptCommands) {
        const raw = value.shortcuts.bindings[cmd]
        if (raw === '') result.shortcuts.bindings[cmd] = ''
        else if (typeof raw === 'string') {
          const normalized = normalizeShortcut(raw)
          if (normalized) result.shortcuts.bindings[cmd] = normalized
        }
      }
    }
  }
  if (Array.isArray(value.glossarySets)) {
    for (const raw of value.glossarySets.slice(0, 100)) {
      if (!record(raw)) continue
      const id = clean(raw.id, 64),
        name = clean(raw.name, 60)
      if (!id || !name || result.glossarySets.some((set) => set.id === id)) continue
      result.glossarySets.push({
        id,
        name,
        enabled: raw.enabled !== false,
      })
    }
  }
  const validSetIds = new Set(result.glossarySets.map((set) => set.id))
  if (Array.isArray(value.glossary)) {
    for (const raw of value.glossary.slice(0, 2000)) {
      if (!record(raw)) continue
      const from = clean(raw.from, 100)
      const doNotTranslate = raw.doNotTranslate === true ? true : undefined
      const to = doNotTranslate ? '' : clean(raw.to, 200)
      if (!from || (!doNotTranslate && !to)) continue
      const setId = clean(raw.setId, 64)
      const term: Term = {
        from,
        to,
        target: langCodes.includes(raw.target as Lang) ? (raw.target as Lang) : undefined,
      }
      if (raw.caseSensitive === true) term.caseSensitive = true
      if (doNotTranslate) term.doNotTranslate = true
      if (raw.enabled === false) term.enabled = false
      if (setId && validSetIds.has(setId)) term.setId = setId
      result.glossary.push(term)
    }
  }
  return result
}

// Import preferences without accepting a new server, provider or automatic data sharing policy.
export function portable(settings: Settings) {
  const { profiles, provider, connectionId, ...rest } = settings
  return rest
}
export function importPreferences(input: unknown, current: Settings): Settings {
  if (!record(input) || input.version !== 1 || !record(input.preferences)) throw new Error('invalid')
  const s = normalizeSettings({
    ...input.preferences,
    profiles: current.profiles,
    provider: current.provider,
  })
  s.rules = s.rules.map((r) => ({
    ...r,
    action: r.action === 'auto' ? 'manual' : r.action,
    // A remote settings file cannot convert page text into an automatic caption feed.
    captionSelector: current.subtitles ? undefined : r.captionSelector,
  }))
  s.hover = current.hover
  s.hoverKey = current.hoverKey
  s.tripleSpace = current.tripleSpace
  s.subtitles = current.subtitles
  s.pageCaptions = current.pageCaptions
  s.captionPreload = current.captionPreload
  s.autoTranslate = current.autoTranslate
  // Keep the user's keyboard triggers when opening a settings file.
  s.shortcuts = current.shortcuts
  s.minuteLimits = current.minuteLimits
  return s
}
export function choose<T>(s: Pick<Settings, 'locale'>, zh: T, en: T): T {
  return s.locale === 'zh' ? zh : en
}

export const GLOSSARY_LIMIT = 2000

export function termKey(term: Pick<Term, 'from' | 'target' | 'caseSensitive' | 'setId'>): string {
  const source = term.caseSensitive ? 'S:' + term.from : 'I:' + term.from.toLowerCase()
  return source + '→' + (term.target ?? '*') + '@' + (term.setId ?? '')
}

export function validateTerm(raw: unknown, glossarySets: readonly GlossarySet[] = []): Term {
  if (!record(raw)) throw new Error('invalid')
  if (typeof raw.from !== 'string') throw new Error('invalid')
  const from = raw.from.trim()
  if (!from) throw new Error('empty')
  if (from.length > 100) throw new Error('length')
  const doNotTranslate = raw.doNotTranslate === true
  let to = ''
  if (!doNotTranslate) {
    if (typeof raw.to !== 'string') throw new Error('invalid')
    to = raw.to.trim()
    if (!to) throw new Error('empty')
    if (to.length > 200) throw new Error('length')
  }
  let target: Lang | undefined
  if (raw.target !== undefined && raw.target !== '') {
    if (typeof raw.target !== 'string' || !langCodes.includes(raw.target as Lang))
      throw new Error('invalid')
    target = raw.target as Lang
  }
  let setId: string | undefined
  if (raw.setId !== undefined && raw.setId !== '') {
    if (typeof raw.setId !== 'string') throw new Error('invalid')
    const trimmed = raw.setId.trim()
    if (trimmed) {
      if (!glossarySets.some((set) => set.id === trimmed)) throw new Error('invalid')
      setId = trimmed
    }
  }
  const term: Term = { from, to }
  if (target) term.target = target
  if (raw.caseSensitive === true) term.caseSensitive = true
  if (doNotTranslate) term.doNotTranslate = true
  if (raw.enabled === false) term.enabled = false
  if (setId) term.setId = setId
  return term
}

export function mergeTerms(
  existing: readonly Term[],
  added: readonly Term[],
  max = GLOSSARY_LIMIT,
): Term[] {
  const merged = new Map<string, Term>()
  for (const term of existing) merged.set(termKey(term), term)
  for (const term of added) {
    const key = termKey(term)
    merged.delete(key)
    merged.set(key, term)
  }
  if (merged.size > max) throw new Error('large')
  return [...merged.values()]
}

export type TermConflictKind = 'duplicate' | 'shadowed' | 'shadows'
export type TermConflict = {
  kind: TermConflictKind
  other: Term
}

export function findTermConflicts(
  draft: Pick<Term, 'from' | 'target' | 'caseSensitive' | 'enabled' | 'setId'>,
  glossary: readonly Term[],
  glossarySets: readonly GlossarySet[] = [],
  excludeKey = '',
): TermConflict[] {
  const from = draft.from.trim()
  if (!from || draft.enabled === false) return []
  const disabledSets = new Set<string>()
  for (const set of glossarySets) if (!set.enabled) disabledSets.add(set.id)
  if (draft.setId && disabledSets.has(draft.setId)) return []
  const draftLower = from.toLowerCase()
  const draftExact = draft.caseSensitive === true
  const draftRank = (draftExact ? 2 : 0) + (draft.target ? 1 : 0)
  const conflicts: TermConflict[] = []
  for (const other of glossary) {
    if (other.enabled === false) continue
    if (other.setId && disabledSets.has(other.setId)) continue
    if (excludeKey && termKey(other) === excludeKey) continue
    if (other.from.toLowerCase() !== draftLower) continue
    const otherExact = other.caseSensitive === true
    // Two case-sensitive terms with different casing never match the same text.
    if (draftExact && otherExact && other.from !== from) continue
    // Different explicit target languages never apply to the same translation target.
    if (draft.target && other.target && draft.target !== other.target) continue
    const otherRank = (otherExact ? 2 : 0) + (other.target ? 1 : 0)
    if (draftRank === otherRank) {
      conflicts.push({ kind: 'duplicate', other })
    } else if (otherRank > draftRank) {
      conflicts.push({ kind: 'shadowed', other })
    } else {
      conflicts.push({ kind: 'shadows', other })
    }
  }
  return conflicts
}
