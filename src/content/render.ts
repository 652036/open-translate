import { addSheet } from './style'
import { languageName, normalizeLang } from '../shared/languages'
import type { Translation } from '../shared/messages'
import type { Settings } from '../shared/settings'
import { type Segment, richText } from './segments'
import {
  alignTweetBreaks,
  fitTweet,
  postText,
  replaceTweetText,
  tweetControls,
  twitter,
} from './twitter'
import { compact } from '../shared/text-utils'

export interface Rendered {
  host?: HTMLElement
  intact?: () => boolean
  restore: () => void
}

const originalTexts = new WeakMap<Text, string>()

type ParentLayout = {
  isGrid: boolean
  isFlexRow: boolean
  isFlexNowrap: boolean
  isClamped: boolean
  placeAfter: boolean
  count: number
  restoreWrap?: () => void
  restoreUnclamp?: () => void
}

const parentLayouts = new WeakMap<HTMLElement, ParentLayout>()
const hostIndices = new WeakMap<HTMLElement, number>()
const hostOwners = new WeakMap<HTMLElement, HTMLElement>()
const mirroredAttrs = ['hidden', 'inert', 'aria-hidden'] as const

export function syncSiblingAttrs(parent: HTMLElement, host: HTMLElement) {
  if (!parent.parentElement || host.parentElement !== parent.parentElement) return
  for (const attr of mirroredAttrs) {
    const value = parent.getAttribute(attr)
    if (value === null) host.removeAttribute(attr)
    else host.setAttribute(attr, value)
  }
  const hiddenValue = parent.getAttribute('hidden')
  if (hiddenValue !== null && hiddenValue !== 'until-found') {
    host.style.setProperty('display', 'none', 'important')
  } else {
    host.style.setProperty('display', 'block', 'important')
  }
}

const unsafeOuterTags = new Set([
  'HTML',
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR',
  'COLGROUP',
  'UL',
  'OL',
  'DL',
  'SELECT',
])

function canInsertAfter(parent: HTMLElement, parentStyle: CSSStyleDeclaration) {
  const outer = parent.parentElement
  if (!outer || parent === document.body || unsafeOuterTags.has(outer.tagName)) return false
  if (parentStyle.position === 'absolute' || parentStyle.position === 'fixed') return false
  const outerStyle = getComputedStyle(outer)
  const outerDisplay = outerStyle.display
  if (outerDisplay === 'block' || outerDisplay === 'flow-root' || outerDisplay === 'list-item') {
    return true
  }
  if (
    (outerDisplay === 'flex' || outerDisplay === 'inline-flex') &&
    (outerStyle.flexDirection === 'column' || outerStyle.flexDirection === 'column-reverse')
  ) {
    return true
  }
  return false
}

function insertAfterParent(parent: HTMLElement, host: HTMLElement, index?: number) {
  const outer = parent.parentElement!
  let after: Node | null = parent.nextSibling
  while (after instanceof HTMLElement && after.dataset.openTranslate === 'translation') {
    if (hostOwners.get(after) !== parent) break
    if (index !== undefined) {
      const existing = hostIndices.get(after)
      if (existing !== undefined && existing > index) break
    }
    after = after.nextSibling
  }
  outer.insertBefore(host, after)
}

function insertInParent(parent: HTMLElement, host: HTMLElement, index?: number) {
  if (index !== undefined) {
    for (let cur = parent.firstChild; cur; cur = cur.nextSibling) {
      if (
        cur instanceof HTMLElement &&
        cur.dataset.openTranslate === 'translation' &&
        hostOwners.get(cur) === parent
      ) {
        const existing = hostIndices.get(cur)
        if (existing !== undefined && existing > index) {
          parent.insertBefore(host, cur)
          return
        }
      }
    }
  }
  parent.append(host)
}

// A title or comment with one text slot does not need a wrapper. Keep the
// original element, its events and its box metrics, and respect edits on undo.
function simpleTextNode(item: Segment, result: string) {
  if (item.nodes.length !== 1 || item.marks.length || !result.trim()) return
  let node = item.nodes[0]
  while (node instanceof HTMLElement && node.childNodes.length === 1) node = node.firstChild!
  if (!(node instanceof Text) || compact(node.data) !== item.text || /[\r\n]/.test(node.data.trim()))
    return
  return node
}

