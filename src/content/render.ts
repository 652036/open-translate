import { addSheet } from './style'
import { languageName, normalizeLang } from '../shared/languages'
import type { Translation } from '../shared/messages'
import type { Settings } from '../shared/settings'
import { type Segment, richText } from './segments'
import { alignBioBreaks, fitTweet, postText, replaceTweetText, tweetControls, twitter } from './twitter'
import { knownSite } from './sites'
import { compact } from '../shared/text'

export interface Rendered {
  host?: HTMLElement
  restore: () => void
}

// A title or comment with one text slot does not need a wrapper. Keep the
// original element, its events and its box metrics, and respect edits on undo.
function replaceSimpleText(item: Segment, result: string) {
  if (item.nodes.length !== 1 || item.marks.length || !result.trim()) return
  let node = item.nodes[0]
  while (node instanceof HTMLElement && node.childNodes.length === 1) node = node.firstChild!
  if (!(node instanceof Text) || compact(node.data) !== item.text || /[\r\n]/.test(node.data.trim()))
    return
  const text = node
  const before = text.data
  const after =
    before.slice(0, before.length - before.trimStart().length) +
    result.trim() +
    before.slice(before.trimEnd().length)
  text.data = after
  return {
    restore() {
      if (text.data === after) text.data = before
    },
  }
}

// An inline CSS suffix keeps source labels out of copied text, native links
// and subsequent translation requests. Never use the interface language
// inherited from <html> to label an individual post.
const sourceStyle = `
  [data-ot-source]::after {
    content:attr(data-ot-source); display:inline-block; margin-inline-start:.55em;
    font:normal 12px/1.15 system-ui,sans-serif; letter-spacing:normal;
    white-space:nowrap; unicode-bidi:isolate; direction:ltr; opacity:.72;
    pointer-events:none; user-select:none; -webkit-user-select:none;
  }
`
const styledRoots = new WeakSet<Document | ShadowRoot>()
function sourceLabel(item: Segment, result: Translation, s: Settings) {
  if (!twitter || item.text === result.text || !(item.bio || item.parent.matches(postText))) return
  const lang = s.source !== 'auto' ? s.source : (result.detected ?? normalizeLang(item.parent.lang))
  if (!lang || lang === s.target) return
  return (s.locale === 'zh' ? '译自' : 'Translated from ') + languageName(lang, s.locale)
}

function labelInPlace(parent: HTMLElement, label?: string) {
  if (!label || parent.hasAttribute('data-ot-source')) return
  const root = parent.getRootNode()
  if (!(root instanceof Document || root instanceof ShadowRoot)) return
  if (!styledRoots.has(root)) {
    addSheet(root, sourceStyle)
    styledRoots.add(root)
  }
  parent.dataset.otSource = label
  return () => {
    if (parent.dataset.otSource === label) delete parent.dataset.otSource
  }
}

