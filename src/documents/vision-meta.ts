import type { MutedRows } from './model'

export type OverlayBackgroundMode = 'opaque' | 'translucent' | 'halo'
export type OverlayFontFamily = 'sans-serif' | 'serif' | 'monospace'
export type OverlayPadding = 'tight' | 'normal' | 'loose'
export type OverlayAlign = 'auto' | 'start' | 'center'

export interface OverlayStyle {
  background: OverlayBackgroundMode
  opacity: number
  fontFamily: OverlayFontFamily
  fontScale: number
  padding: OverlayPadding
  align: OverlayAlign
  backgroundColor?: string
  textColor?: string
}

export const DEFAULT_OVERLAY_STYLE: OverlayStyle = {
  background: 'opaque',
  opacity: 0.85,
  fontFamily: 'sans-serif',
  fontScale: 1,
  padding: 'normal',
  align: 'auto',
}

export interface OverlayOptions {
  style?: Partial<OverlayStyle>
  muted?: MutedRows
}

export const ocrLanguages = {
  eng: 'English',
  chi_sim: '简体中文',
  jpn: '日本語',
  kor: '한국어',
  fra: 'Français',
  deu: 'Deutsch',
  spa: 'Español',
  rus: 'Русский',
}
export type OCRLanguage = keyof typeof ocrLanguages
export type Progress = (fraction: number) => void
