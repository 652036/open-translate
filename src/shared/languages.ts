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

// Strong script evidence still works for short phrases where statistical detection often fails.
export function scriptLang(text: string): Lang | undefined {
  if (/[ぁ-ゟァ-ヿ]/u.test(text)) return 'ja'
  if (/[가-힣]/u.test(text)) return 'ko'
  if (/\p{Script=Han}/u.test(text)) return 'zh-CN'
  if (/[\u0e00-\u0e7f]/.test(text)) return 'th'
  if (/[\u0590-\u05ff]/.test(text)) return 'he'
  if (/[\u0370-\u03ff]/.test(text)) return 'el'
  if (/[\u0400-\u04ff]/.test(text)) return /[їієґ]/i.test(text) ? 'uk' : 'ru'
  if (/[\u0600-\u06ff]/.test(text)) return 'ar'
  if (/[\u0900-\u097f]/.test(text)) return 'hi'
  return undefined
}

export async function identify(text: string, hint?: string): Promise<Lang> {
  const strong = scriptLang(text)
  const fallback = normalizeLang(hint)
  if (strong === 'zh-CN' && (fallback === 'zh-TW' || fallback === 'ja')) return fallback
  if (strong === 'ja' || strong === 'ko') return strong
  try {
    if (typeof chrome === 'undefined' || !chrome.i18n?.detectLanguage) return strong ?? fallback ?? 'en'
    const { languages, isReliable } = await chrome.i18n.detectLanguage(text)
    const guessed = normalizeLang(languages[0]?.language)
    if (guessed && (isReliable || (!fallback && languages[0]?.percentage > 75))) return guessed
  } catch {
    /* Optional browser API. */
  }
  return strong ?? fallback ?? 'en'
}

export function isTargetText(text: string, target: Lang, hint?: string) {
  const page = normalizeLang(hint)
  const script = scriptLang(text)
  if (target === 'zh-CN' || target === 'zh-TW') {
    if (script !== 'zh-CN' || page === 'ja') return false
    if (page?.startsWith('zh-') && page !== target) return false
    if (target === 'zh-TW' && page !== 'zh-TW') return false
    const han = text.match(/\p{Script=Han}/gu)?.length ?? 0
    return han >= Math.max(1, (text.match(/[a-z]/gi)?.length ?? 0) / 2)
  }
  if (target === 'ja' || target === 'ko') return script === target
  return !!page && page === target && (!script || script === target)
}
