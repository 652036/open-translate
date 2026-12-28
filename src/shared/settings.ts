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
export const translationFonts = ['inherit', 'sans', 'serif', 'mono'] as const
export type TranslationFont = (typeof translationFonts)[number]
export const defaultLineHeight = 1.65

export function fontFamilyStack(font: TranslationFont): string {
  switch (font) {
    case 'sans':
      return "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', system-ui, sans-serif"
    case 'serif':
      return "Georgia, 'Times New Roman', 'Songti SC', 'Noto Serif CJK SC', 'SimSun', serif"
    case 'mono':
      return "ui-monospace, 'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace"
    default:
      return 'inherit'
  }
}

export function hasCustomTypography(
  s: Pick<Settings, 'textColor' | 'textOpacity' | 'fontFamily' | 'lineHeight'>,
): boolean {
  return (
    s.textColor !== 'inherit' ||
    s.textOpacity !== 100 ||
    s.fontFamily !== 'inherit' ||
    s.lineHeight !== defaultLineHeight
  )
}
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
  textColor: string
  textOpacity: number
  fontFamily: TranslationFont
  lineHeight: number
  paragraphSpacing: number
  tintOpacity: number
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
    textColor: 'inherit',
    textOpacity: 100,
    fontFamily: 'inherit',
    lineHeight: defaultLineHeight,
    paragraphSpacing: 0.35,
    tintOpacity: 10,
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
    shortcuts: { enabled: true, bindings: {} },
  }
}
function pick<T extends string>(list: readonly T[], value: unknown, fallback: T): T {
  return list.includes(value as T) ? (value as T) : fallback
}
function clamp(value: unknown, min: number, max: number, fallback = 100) {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value as number))) : fallback
}
function clampDecimal(value: unknown, min: number, max: number, fallback: number) {
  if (!Number.isFinite(value)) return fallback
  const clamped = Math.max(min, Math.min(max, value as number))
  return Math.round(clamped * 100) / 100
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
  result.textColor =
    value.textColor === 'inherit'
      ? 'inherit'
      : typeof value.textColor === 'string' && /^#[0-9a-f]{6}$/i.test(value.textColor)
        ? value.textColor
        : result.textColor
  result.textOpacity = clamp(value.textOpacity, 50, 100, result.textOpacity)
  result.fontFamily = pick(translationFonts, value.fontFamily, result.fontFamily)
  result.lineHeight = clampDecimal(value.lineHeight, 1.2, 2.2, result.lineHeight)
  result.paragraphSpacing = clampDecimal(value.paragraphSpacing, 0, 1.2, result.paragraphSpacing)
  result.tintOpacity = clamp(value.tintOpacity, 5, 30, result.tintOpacity)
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