export function renderSegment(item: Segment, translation: Translation, s: Settings): Rendered {
  let result = translation.text
  const label = sourceLabel(item, translation, s)
  if (item.bio) result = alignBioBreaks(item, result)
  const parent = item.parent
  const only = s.mode === 'only'
  if (!twitter && knownSite && only && s.scale === 100) {
    const rendered = replaceSimpleText(item, result)
    if (rendered) return rendered
  }
  if (twitter && only && s.scale === 100) {
    const undo = replaceTweetText(item, result)
    if (undo) {
      const unlabel = labelInPlace(parent, label)
      const refold = fitTweet(parent)
      return {
        restore() {
          refold?.()
          unlabel?.()
          undo()
        },
      }
    }
  }
  const host = document.createElement('span')
  host.dataset.openTranslate = 'translation'
  host.translate = false
  host.lang = s.target
  host.dir = 'auto'
  const font = getComputedStyle(parent)
  const size = ((Number.parseFloat(font.fontSize) || 16) * s.scale) / 100
  const display = only ? 'inline' : 'block'
  if (!twitter)
    host.style.cssText = `display:${display}!important;max-width:100%!important;white-space:normal!important;overflow-wrap:anywhere!important;font-size:${size}px!important;line-height:${only ? 'inherit' : '1.65'}!important;letter-spacing:normal!important;color:inherit!important;font-family:inherit!important;font-weight:inherit!important;text-transform:none!important;flex-basis:100%;`
  if (twitter) {
    // Mixed markup or reordered runs may require a separate layer. Keep it
    // inside the source box, inheriting the native font, spacing and line height.
    host.style.cssText = `display:${display}!important;font:inherit!important;font-size:${s.scale}%!important;color:inherit!important;letter-spacing:inherit!important;white-space:normal!important;overflow-wrap:inherit!important;unicode-bidi:isolate!important`
    if (s.scale !== 100)
      host.style.setProperty(
        'line-height',
        String(Number.parseFloat(font.lineHeight) / Number.parseFloat(font.fontSize) || 1.35),
        'important',
      )
    const link = parent.querySelector('a[href]')
    if (link) host.style.setProperty('--ot-link', getComputedStyle(link).color)
    host.addEventListener('click', (event) => {
      if (event.composedPath().some((el) => el instanceof HTMLAnchorElement)) event.stopPropagation()
    })
  }
  const root = host.attachShadow({ mode: 'open' })
  addSheet(
    root,
    `
    a {color:${twitter ? 'var(--ot-link,inherit)' : 'inherit'};text-underline-offset:.15em}
    code {font: .92em monospace;background:color-mix(in srgb,currentColor 8%,transparent);padding:.07em .25em;border-radius:4px}
    .ot-formula {display:inline-block}
    svg, img {vertical-align:middle;max-width:100%}
    .text{display:${display};margin-block-start:${only ? '0' : '.35em'};--accent:${s.accent}}
    .line{border-inline-start:2px solid var(--accent);padding-inline-start:.72em}
    .tint{background:color-mix(in srgb,var(--accent) 10%,transparent);border-radius:.4em;padding:.35em .6em}
    .underline{text-decoration:underline dotted var(--accent);text-underline-offset:.28em}
    .blur{filter:blur(.25em);cursor:help;transition:filter .2s}
    .blur:is(:hover,:focus){filter:none}
    ${label ? sourceStyle : ''}
    @media print{.blur{filter:none}}
  `,
  )
  const content = document.createElement('span')
  if (twitter) content.dir = 'auto'
  if (label) content.dataset.otSource = label
  content.className = 'text ' + (only ? 'plain' : s.style)
  if (s.style === 'blur' && !only) content.tabIndex = 0
  richText(content, result, item.marks)
  root.append(content)
  const controls = twitter && parent.querySelector(tweetControls)
  parent.insertBefore(host, twitter && only ? item.nodes[0] : item.nodes.at(-1)!.nextSibling)

  // Keep original nodes and their handlers alive. Wrapping applies only to bare text runs.
  const undo: Array<() => void> = []
  if (only) {
    const shadow = parent.getRootNode() instanceof ShadowRoot
    const conceal = (node: Node) => {
      if (node instanceof Element) {
        if (controls) {
          if (node.matches(tweetControls)) return
          if (node.querySelector(tweetControls)) {
            Array.from(node.childNodes).forEach(conceal)
            return
          }
        }
        const previous = node.getAttribute('data-ot-concealed')
        node.setAttribute('data-ot-concealed', 'true')
        // The document-level stylesheet cannot cross a shadow boundary.
        if (
          shadow &&
          (node instanceof HTMLElement || node instanceof SVGElement || node instanceof MathMLElement)
        ) {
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
          if (previous === null) node.removeAttribute('data-ot-concealed')
          else node.setAttribute('data-ot-concealed', previous)
        })
      } else if (node.nodeType === Node.TEXT_NODE) {
        const wrapper = document.createElement('span')
        wrapper.dataset.otConcealed = 'true'
        wrapper.dataset.otWrapper = 'true'
        if (shadow) wrapper.style.setProperty('display', 'none', 'important')
        node.parentNode!.insertBefore(wrapper, node)
        wrapper.append(node)
        undo.push(() => {
          if (wrapper.parentNode) wrapper.replaceWith(...Array.from(wrapper.childNodes))
        })
      }
    }
    for (const node of item.nodes) if (node.parentNode === parent) conceal(node)
  }
  const refold = twitter && fitTweet(parent)
  if (refold) undo.push(refold)
  return {
    host,
    restore() {
      host.remove()
      for (const action of undo) action()
    },
  }
}
