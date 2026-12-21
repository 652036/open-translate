export const languages = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  ru: 'Русский',
  pt: 'Português',
  it: 'Italiano',
  ar: 'العربية',
  vi: 'Tiếng Việt',
  th: 'ไทย',
  id: 'Bahasa Indonesia',
  ms: 'Bahasa Melayu',
  hi: 'हिन्दी',
  tr: 'Türkçe',
  nl: 'Nederlands',
  pl: 'Polski',
  uk: 'Українська',
  fa: 'فارسی',
  he: 'עברית',
  el: 'Ελληνικά',
  sv: 'Svenska',
  no: 'Norsk',
  da: 'Dansk',
  fi: 'Suomi',
  cs: 'Čeština',
  ro: 'Română',
  hu: 'Magyar',
  bg: 'Български',
  ca: 'Català',
  sk: 'Slovenčina',
  sl: 'Slovenščina',
  et: 'Eesti',
  lv: 'Latviešu',
  lt: 'Lietuvių',
  hr: 'Hrvatski',
  sr: 'Српски',
  bn: 'বাংলা',
  ta: 'தமிழ்',
  te: 'తెలుగు',
  ur: 'اردو',
  ne: 'नेपाली',
  sw: 'Kiswahili',
  fil: 'Filipino',
  km: 'ខ្មែរ',
  my: 'မြန်မာ',
  mn: 'Монгол',
  ka: 'ქართული',
  is: 'Íslenska',
  af: 'Afrikaans',
  az: 'Azərbaycanca',
  uz: 'Oʻzbek',
  kk: 'Қазақша',
  ml: 'മലയാളം',
  mr: 'मराठी',
  eu: 'Euskara',
  gl: 'Galego',
} as const
export type Lang = keyof typeof languages
export type Source = Lang | 'auto'
export const langCodes = Object.keys(languages) as Lang[]

export function languageName(id: Source, locale: 'zh' | 'en') {
  if (id === 'auto') return locale === 'zh' ? '自动检测' : 'Detect language'
  if (id === 'zh-CN') return locale === 'zh' ? '简体中文' : 'Chinese (Simplified)'
  if (id === 'zh-TW') return locale === 'zh' ? '繁体中文' : 'Chinese (Traditional)'
  if (typeof Intl.DisplayNames !== 'function') return languages[id]
  const names = new Intl.DisplayNames([locale], { type: 'language' })
  return names.of(id) ?? languages[id]
}

export function normalizeLang(code?: string): Lang | undefined {
  const name = code?.trim().toLowerCase().replaceAll('_', '-') || ''
  if (/^zh(?:-|$)/.test(name)) return /^zh-(?:hant|tw|hk|mo)/.test(name) ? 'zh-TW' : 'zh-CN'
  const short = name.split('-')[0]
  if (short === 'iw') return 'he'
  if (short === 'nb' || short === 'nn') return 'no'
  if (short === 'tl') return 'fil'
  return Object.hasOwn(languages, short) ? (short as Lang) : undefined
}

type ScriptFamily =
  | 'kana'
  | 'hangul'
  | 'han'
  | 'cyrillic'
  | 'arabic'
  | 'devanagari'
  | 'thai'
  | 'hebrew'
  | 'greek'
  | 'latin'

type ScriptProfile = Record<ScriptFamily, number> & { total: number }

const SCRIPT_PATTERNS: Record<ScriptFamily, RegExp> = {
  kana: /(?=\p{L})(?:\p{Script=Hiragana}|\p{Script=Katakana}|ー)/gu,
  hangul: /(?=\p{L})\p{Script=Hangul}/gu,
  han: /(?=\p{L})\p{Script=Han}/gu,
  cyrillic: /(?=\p{L})\p{Script=Cyrillic}/gu,
  arabic: /(?=\p{L})\p{Script=Arabic}/gu,
  devanagari: /(?=\p{L})\p{Script=Devanagari}/gu,
  thai: /(?=\p{L})\p{Script=Thai}/gu,
  hebrew: /(?=\p{L})\p{Script=Hebrew}/gu,
  greek: /(?=\p{L})\p{Script=Greek}/gu,
  latin: /(?=\p{L})\p{Script=Latin}/gu,
}

const SCRIPT_LANGS: Record<ScriptFamily, ReadonlySet<Lang>> = {
  kana: new Set<Lang>(['ja']),
  hangul: new Set<Lang>(['ko']),
  han: new Set<Lang>(['zh-CN', 'zh-TW', 'ja']),
  cyrillic: new Set<Lang>(['ru', 'uk', 'bg', 'sr', 'mn', 'kk']),
  arabic: new Set<Lang>(['ar', 'fa', 'ur']),
  devanagari: new Set<Lang>(['hi', 'ne', 'mr']),
  thai: new Set<Lang>(['th']),
  hebrew: new Set<Lang>(['he']),
  greek: new Set<Lang>(['el']),
  latin: new Set<Lang>([
    'en',
    'es',
    'fr',
    'de',
    'pt',
    'it',
    'vi',
    'id',
    'ms',
    'tr',
    'nl',
    'pl',
    'sv',
    'no',
    'da',
    'fi',
    'cs',
    'ro',
    'hu',
    'ca',
    'sk',
    'sl',
    'et',
    'lv',
    'lt',
    'hr',
    'sw',
    'fil',
    'is',
    'af',
    'az',
    'uz',
    'eu',
    'gl',
  ]),
}

