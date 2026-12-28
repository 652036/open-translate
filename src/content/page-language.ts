import { hasWords } from '../shared/text-utils'

const SAMPLE_EXCLUDED = [
  '[data-open-translate]',
  'head',
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'math',
  'iframe',
  'object',
  'canvas',
  'audio',
  'video',
  'pre',
  'code',
  'kbd',
  'samp',
  'textarea',
  'input',
  'select',
  'option',
  'datalist',
  '[role=textbox]',
  '[contenteditable]:not([contenteditable=false])',
  '[hidden]',
  '[inert]',
  '[aria-hidden=true]',
  '.sr-only',
  '.visually-hidden',
].join(',')

function isHiddenElement(el: Element): boolean {
  if (el instanceof HTMLElement && el.hidden) return true
  if (typeof getComputedStyle !== 'function') return false
  try {
    const style = getComputedStyle(el)
    return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
  } catch {
    return false
  }
}

function collectSample(root: Node, maxChars: number, maxNodes: number): string {
  const parts: string[] = []
  let total = 0
  let visited = 0
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (visited < maxNodes && total < maxChars) {
    const node = walker.nextNode()
    if (!node) break
    visited++
    const parent = node.parentElement
    if (!parent) continue
    if (parent.closest(SAMPLE_EXCLUDED)) continue
    if (isHiddenElement(parent)) continue
    const text = (node.nodeValue ?? '').replace(/\s+/g, ' ').trim()
    if (!text || !hasWords(text)) continue
    const remaining = maxChars - total
    const slice = text.length > remaining ? text.slice(0, remaining) : text
    parts.push(slice)
    total += slice.length + 1
  }
  return parts.join(' ').trim()
}

export function samplePageText(maxChars = 1200, maxNodes = 300): string {
  if (typeof document === 'undefined' || !document.body) return ''
  const primary = document.querySelector('main,[role="main"],article')
  if (primary && !primary.closest(SAMPLE_EXCLUDED) && !isHiddenElement(primary)) {
    const focused = collectSample(primary, maxChars, maxNodes)
    if (focused.length >= 80) return focused
  }
  return collectSample(document.body, maxChars, maxNodes)
}