function replaceSimpleText(item: Segment, result: string) {
  const text = simpleTextNode(item, result)
  if (!text) return
  const before = originalTexts.get(text) ?? text.data
  originalTexts.set(text, before)
  const after =
    before.slice(0, before.length - before.trimStart().length) +
    result.trim() +
    before.slice(before.trimEnd().length)
  text.data = after
  let restored = false
  return {
    intact() {
      if (restored || !text.isConnected || text.data !== after) return false
      let cur: Node = item.nodes[0]
      while (cur instanceof HTMLElement && cur.childNodes.length === 1) cur = cur.firstChild!
      return cur === text
    },
    restore() {
      restored = true
      const stored = originalTexts.get(text)
      originalTexts.delete(text)
      if (stored !== undefined && text.data === after) text.data = stored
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

const segmentStyle = `
  a {color:inherit;text-underline-offset:.15em}
  .twitter a {color:var(--ot-link,inherit)}
  code {font: .92em monospace;background:color-mix(in srgb,currentColor 8%,transparent);padding:.07em .25em;border-radius:4px}
  .text{display:block;margin-block-start:.35em}
  .text.only{display:inline;margin-block-start:0}
  .line{border-inline-start:2px solid var(--accent);padding-inline-start:.72em}
  .tint{background:color-mix(in srgb,var(--accent) 10%,transparent);border-radius:.4em;padding:.35em .6em}
  .underline{text-decoration:underline dotted var(--accent);text-underline-offset:.28em}
  .blur{filter:blur(.25em);cursor:help;transition:filter .2s}
  .blur:is(:hover,:focus){filter:none}
  ${sourceStyle}
  @media print{.blur{filter:none}}
`

const unclampStyle = `
  [data-ot-unclamp='true'] {
    -webkit-line-clamp: unset !important;
    line-clamp: unset !important;
    max-height: none !important;
  }
`
const unclampProps = [
  ['-webkit-line-clamp', 'unset'],
  ['line-clamp', 'unset'],
  ['max-height', 'none'],
] as const
const unclampRootMode = new WeakMap<ShadowRoot, 'adopted' | 'inline'>()

function hasPositiveLineClamp(value: string | undefined) {
  const lines = Number.parseInt(value ?? '', 10)
  return Number.isFinite(lines) && lines > 0
}

function isClampedParent(style: CSSStyleDeclaration) {
  const lineClamp = (style as CSSStyleDeclaration & { lineClamp?: string }).lineClamp
  if (
    hasPositiveLineClamp(style.webkitLineClamp) ||
    hasPositiveLineClamp(style.getPropertyValue?.('-webkit-line-clamp')) ||
    hasPositiveLineClamp(lineClamp) ||
    hasPositiveLineClamp(style.getPropertyValue?.('line-clamp'))
  ) {
    return true
  }
  const maxHeight = Number.parseFloat(style.maxHeight || style.getPropertyValue?.('max-height') || '')
  const overflowY = style.overflowY || style.getPropertyValue?.('overflow-y') || ''
  return Number.isFinite(maxHeight) && maxHeight > 0 && (overflowY === 'hidden' || overflowY === 'clip')
}

function unclampParent(parent: HTMLElement) {
  const prevAttr = parent.getAttribute('data-ot-unclamp')
  parent.dataset.otUnclamp = 'true'
  const root = parent.getRootNode()
  let restoreInline: (() => void) | undefined
  if (root instanceof ShadowRoot) {
    let mode = unclampRootMode.get(root)
    if (!mode) {
      mode = addSheet(root, unclampStyle) ? 'adopted' : 'inline'
      unclampRootMode.set(root, mode)
    }
    if (mode === 'inline') {
      const hadStyle = parent.hasAttribute('style')
      const saved = unclampProps.map(([prop, value]) => ({
        prop,
        value,
        prev: parent.style.getPropertyValue(prop),
        priority: parent.style.getPropertyPriority(prop),
      }))
      for (const { prop, value } of saved) parent.style.setProperty(prop, value, 'important')
      restoreInline = () => {
        for (const { prop, value, prev, priority } of saved) {
          if (parent.style.getPropertyValue(prop) === value) {
            if (prev) parent.style.setProperty(prop, prev, priority)
            else parent.style.removeProperty(prop)
          }
        }
        if (!hadStyle && !parent.getAttribute('style')) parent.removeAttribute('style')
      }
    }
  }
  return () => {
    if (parent.getAttribute('data-ot-unclamp') === 'true') {
      if (prevAttr === null) delete parent.dataset.otUnclamp
      else parent.setAttribute('data-ot-unclamp', prevAttr)
    }
    restoreInline?.()
  }
}

type MeasuredLayout = Omit<ParentLayout, 'count' | 'restoreWrap' | 'restoreUnclamp'>

export interface PreparedSegment {
  item: Segment
  result: string
  label?: string
  s: Settings
  index?: number
  only: boolean
  simpleText: boolean
  size: number
  twitterLineHeight?: string
  linkColor?: string
  layout?: MeasuredLayout
}

export function measureSegment(
  item: Segment,
  translation: Translation,
  s: Settings,
  index?: number,
): PreparedSegment {
  let result = translation.text
  const label = sourceLabel(item, translation, s)
  if (twitter || item.bio) result = alignTweetBreaks(item, result)
  const parent = item.parent
  const only = s.mode === 'only'
  if (!twitter && only && s.scale === 100 && simpleTextNode(item, result)) {
    return { item, result, label, s, index, only, simpleText: true, size: 16 }
  }
  const font = getComputedStyle(parent)
  const fontSize = Number.parseFloat(font.fontSize) || 16
  const size = (fontSize * s.scale) / 100
  let layout: MeasuredLayout | undefined
  if (!twitter && !only) {
    const existing = parentLayouts.get(parent)
    if (existing) {
      layout = {
        isGrid: existing.isGrid,
        isFlexRow: existing.isFlexRow,
        isFlexNowrap: existing.isFlexNowrap,
        isClamped: existing.isClamped,
        placeAfter: existing.placeAfter,
      }
    } else {
      const parentDisplay = font.display
      const grid = parentDisplay === 'grid' || parentDisplay === 'inline-grid'
      const flex = parentDisplay === 'flex' || parentDisplay === 'inline-flex'
      const flexRow = flex && font.flexDirection !== 'column' && font.flexDirection !== 'column-reverse'
      const flexNowrap = flexRow && font.flexWrap === 'nowrap'
      const clamped = isClampedParent(font)
      layout = {
        isGrid: grid,
        isFlexRow: flexRow,
        isFlexNowrap: flexNowrap,
        isClamped: clamped,
        placeAfter: (grid || flexNowrap || clamped) && canInsertAfter(parent, font),
      }
    }
  }
  let twitterLineHeight: string | undefined
  let linkColor: string | undefined
  if (twitter) {
    if (s.scale !== 100) {
      twitterLineHeight = String(
        Number.parseFloat(font.lineHeight) / Number.parseFloat(font.fontSize) || 1.35,
      )
    }
    const link = parent.querySelector('a[href]')
    if (link) linkColor = getComputedStyle(link).color
  }
  return {
    item,
    result,
    label,
    s,
    index,
    only,
    simpleText: false,
    size,
    twitterLineHeight,
    linkColor,
    layout,
  }
}

export function commitSegment(prepared: PreparedSegment): Rendered {
  const { item, result, label, s, index, only, size, twitterLineHeight, linkColor } = prepared
  const parent = item.parent
  if (prepared.simpleText) {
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
  const display = only ? 'inline' : 'block'
  const undo: Array<() => void> = []
  let isGrid = false
  let isFlexRow = false
  let isFlexNowrap = false
  let isClamped = false
  let placeAfter = false
  if (!twitter && !only && prepared.layout) {
    let layout = parentLayouts.get(parent)
    if (!layout) {
      layout = { ...prepared.layout, count: 0 }
      parentLayouts.set(parent, layout)
    }
    ;({ isGrid, isFlexRow, isFlexNowrap, isClamped, placeAfter } = layout)
    layout.count++
    const trackedLayout = layout
    undo.push(() => {
      if (parentLayouts.get(parent) !== trackedLayout) return
      trackedLayout.count--
      if (trackedLayout.count <= 0) {
        trackedLayout.restoreUnclamp?.()
        trackedLayout.restoreWrap?.()
        parentLayouts.delete(parent)
      }
    })
  }
  let layoutStyle = ''
  if (!placeAfter) {
    if (isGrid) {
      layoutStyle = 'grid-column:1 / -1!important;'
    } else if (isFlexNowrap) {
      layoutStyle = 'flex-basis:100%!important;flex-shrink:0!important;'
      const trackedLayout = parentLayouts.get(parent)
      if (trackedLayout && !trackedLayout.restoreWrap) {
        const hadStyle = parent.hasAttribute('style')
        const prevWrap = parent.style.getPropertyValue('flex-wrap')
        const prevPriority = parent.style.getPropertyPriority('flex-wrap')
        parent.style.setProperty('flex-wrap', 'wrap', 'important')
        trackedLayout.restoreWrap = () => {
          if (parent.style.getPropertyValue('flex-wrap') === 'wrap') {
            if (prevWrap) parent.style.setProperty('flex-wrap', prevWrap, prevPriority)
            else parent.style.removeProperty('flex-wrap')
            if (!hadStyle && !parent.getAttribute('style')) parent.removeAttribute('style')
          }
        }
      }
    } else if (isFlexRow) {
      layoutStyle = 'flex-basis:100%;'
    }
    if (isClamped) {
      const trackedLayout = parentLayouts.get(parent)
      if (trackedLayout && !trackedLayout.restoreUnclamp) {
        trackedLayout.restoreUnclamp = unclampParent(parent)
      }
    }
  }
  if (!twitter)
    host.style.cssText = `display:${display}!important;max-width:100%!important;white-space:normal!important;overflow-wrap:anywhere!important;font-size:${size}px!important;line-height:${only ? 'inherit' : '1.65'}!important;letter-spacing:normal!important;color:inherit!important;font-family:inherit!important;font-weight:inherit!important;text-transform:none!important;${layoutStyle}`
  if (twitter) {
    // Mixed markup or reordered runs may require a separate layer. Keep it
    // inside the source box, inheriting the native font, spacing and line height.
    host.style.cssText = `display:${display}!important;font:inherit!important;font-size:${s.scale}%!important;color:inherit!important;letter-spacing:inherit!important;white-space:normal!important;overflow-wrap:inherit!important;unicode-bidi:isolate!important`
    if (twitterLineHeight) host.style.setProperty('line-height', twitterLineHeight, 'important')
    if (linkColor) host.style.setProperty('--ot-link', linkColor)
    host.addEventListener('click', (event) => {
      if (event.composedPath().some((el) => el instanceof HTMLAnchorElement)) event.stopPropagation()
    })
  }
  const root = host.attachShadow({ mode: 'open' })
  addSheet(root, segmentStyle)
  const content = document.createElement('span')
  if (twitter) content.dir = 'auto'
  if (label) content.dataset.otSource = label
  content.className = 'text ' + (only ? 'only plain' : s.style) + (twitter ? ' twitter' : '')
  content.style.setProperty('--accent', s.accent)
  if (s.style === 'blur' && !only) content.tabIndex = 0
  richText(content, result, item.marks)
  root.append(content)
  hostOwners.set(host, parent)
  if (index !== undefined) hostIndices.set(host, index)
  const controls = twitter && parent.querySelector(tweetControls)
  if (placeAfter) {
    insertAfterParent(parent, host, index)
    syncSiblingAttrs(parent, host)
  } else if (isGrid || isFlexNowrap) {
    insertInParent(parent, host, index)
  } else {
    parent.insertBefore(host, twitter && only ? item.nodes[0] : item.nodes.at(-1)!.nextSibling)
  }

  const checks: Array<() => boolean> = []
  // Keep original nodes, parentage and event handlers alive without reparenting text nodes.
  if (only) {
    checks.push(() => host.isConnected && host.parentNode === parent)
    const shadow = parent.getRootNode() instanceof ShadowRoot
    const conceal = (node: Node) => {
      if (node instanceof HTMLElement) {
        if (controls) {
          if (node.matches(tweetControls)) return
          if (node.querySelector(tweetControls)) {
            Array.from(node.childNodes).forEach(conceal)
            return
          }
        }
        const previous = node.getAttribute('data-ot-concealed')
        node.dataset.otConcealed = 'true'
        const expectedText = node.textContent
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
        checks.push(
          () =>
            node.isConnected &&
            node.dataset.otConcealed === 'true' &&
            (!shadow || node.style.display === 'none') &&
            node.textContent === expectedText,
        )
        undo.push(() => {
          if (previous === null) delete node.dataset.otConcealed
          else node.setAttribute('data-ot-concealed', previous)
        })
      } else if (node.nodeType === Node.TEXT_NODE) {
        const text = node as Text
        const before = originalTexts.get(text) ?? text.data
        originalTexts.set(text, before)
        text.data = ''
        checks.push(() => text.isConnected && text.data === '')
        undo.push(() => {
          const stored = originalTexts.get(text)
          originalTexts.delete(text)
          if (stored !== undefined && text.data === '') text.data = stored
        })
      }
    }
    for (const node of item.nodes) if (node.parentNode === parent) conceal(node)
  }
  const refold = twitter && fitTweet(parent)
  if (refold) undo.push(refold)
  let restored = false
  return {
    host,
    ...(only ? { intact: () => !restored && checks.every((check) => check()) } : {}),
    restore() {
      if (restored) return
      restored = true
      host.remove()
      for (const action of undo) action()
    },
  }
}

export function renderSegment(
  item: Segment,
  translation: Translation,
  s: Settings,
  index?: number,
): Rendered {
  return commitSegment(measureSegment(item, translation, s, index))
}
