import type { Source } from './languages'

export const ocrLanguages = {
  eng: 'English',
  chi_sim: '简体中文',
  chi_tra: '繁體中文',
  jpn: '日本語',
  kor: '한국어',
  fra: 'Français',
  deu: 'Deutsch',
  spa: 'Español',
  rus: 'Русский',
  'chi_sim+eng': '简体中文 + English',
  'chi_tra+eng': '繁體中文 + English',
  'jpn+eng': '日本語 + English',
} as const

export type OCRLanguage = keyof typeof ocrLanguages

const sourceToOCR: Partial<Record<Source, OCRLanguage>> = {
  en: 'eng',
  'zh-CN': 'chi_sim',
  'zh-TW': 'chi_tra',
  ja: 'jpn',
  ko: 'kor',
  fr: 'fra',
  de: 'deu',
  es: 'spa',
  ru: 'rus',
}

export function defaultOCRLanguage(source: Source): OCRLanguage {
  return sourceToOCR[source] ?? 'eng'
}
