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
}
export type Term = { from: string; to: string; target?: Lang }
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
  rules: Rule[]
  glossary: Term[]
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
    rules: [],
    glossary: [],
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
      })
    }
  }
  if (Array.isArray(value.glossary)) {
    for (const raw of value.glossary.slice(0, 2000)) {
      if (!record(raw)) continue
      const from = clean(raw.from, 100),
        to = clean(raw.to, 200)
      if (from && to)
        result.glossary.push({
          from,
          to,
          target: langCodes.includes(raw.target as Lang) ? (raw.target as Lang) : undefined,
        })
    }
  }
  return result
}

export type ImportMode = 'merge' | 'replace'
export type ImportOptions = {
  mode?: ImportMode
  restoreAutomation?: boolean
  restoreAutoRules?: boolean
}
export type BookmarkImportItem = {
  id?: string
  original: string
  translation: string
  source: Source
  target: Lang
  created?: number
}
export const AUTOMATION_FIELDS = [
  'hover',
  'hoverKey',
  'tripleSpace',
  'subtitles',
  'pageCaptions',
  'captionPreload',
  'minuteLimits',
] as const
export type AutomationField = (typeof AUTOMATION_FIELDS)[number]
export type AutomationDiff = {
  field: AutomationField
  current: Settings[AutomationField]
  incoming: Settings[AutomationField]
}
export type BackupV2 = {
  version: 2
  preferences: ReturnType<typeof portable>
  bookmarks?: Bookmark[]
}
export type BackupPreview = {
  version: 1 | 2
  incoming: Settings
  hasBookmarks: boolean
  bookmarks: BookmarkImportItem[]
  counts: { rules: number; glossary: number; bookmarks: number }
  autoRules: number
  captionSelectorRules: number
  automationDiffs: AutomationDiff[]
}

export function termKey(term: Pick<Term, 'from' | 'target'>) {
  return term.from.toLowerCase() + '→' + (term.target ?? '*')
}
export function mergeGlossary(existing: Term[], incoming: Term[]): Term[] {
  const merged = new Map<string, Term>()
  for (const term of [...existing, ...incoming]) merged.set(termKey(term), term)
  if (merged.size > 2000) throw new Error('large')
  return [...merged.values()]
}
export function mergeRules(existing: Rule[], incoming: Rule[]): Rule[] {
  const merged = new Map<string, Rule>()
  for (const rule of existing) merged.set(rule.domain, rule)
  for (const rule of incoming) merged.set(rule.domain, rule)
  if (merged.size > 500) throw new Error('large')
  return [...merged.values()]
}

export function normalizeBookmarkInput(raw: unknown): BookmarkImportItem {
  if (!record(raw)) throw new Error('invalid')
  if (typeof raw.original !== 'string' || typeof raw.translation !== 'string') throw new Error('invalid')
  const original = raw.original
  const translation = raw.translation
  if (!original.trim() || !translation.trim()) throw new Error('invalid')
  if (original.length > 5000 || translation.length > 10000) throw new Error('length')
  if (raw.source !== 'auto' && !langCodes.includes(raw.source as Lang)) throw new Error('invalid')
  if (!langCodes.includes(raw.target as Lang)) throw new Error('invalid')
  const created =
    typeof raw.created === 'number' && Number.isFinite(raw.created) && raw.created > 0
      ? Math.round(raw.created)
      : undefined
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 128) : undefined
  return {
    ...(id ? { id } : {}),
    original,
    translation,
    source: raw.source as Source,
    target: raw.target as Lang,
    ...(created !== undefined ? { created } : {}),
  }
}

export function parseBookmarkList(input: unknown): BookmarkImportItem[] {
  const list = Array.isArray(input)
    ? input
    : record(input) && Array.isArray(input.bookmarks)
      ? input.bookmarks
      : null
  if (!list) throw new Error('invalid')
  if (list.length > 2000) throw new Error('large')
  return list.map(normalizeBookmarkInput)
}

function sameLimits(a: Settings['minuteLimits'], b: Settings['minuteLimits']) {
  return (a.google ?? null) === (b.google ?? null) && (a.bing ?? null) === (b.bing ?? null)
}

// Import preferences without accepting a new server, provider or automatic data sharing policy.
export function portable(settings: Settings) {
  const { profiles, provider, connectionId, ...rest } = settings
  return rest
}
export function createBackup(settings: Settings, bookmarks?: Bookmark[]): BackupV2 {
  const backup: BackupV2 = { version: 2, preferences: portable(settings) }
  if (bookmarks !== undefined) backup.bookmarks = bookmarks
  return backup
}
export function inspectBackup(input: unknown, current: Settings): BackupPreview {
  if (!record(input) || (input.version !== 1 && input.version !== 2) || !record(input.preferences))
    throw new Error('invalid')
  const version = input.version
  const incoming = normalizeSettings({
    ...input.preferences,
    profiles: current.profiles,
    provider: current.provider,
  })
  let hasBookmarks = false
  let bookmarks: BookmarkImportItem[] = []
  if (version === 2 && input.bookmarks !== undefined) {
    if (!Array.isArray(input.bookmarks)) throw new Error('invalid')
    hasBookmarks = true
    bookmarks = parseBookmarkList(input.bookmarks)
  }
  const automationDiffs: AutomationDiff[] = []
  for (const field of AUTOMATION_FIELDS) {
    const differed =
      field === 'minuteLimits'
        ? !sameLimits(current.minuteLimits, incoming.minuteLimits)
        : current[field] !== incoming[field]
    if (differed) {
      automationDiffs.push({
        field,
        current: current[field],
        incoming: incoming[field],
      })
    }
  }
  return {
    version,
    incoming,
    hasBookmarks,
    bookmarks,
    counts: {
      rules: incoming.rules.length,
      glossary: incoming.glossary.length,
      bookmarks: bookmarks.length,
    },
    autoRules: incoming.rules.filter((r) => r.action === 'auto').length,
    captionSelectorRules: incoming.rules.filter((r) => !!r.captionSelector).length,
    automationDiffs,
  }
}
export function importPreferences(input: unknown, current: Settings, options?: ImportOptions): Settings {
  const { incoming } = inspectBackup(input, current)
  const mode = options?.mode ?? 'replace'
  const restoreAutomation = options?.restoreAutomation === true
  const restoreAutoRules = options?.restoreAutoRules === true
  const s = { ...incoming }
  const incomingRules = incoming.rules.map((r) =>
    restoreAutoRules
      ? r
      : {
          ...r,
          action: r.action === 'auto' ? ('manual' as const) : r.action,
          // A remote settings file cannot convert page text into an automatic caption feed.
          captionSelector: undefined,
        },
  )
  s.rules = mode === 'merge' ? mergeRules(current.rules, incomingRules) : incomingRules
  s.glossary = mode === 'merge' ? mergeGlossary(current.glossary, incoming.glossary) : incoming.glossary
  if (!restoreAutomation) {
    s.hover = current.hover
    s.hoverKey = current.hoverKey
    s.tripleSpace = current.tripleSpace
    s.subtitles = current.subtitles
    s.pageCaptions = current.pageCaptions
    s.captionPreload = current.captionPreload
    s.minuteLimits = current.minuteLimits
  }
  return s
}
export function choose<T>(s: Pick<Settings, 'locale'>, zh: T, en: T): T {
  return s.locale === 'zh' ? zh : en
}
