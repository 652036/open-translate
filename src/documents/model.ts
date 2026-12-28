import type { Lang } from '../shared/languages'
import type { OverlayStyle } from './vision'
export type MutedRows = ReadonlySet<number> | readonly boolean[]
export function isRowMuted(muted: MutedRows | undefined, index: number) {
  if (!muted) return false
  return Array.isArray(muted) ? Boolean(muted[index]) : (muted as ReadonlySet<number>).has(index)
}
export type ExportOptions = {
  rows?: Row[]
  muted?: MutedRows
}
export type LayoutPdfLayout = 'spread' | 'interleaved'
export type LayoutPdfQuality = 'compact' | 'balanced' | 'high'
export type LayoutPdfOptions = ExportOptions & {
  style?: Partial<OverlayStyle>
  layout?: LayoutPdfLayout
  quality?: LayoutPdfQuality
}
export type ReflowLayout = 'stacked' | 'columns'
export type ReflowOrder = 'source-first' | 'translation-first'
export type ReflowFontSize = 'compact' | 'normal' | 'large'
export type ReflowLineWidth = 'narrow' | 'normal' | 'wide'
export type ReflowExportOptions = {
  layout?: ReflowLayout
  order?: ReflowOrder
  fontSize?: ReflowFontSize
  lineWidth?: ReflowLineWidth
}
export interface Box {
  x: number
  y: number
  width: number
  height: number
  lineHeight?: number
}
export type SearchLine = { text: string; box: Box }
export type Row = {
  source: string
  section?: number
  box?: Box
  lines?: SearchLine[]
  label?: string
  display?: (text: string) => string
}
export type Mode = 'dual' | 'only'
export type Output = { content: string | Uint8Array; extension: string; mime: string }
export interface DocumentModel {
  rows: Row[]
  pages?: number
  image?: (section: number, signal?: AbortSignal) => Promise<string>
  dispose?: () => void
  layoutPdf?: (
    translations: string[],
    mode: Mode,
    progress: (fraction: number) => void,
    signal: AbortSignal,
    searchable: boolean,
    options?: LayoutPdfOptions,
  ) => Promise<Output>
  serialize: (
    translations: string[],
    mode: Mode,
    lang: Lang,
    signal?: AbortSignal,
    options?: ExportOptions,
  ) => Output | Promise<Output>
}
export const MAX_BYTES = 40 * 1024 * 1024
export const MAX_ROWS = 16000
export const MAX_ROW_CHARS = 30000
export const MAX_TOTAL_CHARS = 2000000
export function createRowLimiter() {
  let count = 0
  let total = 0
  return {
    add(source: string) {
      count++
      total += source.length
      if (count > MAX_ROWS || source.length > MAX_ROW_CHARS || total > MAX_TOTAL_CHARS)
        throw new Error('large')
    },
    finish() {
      if (!count) throw new Error('noText')
    },
  }
}
export function checkRows(rows: Row[]) {
  if (!rows.length) throw new Error('noText')
  if (
    rows.length > MAX_ROWS ||
    rows.some((r) => r.source.length > MAX_ROW_CHARS) ||
    rows.reduce((n, r) => n + r.source.length, 0) > MAX_TOTAL_CHARS
  )
    throw new Error('large')
}
export function outputRow(src: string, dst: string, mode: Mode, separator = '\n') {
  return !dst ? src : mode === 'only' ? dst : src + separator + dst
}
export function asText(rows: Row[], translations: string[], mode: Mode, muted?: MutedRows): Output {
  const parts: string[] = []
  for (let i = 0; i < rows.length; i++) {
    if (isRowMuted(muted, i)) continue
    const r = rows[i]
    parts.push(
      outputRow(
        r.display?.(r.source) ?? r.source,
        r.display?.(translations[i] || '') ?? translations[i],
        mode,
      ),
    )
  }
  return {
    extension: 'txt',
    mime: 'text/plain;charset=utf-8',
    content: parts.join('\n\n'),
  }
}
export function toBlob(output: Output) {
  const part: BlobPart =
    typeof output.content === 'string'
      ? output.content
      : output.content.buffer instanceof ArrayBuffer
        ? (output.content as Uint8Array<ArrayBuffer>)
        : Uint8Array.from(output.content)
  return new Blob([part], { type: output.mime })
}
const REFLOW_FONTS: Record<ReflowFontSize, string> = {
  compact: '15px/1.6',
  normal: '17px/1.75',
  large: '20px/1.85',
}
const REFLOW_WIDTHS: Record<ReflowLayout, Record<ReflowLineWidth, string>> = {
  stacked: { narrow: '36em', normal: '46em', wide: '62em' },
  columns: { narrow: '54em', normal: '68em', wide: '86em' },
}
export function htmlExport(
  title: string,
  rows: Row[],
  translations: string[],
  mode: Mode,
  lang: Lang,
  muted?: MutedRows,
  options?: ReflowExportOptions,
) {
  const layout: ReflowLayout = options?.layout ?? 'stacked'
  const order: ReflowOrder = options?.order ?? 'source-first'
  const fontSize: ReflowFontSize = options?.fontSize ?? 'normal'
  const lineWidth: ReflowLineWidth = options?.lineWidth ?? 'normal'
  const escape = (s: string) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const entries = rows.map((row, i) => ({ row, i })).filter(({ i }) => !isRowMuted(muted, i))
  const body = entries
    .map(({ row, i }, idx) => {
      const { source, section } = row
      const header =
        section !== undefined && section !== entries[idx - 1]?.row.section ? `<h2>${section}</h2>` : ''
      const label = row.label ? `<small dir="ltr">${escape(row.label)}</small>` : ''
      const original =
        mode === 'dual' || !translations[i]
          ? `<p dir="auto">${escape(row.display?.(source) ?? source)}</p>`
          : ''
      const target = translations[i]
        ? `<p dir="auto" lang="${lang}">${escape(row.display?.(translations[i]) ?? translations[i])}</p>`
        : ''
      const pair = order === 'translation-first' ? `${target}${original}` : `${original}${target}`
      return header + `<section>${label}${pair}</section>`
    })
    .join('\n')
  const columnsCss =
    layout === 'columns'
      ? `\nsection{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.4em 1.5em;align-items:start}section>small,section>p:only-of-type{grid-column:1/-1}section>p{margin:0}\n@media(max-width:640px){section{display:block}section>p{margin:.35em 0}}`
      : ''
  return {
    extension: 'html',
    mime: 'text/html;charset=utf-8',
    content: `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(title)}</title><style>
body{font:${REFLOW_FONTS[fontSize]} system-ui,sans-serif;margin:5vw auto;max-width:${REFLOW_WIDTHS[layout][lineWidth]};padding:0 5%;overflow-wrap:anywhere;color:#193631}
h1{font-size:1.7em}h2{border-bottom:1px solid #abd3c9;color:#17816f}section{margin:1.4em 0;break-inside:avoid}
p{white-space:pre-wrap;margin:.35em 0}p+p{border-inline-start:2px solid #17816f;padding-inline-start:1em}${columnsCss}
</style></head><body><h1>${escape(title)}</h1>${body}</body></html>`,
  }
}
