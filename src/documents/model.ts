import type { Lang } from '../shared/languages'
import type { OCRLanguage } from '../shared/ocr'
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
  excluded?: boolean
  display?: (text: string) => string
}
export type Mode = 'dual' | 'only'
export type Output = { content: string | Uint8Array; extension: string; mime: string }
export interface DocumentModel {
  rows: Row[]
  pages?: number
  image?: (section: number) => Promise<string>
  ocrPage?: (
    section: number,
    lang: OCRLanguage,
    progress: (fraction: number) => void,
    signal: AbortSignal,
  ) => Promise<Row[]>
  dispose?: () => void
  layoutPdf?: (
    translations: string[],
    mode: Mode,
    progress: (fraction: number) => void,
    signal: AbortSignal,
    searchable: boolean,
  ) => Promise<Output>
  serialize: (translations: string[], mode: Mode, lang: Lang) => Output
}
export const MAX_BYTES = 40 * 1024 * 1024
export const MAX_ROWS = 16000
export function checkRows(rows: Row[]) {
  if (!rows.length) throw new Error('noText')
  if (
    rows.length > MAX_ROWS ||
    rows.some((r) => r.source.length > 30000) ||
    rows.reduce((n, r) => n + r.source.length, 0) > 2000000
  )
    throw new Error('large')
}
export function outputRow(src: string, dst: string, mode: Mode, separator = '\n') {
  return !dst ? src : mode === 'only' ? dst : src + separator + dst
}
export function asText(rows: Row[], translations: string[], mode: Mode): Output {
  return {
    extension: 'txt',
    mime: 'text/plain;charset=utf-8',
    content: rows
      .map((r, i) =>
        outputRow(
          r.display?.(r.source) ?? r.source,
          r.display?.(translations[i] || '') ?? translations[i],
          mode,
        ),
      )
      .join('\n\n'),
  }
}
export function toBlob(output: Output) {
  return new Blob(
    [typeof output.content === 'string' ? output.content : Uint8Array.from(output.content)],
    { type: output.mime },
  )
}
export function htmlExport(title: string, rows: Row[], translations: string[], mode: Mode, lang: Lang) {
  const escape = (s: string) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const body = rows
    .map(({ source, section }, i) => {
      const header =
        section !== undefined && section !== rows[i - 1]?.section ? `<h2>${section}</h2>` : ''
      const label = rows[i].label ? `<small dir="ltr">${escape(rows[i].label!)}</small>` : ''
      const original =
        mode === 'dual' || !translations[i]
          ? `<p dir="auto">${escape(rows[i].display?.(source) ?? source)}</p>`
          : ''
      const target = translations[i]
        ? `<p dir="auto" lang="${lang}">${escape(rows[i].display?.(translations[i]) ?? translations[i])}</p>`
        : ''
      return header + `<section>${label}${original}${target}</section>`
    })
    .join('\n')
  return {
    extension: 'html',
    mime: 'text/html;charset=utf-8',
    content: `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(title)}</title><style>
body{font:17px/1.75 system-ui,sans-serif;margin:5vw auto;max-width:46em;padding:0 5%;overflow-wrap:anywhere;color:#193631}
h1{font-size:1.7em}h2{border-bottom:1px solid #abd3c9;color:#17816f}section{margin:1.4em 0;break-inside:avoid}
p{white-space:pre-wrap;margin:.35em 0}p+p{border-inline-start:2px solid #17816f;padding-inline-start:1em}
</style></head><body><h1>${escape(title)}</h1>${body}</body></html>`,
  }
}

export function replacePageRows(
  rows: Row[],
  values: string[],
  errors: Record<number, string>,
  page: number,
  nextPageRows: Row[],
) {
  const nextRows: Row[] = []
  const nextValues: string[] = []
  const nextErrors: Record<number, string> = {}
  let inserted = false
  for (let i = 0; i < rows.length; i++) {
    const section = rows[i].section ?? 1
    if (section === page) {
      if (!inserted) {
        for (const row of nextPageRows) {
          nextRows.push(row)
          nextValues.push('')
        }
        inserted = true
      }
      continue
    }
    if (!inserted && section > page) {
      for (const row of nextPageRows) {
        nextRows.push(row)
        nextValues.push('')
      }
      inserted = true
    }
    const targetIndex = nextRows.length
    nextRows.push(rows[i])
    nextValues.push(values[i] ?? '')
    if (errors[i]) nextErrors[targetIndex] = errors[i]
  }
  if (!inserted) {
    for (const row of nextPageRows) {
      nextRows.push(row)
      nextValues.push('')
    }
  }
  return { rows: nextRows, values: nextValues, errors: nextErrors }
}
