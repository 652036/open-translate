import { asText, htmlExport, toBlob, type Mode, type Output, type Row } from '../documents/model'
import type { Lang } from '../shared/languages'
import { shadowHost } from './segments'

export type BilingualEntry = {
  source: string
  translation: string
  tag?: string
}

function ancestorChain(el: HTMLElement): HTMLElement[] {
  const chain: HTMLElement[] = []
  for (let cur: HTMLElement | null = el; cur; cur = shadowHost(cur)) {
    chain.push(cur)
  }
  return chain.reverse()
}

/** Compare two connected elements in composed DOM order (including open Shadow DOM). */
export function compareDomOrder(a: HTMLElement, b: HTMLElement): number {
  if (a === b) return 0
  if (typeof a.compareDocumentPosition !== 'function') return 0
  const pos = a.compareDocumentPosition(b)
  if (!(pos & Node.DOCUMENT_POSITION_DISCONNECTED)) {
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1
    return 0
  }
  const chainA = ancestorChain(a)
  const chainB = ancestorChain(b)
  const len = Math.min(chainA.length, chainB.length)
  for (let i = 0; i < len; i++) {
    if (chainA[i] !== chainB[i]) {
      const p = chainA[i].compareDocumentPosition(chainB[i])
      if (p & Node.DOCUMENT_POSITION_FOLLOWING) return -1
      if (p & Node.DOCUMENT_POSITION_PRECEDING) return 1
      return 0
    }
  }
  return chainA.length - chainB.length
}

function toRowsAndTranslations(entries: BilingualEntry[]): { rows: Row[]; translations: string[] } {
  const rows: Row[] = []
  const translations: string[] = []
  for (const entry of entries) {
    rows.push({ source: entry.source })
    translations.push(entry.translation)
  }
  return { rows, translations }
}

export function exportBilingualHtml(
  title: string,
  entries: BilingualEntry[],
  mode: Mode,
  lang: Lang,
): Output {
  const { rows, translations } = toRowsAndTranslations(entries)
  return htmlExport(title, rows, translations, mode, lang)
}

export function exportBilingualText(entries: BilingualEntry[], mode: Mode): Output {
  const { rows, translations } = toRowsAndTranslations(entries)
  return asText(rows, translations, mode)
}

function formatHeading(text: string, tag?: string) {
  const match = tag && /^h([1-6])$/i.exec(tag)
  if (!match) return text
  return '#'.repeat(Number(match[1])) + ' ' + text
}

function quoteLines(text: string) {
  return text
    .split('\n')
    .map((line) => (line ? '> ' + line : '>'))
    .join('\n')
}

export function exportBilingualMarkdown(title: string, entries: BilingualEntry[], mode: Mode): Output {
  const blocks: string[] = []
  const heading = title.trim()
  if (heading) blocks.push('# ' + heading)
  for (const { source, translation, tag } of entries) {
    if (!translation) {
      blocks.push(formatHeading(source, tag))
    } else if (mode === 'only') {
      blocks.push(formatHeading(translation, tag))
    } else {
      blocks.push(formatHeading(source, tag) + '\n\n' + quoteLines(translation))
    }
  }
  return {
    extension: 'md',
    mime: 'text/markdown;charset=utf-8',
    content: blocks.join('\n\n') + '\n',
  }
}

export function safeFilename(title: string, fallback = 'page') {
  const cleaned = title
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return cleaned || fallback
}

export function downloadOutput(output: Output, baseName: string) {
  const blob = toBlob(output)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeFilename(baseName)}.${output.extension}`
  document.documentElement.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* Fall through to execCommand fallback when document is unfocused. */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
    document.body.append(area)
    area.select()
    const ok = document.execCommand?.('copy') ?? false
    area.remove()
    return ok
  } catch {
    return false
  }
}