const SINGLE_SCRIPT_LANG: Partial<Record<ScriptFamily, Lang>> = {
  kana: 'ja',
  hangul: 'ko',
  thai: 'th',
  hebrew: 'he',
  greek: 'el',
}

const MAJORITY_SCRIPTS: readonly ScriptFamily[] = [
  'cyrillic',
  'arabic',
  'devanagari',
  'thai',
  'hebrew',
  'greek',
  'latin',
]

function countLetters(text: string, pattern: RegExp) {
  return text.match(pattern)?.length ?? 0
}

function scriptProfile(text: string): ScriptProfile {
  return {
    kana: countLetters(text, SCRIPT_PATTERNS.kana),
    hangul: countLetters(text, SCRIPT_PATTERNS.hangul),
    han: countLetters(text, SCRIPT_PATTERNS.han),
    cyrillic: countLetters(text, SCRIPT_PATTERNS.cyrillic),
    arabic: countLetters(text, SCRIPT_PATTERNS.arabic),
    devanagari: countLetters(text, SCRIPT_PATTERNS.devanagari),
    thai: countLetters(text, SCRIPT_PATTERNS.thai),
    hebrew: countLetters(text, SCRIPT_PATTERNS.hebrew),
    greek: countLetters(text, SCRIPT_PATTERNS.greek),
    latin: countLetters(text, SCRIPT_PATTERNS.latin),
    total: countLetters(text, /\p{L}/gu),
  }
}

function dominantScript(text: string): ScriptFamily | undefined {
  const counts = scriptProfile(text)
  const { kana, hangul, han, total } = counts
  if (total === 0) return undefined
  const ja = kana > 0 ? kana + han : 0
  if (ja > 0 && ja >= Math.max(1, (total - ja) / 2) && ja >= hangul) return 'kana'
  if (hangul > 0 && hangul >= Math.max(1, (total - hangul) / 2) && hangul >= han) return 'hangul'
  if (han > 0 && han >= Math.max(1, (total - han) / 2)) return 'han'
  for (const family of MAJORITY_SCRIPTS) {
    if (counts[family] * 2 > total) return family
  }
  return undefined
}

function isScriptCompatible(script: ScriptFamily, lang: Lang) {
  return SCRIPT_LANGS[script].has(lang)
}

function scriptDefault(script: ScriptFamily | undefined, text: string): Lang | undefined {
  if (!script || script === 'latin') return undefined
  const single = SINGLE_SCRIPT_LANG[script]
  if (single) return single
  if (script === 'han') return 'zh-CN'
  if (script === 'cyrillic') return /[їієґ]/i.test(text) ? 'uk' : 'ru'
  if (script === 'arabic') return 'ar'
  if (script === 'devanagari') return 'hi'
  return undefined
}

// Strong script evidence still works for short phrases where statistical detection often fails.
export function scriptLang(text: string): Lang | undefined {
  return scriptDefault(dominantScript(text), text)
}

export async function identify(text: string, hint?: string): Promise<Lang> {
  const script = dominantScript(text)
  const fallback = normalizeLang(hint)
  const single = script ? SINGLE_SCRIPT_LANG[script] : undefined
  if (single) return single
  if (script === 'han' && (fallback === 'zh-TW' || fallback === 'ja')) return fallback
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n?.detectLanguage) {
      const { languages, isReliable } = await chrome.i18n.detectLanguage(text)
      const guessed = normalizeLang(languages[0]?.language)
      if (guessed && (isReliable || (!fallback && languages[0]?.percentage > 75))) return guessed
    }
  } catch {
    /* Optional browser API. */
  }
  if (fallback && (!script || isScriptCompatible(script, fallback))) return fallback
  return scriptDefault(script, text) ?? 'en'
}

export function isTargetText(text: string, target: Lang, hint?: string) {
  const page = normalizeLang(hint)
  const script = dominantScript(text)
  if (target === 'zh-CN' || target === 'zh-TW') {
    if (script !== 'han' || page === 'ja') return false
    if (page?.startsWith('zh-') && page !== target) return false
    if (target === 'zh-TW' && page !== 'zh-TW') return false
    return true
  }
  if (target === 'ja') return script === 'kana' || (page === 'ja' && script === 'han')
  if (target === 'ko') return script === 'hangul'
  return !!page && page === target && (!script || isScriptCompatible(script, target))
}
