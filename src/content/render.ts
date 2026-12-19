import type { Settings } from '../shared/settings'
import { type Segment, richText } from './segments'

export interface Rendered {
  host: HTMLElement
  restore: () => void
}
export function renderSegment(item: Segment, result: string, s: Settings): Rendered {
  const host = document.createElement('span')
  host.dataset.openTranslate = 'translation'
  host.translate = false
  host.lang = s.target
  host.dir = 'auto'
  const parent = item.parent
  const inline = s.mode === 'only'
  const font = getComputedStyle(parent)
  const size = ((Number.parseFloat(font.fontSize) || 16) * s.scale) / 100
  host.style.cssText = `display:${inline ? 'inline' : 'block'}!important;max-width:100%!important;white-space:normal!important;overflow-wrap:anywhere!important;font-size:${size}px!important;line-height:${inline ? 'inherit' : '1.65'}!important;letter-spacing:normal!important;color:inherit!important;font-family:inherit!important;font-weight:inherit!important;text-transform:none!important;flex-basis:100%;`
  const root = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = `
    a {color:inherit;text-underline-offset:.15em}
    code {font: .92em monospace;background:color-mix(in srgb,currentColor 8%,transparent);padding:.07em .25em;border-radius:4px}
    .text{display:${inline ? 'inline' : 'block'};margin-block-start:${inline ? '0' : '.35em'};--accent:${s.accent}}
    .line{border-inline-start:2px solid var(--accent);padding-inline-start:.72em}
    .tint{background:color-mix(in srgb,var(--accent) 10%,transparent);border-radius:.4em;padding:.35em .6em}
    .underline{text-decoration:underline dotted var(--accent);text-underline-offset:.28em}
    .blur{filter:blur(.25em);cursor:help;transition:filter .2s}
    .blur:is(:hover,:focus){filter:none}
    @media print{.blur{filter:none}}
  `
  const content = document.createElement('span')
  content.className = 'text ' + (inline ? 'plain' : s.style)
  if (s.style === 'blur' && !inline) content.tabIndex = 0
  richText(content, result, item.marks)
  root.append(style, content)
  const tail = item.nodes.at(-1)!
  parent.insertBefore(host, tail.nextSibling)

  // Keep original nodes and their handlers alive. Wrapping applies only to bare text runs.
  const undo: Array<() => void> = []
  if (inline) {
    const shadow = parent.getRootNode() instanceof ShadowRoot
    for (const node of item.nodes) {
      if (node.parentNode !== parent) continue
      if (node instanceof HTMLElement) {
        const previous = node.getAttribute('data-ot-concealed')
        node.dataset.otConcealed = 'true'
        // The document-level stylesheet cannot cross a shadow boundary.
        if (shadow) {
          const hadStyle = node.hasAttribute('style')
          const display = node.style.getPropertyValue('display')
          const priority = node.style.getPropertyPriority('display')
          node.style.setProperty('display', 'none', 'important')
          undo.push(() => {
            if (node.style.display === 'none') {
              if (display) node.style.setProperty('display', display, priority)
              else node.style.removeProperty('display')
              if (!hadStyle && !node.getAttribute('style')) node.removeAttribute('style')
            }
          })
        }
        undo.push(() => {
          if (previous === null) delete node.dataset.otConcealed
          else node.setAttribute('data-ot-concealed', previous)
        })
      } else if (node.nodeType === Node.TEXT_NODE) {
        const wrapper = document.createElement('span')
        wrapper.dataset.otConcealed = 'true'
        wrapper.dataset.otWrapper = 'true'
        if (shadow) wrapper.style.setProperty('display', 'none', 'important')
        parent.insertBefore(wrapper, node)
        wrapper.append(node)
        undo.push(() => {
          if (wrapper.parentNode) wrapper.replaceWith(...Array.from(wrapper.childNodes))
        })
      }
    }
  }
  return {
    host,
    restore() {
      host.remove()
      for (const action of undo) action()
    },
  }
}
