import type { Rule, Settings } from '../shared/settings'
import { articleRegion, siteRegion, siteExclusions, site } from './sites'
import { compact, hasWords, marker, maskTerms, stripMarkers } from '../shared/text'
import { isIdentity, protectIdentities } from '../shared/quality'
import { isTargetText } from '../shared/languages'
import {
  profileExcluded,
  readableTweet,
  tweetBodies,
  tweetBodyAt,
  tweetExcluded,
  twitter,
} from './twitter'
import { profileBio } from './twitter-profile'
import { players, meetings, xCaptions } from './caption-selectors'

export const own = '[data-open-translate]'
const inlineCode = 'code,kbd,samp,var'
const inlineMedia = '.katex,.MathJax,math,svg,img'
const omittedForbidden = [
  own,
  'head',
  'script',
  'style',
  'template',
  'slot',
  'noscript',
  'iframe',
  'object',
  'canvas',
  'pre',
  'textarea',
  'input',
  'select',
  'option',
  'datalist',
  'audio',
  'video',
  'form [autocomplete]',
  '[role=textbox]',
  '[contenteditable]:not([contenteditable=false])',
  '[hidden]',
  '[inert]',
  '[aria-hidden=true]',
  '.sr-only',
  '.visually-hidden',
  '.ytp-caption-window-container',
  '.caption-window',
  '.player-timedtext',
  '.vjs-text-track-display',
  '[data-ot-captions]',
  ...players,
  twitter ? xCaptions : Object.hasOwn(meetings, location.hostname) && meetings[location.hostname],
]
  .filter(Boolean)
  .join(',')
const preservedForbidden = [inlineCode, 's', 'del', 'svg', 'math', '.katex', '.MathJax'].join(',')
const postText = '[data-testid=tweetText],[data-testid=UserDescription]'
const blocksInsidePost =
  'p,h1,h2,h3,h4,h5,h6,li,dt,dd,td,th,caption,figcaption,blockquote,summary,section,article,main,aside,header,footer,nav,body,address,details,figure,legend,button,label,form,ul,ol,dl,table,tr,thead,tbody,tfoot,fieldset,[role=heading],[role=listitem],[role=article],' +
  postText
const structural = 'div,' + blocksInsidePost
const chromeParts =
  'nav,footer,aside,[role=navigation],[role=toolbar],[role=menu],.sidebar,.breadcrumbs,.advertisement,button,label'
export function validSelector(input: string) {
  try {
    document.createDocumentFragment().querySelector(input)
    return true
  } catch {
    return false
  }
}
export function region(settings: Settings, rule?: Rule): string {
  if (rule?.include) return rule.include
  if (twitter) return tweetBodies
  if (settings.scope === 'full') return ''
  const profile = siteRegion()
  if (profile) return profile
  const main = 'main,[role=main]'
  if (document.querySelector(main)) return main
  if (document.querySelector('article')) return 'article'
  return articleRegion()
}
export function shadowHost(el: Element): HTMLElement | null {
  const root = el.getRootNode()
  return root instanceof ShadowRoot && root.host instanceof HTMLElement ? root.host : null
}
export function composedClosest(start: Element, selector: string): Element | null {
  for (let el: Element | null = start; el; el = shadowHost(el)) {
    const match = el.closest(selector)
    if (match) return match
  }
  return null
}

function inlineLiteralSelector(keepLinks = false) {
  // X often marks an individual link as non-translatable. Keep its label
  // locally in the translation, while still respecting all other exclusions.
  return keepLinks
    ? ':is([translate=no],.notranslate):not(a),s,del'
    : '[translate=no],.notranslate,s,del'
}

function omittedExcluded(rule?: Rule, bio = false) {
  const captions = rule?.captionSelector
  return [
    omittedForbidden,
    twitter ? (bio ? profileExcluded : tweetExcluded) : siteExclusions,
    rule?.exclude,
    captions && validSelector(captions) && captions,
  ]
    .filter(Boolean)
    .join(',')
}

function excluded(rule?: Rule, keepLinks = false, bio = false) {
  const literal = keepLinks ? ':is([translate=no],.notranslate):not(a)' : '[translate=no],.notranslate'
  return [omittedExcluded(rule, bio), preservedForbidden, literal].filter(Boolean).join(',')
}

export type Mark =
  | { type: 'open'; tag: 'a' | 'em' | 'strong'; href?: string }
  | { type: 'close' }
  | { type: 'code' | 'text' | 'emoji'; value: string }
  | { type: 'literal'; value: string; tag?: 's' | 'del' }
  | { type: 'inline'; value: string; node?: Element }
  | { type: 'br' | 'newline' }
export type Segment = {
  parent: HTMLElement
  nodes: Node[]
  text: string
  hint: string
  marks: Mark[]
  textNodes?: Text[]
  bio?: boolean
}
export function originalText(item: Segment) {
  return item.text
    .replace(/(⟦\d+⟧)\n/g, '$1')
    .replace(marker, (_, id: string) => {
      const mark = item.marks[Number(id)]
      if (!mark) return ''
      if ('value' in mark) return mark.value
      return mark.type === 'br' || mark.type === 'newline' ? '\n' : ''
    })
    .replace(/[ \t]+\n/g, '\n')
}

const labels =
  'a,button,label,summary,nav,h1,h2,h3,h4,h5,h6,[role=button],[role=link],[role=menuitem],[role=tab]'
export function isWebLabel(item: Segment) {
  if (twitter || item.text.length > 128) return false
  if (item.parent.closest(labels)) return true
  const meaningful = item.nodes.filter((node) => node instanceof Element || node.textContent?.trim())
  return meaningful.length === 1 && meaningful[0] instanceof Element && meaningful[0].matches(labels)
}

function blockSelector(include: string) {
  return include ? structural + ',' + include : structural
}
function hidden(element: Element) {
  const style = getComputedStyle(element)
  if (
    style.display === 'none' ||
    style.visibility !== 'visible' ||
    style.opacity === '0' ||
    style.contentVisibility === 'hidden'
  )
    return true
  return (
    style.display !== 'contents' &&
    typeof element.checkVisibility === 'function' &&
    !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
}

function isBlockDisplay(element: Element) {
  if (element.getAttribute('display')?.toLowerCase() === 'block') return true
  if (typeof getComputedStyle !== 'function') return false
  const display = getComputedStyle(element).display
  return (
    !!display &&
    display !== 'none' &&
    display !== 'contents' &&
    display !== 'math' &&
    !display.startsWith('inline')
  )
}

function hasBlockDescendant(element: Element, blocks: string) {
  const tag = element.localName.toLowerCase()
  return tag !== 'svg' && tag !== 'math' && !!element.querySelector(blocks)
}

function isInlinePreserved(element: Element, omitted: string, blocks: string, keepLinks: boolean) {
  if (
    element.matches(omitted) ||
    element.matches(blocks) ||
    hasBlockDescendant(element, blocks) ||
    isBlockDisplay(element)
  )
    return false
  return element.matches(inlineLiteralSelector(keepLinks)) || element.matches(inlineMedia)
}

const unsafeTags = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'style',
  'link',
  'meta',
  'base',
  'noscript',
  'template',
  'slot',
  'animate',
  'set',
  'animatetransform',
  'animatemotion',
  'handler',
  'listener',
])
const urlAttributes = new Set([
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
  'poster',
  'data',
  'background',
])
const safeRasterDataUrl = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);/i
const unsafeStylePattern = /javascript:|vbscript:|expression\s*\(|@import|url\s*\(/i

function isSafeUrl(value: string, allowDataImage = false) {
  const normalized = value.replace(/[\u0000-\u0020]+/g, '')
  if (!normalized) return false
  if (normalized.startsWith('#')) return true
  if (/^https?:/i.test(normalized)) return true
  if (allowDataImage && safeRasterDataUrl.test(normalized)) return true
  return false
}

export function sanitizeInlineMarkup<T extends Element>(root: T): T {
  const clean = (element: Element) => {
    for (const child of Array.from(element.children)) {
      if (unsafeTags.has(child.localName.toLowerCase())) {
        child.remove()
      } else {
        clean(child)
      }
    }
    const isImg = element.localName.toLowerCase() === 'img'
    for (const attr of Array.from(element.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on') || name === 'srcdoc') {
        element.removeAttribute(attr.name)
      } else if (urlAttributes.has(name)) {
        if (!isSafeUrl(attr.value, isImg && name === 'src')) element.removeAttribute(attr.name)
      } else if (name === 'style' && unsafeStylePattern.test(attr.value)) {
        element.removeAttribute(attr.name)
      }
    }
  }
  clean(root)
  return root
}

function visibleText(node: Node, omitted: string, checkStyle: boolean): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
  if (!(node instanceof Element)) return ''
  if (node.matches(omitted) || (checkStyle && hidden(node))) return ''
  return Array.from(node.childNodes, (child) => visibleText(child, omitted, checkStyle)).join('')
}

function cloneSvg(svg: Element) {
  const clone = sanitizeInlineMarkup(svg.cloneNode(true) as Element)
  if (
    !clone.hasAttribute('width') &&
    !clone.hasAttribute('height') &&
    typeof svg.getBoundingClientRect === 'function'
  ) {
    const rect = svg.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      clone.setAttribute('width', String(Math.round(rect.width * 100) / 100))
      clone.setAttribute('height', String(Math.round(rect.height * 100) / 100))
    }
  }
  return clone
}

function snapshotInlineMedia(element: Element, omitted: string, checkStyle: boolean): Mark | undefined {
  const tag = element.localName.toLowerCase()
  if (tag === 'img') {
    const img = element as HTMLImageElement
    const alt = img.getAttribute('alt') ?? ''
    const src = img.currentSrc || img.getAttribute('src') || ''
    if (src && isSafeUrl(src, true)) {
      const clone = document.createElement('img')
      clone.src = src
      clone.alt = alt
      const title = img.getAttribute('title')
      if (title) clone.title = title
      const width = img.getAttribute('width')
      const height = img.getAttribute('height')
      if (width && /^\d+(?:\.\d+)?$/.test(width)) clone.setAttribute('width', width)
      if (height && /^\d+(?:\.\d+)?$/.test(height)) clone.setAttribute('height', height)
      if (!width && !height && typeof img.getBoundingClientRect === 'function') {
        const rect = img.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          clone.style.width = `${Math.round(rect.width * 100) / 100}px`
          clone.style.height = `${Math.round(rect.height * 100) / 100}px`
        }
      }
      return { type: 'inline', value: alt, node: clone }
    }
    return alt ? { type: 'inline', value: alt } : undefined
  }
  if (tag === 'svg') {
    const value =
      element.getAttribute('aria-label') || element.querySelector('title')?.textContent?.trim() || ''
    return { type: 'inline', value, node: cloneSvg(element) }
  }
  if (tag === 'math') {
    const value =
      element.getAttribute('aria-label') ||
      element.querySelector('annotation')?.textContent?.trim() ||
      compact(visibleText(element, omitted, checkStyle))
    return { type: 'inline', value, node: sanitizeInlineMarkup(element.cloneNode(true) as Element) }
  }
  // .katex / .MathJax: prefer native MathML or inline SVG without page CSS,
  // falling back to accessible plain text when only CSS-laid-out HTML exists.
  const math = element.querySelector('math')
  if (math) {
    const value =
      element.getAttribute('aria-label') ||
      math.querySelector('annotation')?.textContent?.trim() ||
      compact(visibleText(math, omitted, checkStyle))
    return { type: 'inline', value, node: sanitizeInlineMarkup(math.cloneNode(true) as Element) }
  }
  const svg = element.querySelector('svg')
  if (svg) {
    const value =
      element.getAttribute('aria-label') || compact(visibleText(element, omitted, checkStyle))
    return { type: 'inline', value, node: cloneSvg(svg) }
  }
  const value = element.getAttribute('aria-label') || compact(visibleText(element, omitted, checkStyle))
  return value ? { type: 'inline', value } : undefined
}

// A short post can contain several presentation-only divs around a single
// mention. Treat those as inline, but never join replies or article blocks.
function postParagraph(element: Element) {
  const post = element.closest<HTMLElement>(postText)
  return post && !post.querySelector(blocksInsidePost) ? post : undefined
}

function serialize(
  nodes: Node[],
  omitted: string,
  blocks: string,
  keepLinks: boolean,
  enhance: boolean,
  post: boolean,
  checkStyle = false,
) {
  const marks: Mark[] = []
  const textNodes: Text[] = []
  const literalSelector = inlineLiteralSelector(keepLinks)
  function token(mark: Mark) {
    return `⟦${marks.push(mark) - 1}⟧`
  }
  const keep = (value: string) => token({ type: 'text', value })
  function read(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = (node.textContent ?? '').replace(marker, keep)
      if (twitter) {
        if (checkStyle && value.trim()) textNodes.push(node as Text)
        return value
      }
      return post
        ? value.replace(/\n[ \t]*\n/g, () => token({ type: 'br' }) + token({ type: 'br' }))
        : value
    }
    if (!(node instanceof Element) || node.matches(own) || (checkStyle && hidden(node))) return ''
    if (node.matches(omitted)) return ''
    if (node.matches(inlineCode)) return token({ type: 'code', value: node.textContent ?? '' })
    if (
      post &&
      node instanceof HTMLImageElement &&
      node.alt.length <= 24 &&
      /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(node.alt) &&
      !/\p{L}/u.test(node.alt)
    ) {
      return token({ type: 'emoji', value: node.alt })
    }
    if (node.matches(literalSelector)) {
      if (node.matches(blocks) || node.querySelector(blocks) || isBlockDisplay(node)) return ''
      const value = visibleText(node, omitted, checkStyle)
      if (!value) return ''
      const lower = node.localName.toLowerCase()
      const tag = lower === 's' || lower === 'del' ? lower : undefined
      return token({ type: 'literal', value, tag })
    }
    if (node.matches(inlineMedia)) {
      if (node.matches(blocks) || hasBlockDescendant(node, blocks) || isBlockDisplay(node)) return ''
      const mark = snapshotInlineMedia(node, omitted, checkStyle)
      return mark ? token(mark) : ''
    }
    if (!(node instanceof HTMLElement)) return ''
    if (node.tagName === 'BR') return token({ type: 'br' })
    if (node instanceof HTMLAnchorElement && (twitter || /^https?:$/.test(node.protocol))) {
      const safe = /^https?:$/.test(node.protocol)
      const open = safe ? token({ type: 'open', tag: 'a', href: node.href }) : ''
      const start = marks.length
      const editable = textNodes.length
      let label = inner(node)
      if (twitter) {
        textNodes.length = editable
        // Flatten presentation spans, never textContent (hidden URL fragments).
        const visible = compact(
          label.replace(marker, (_, id: string) => {
            const mark = marks[Number(id)]
            return mark && 'value' in mark ? mark.value : ''
          }),
        )
        marks.length = start
        if (!safe) return visible ? keep(visible) : ''
        if (!visible) {
          marks.pop()
          return ''
        }
        // Keep the existing @mention grammar for enhanced demo credits.
        label = enhance && isIdentity(visible) ? visible : keep(visible)
      } else if (enhance) {
        const id = stripMarkers(label).trim()
        if (isIdentity(id) && marks.slice(start).every((m) => m.type === 'open' || m.type === 'close')) {
          marks.length = start
          label = id
        }
      }
      return open + label + token({ type: 'close' })
    }
    if (node.matches('em,i,strong,b')) {
      return (
        token({ type: 'open', tag: node.matches('em,i') ? 'em' : 'strong' }) +
        inner(node) +
        token({ type: 'close' })
      )
    }
    const label = inner(node)
    return post && node.tagName === 'DIV' ? ' ' + label + ' ' : label
  }
  function inner(node: Node): string {
    return Array.from(node.childNodes, read).join('')
  }
  const joined = nodes.map(read).join('')
  if (!twitter) return { text: compact(joined), marks, textNodes: undefined }
  const prose = enhance ? joined : protectIdentities(joined, keep)
  const text = prose
    .replace(/(?<![\w$])\$[a-zA-Z]{1,8}(?!\w)/g, keep)
    .split(/\r\n?|\n/)
    .map(compact)
    .join('\n')
    .trim()
    // A real boundary helps MT with lists. The structural marker survives
    // services that flatten whitespace and keeps blank lines local.
    .replace(
      /\n+/g,
      (breaks) => ' ' + Array.from(breaks, () => token({ type: 'newline' })).join('') + '\n',
    )
    .replace(marker, (key, id: string) => (marks[Number(id)]?.type === 'br' ? ' ' + key + '\n' : key))
  return { text, marks, textNodes }
}
export function richText(host: HTMLElement, translated: string, marks: Mark[]) {
  let container = host
  let cursor = 0
  for (const match of translated.matchAll(marker)) {
    container.append(translated.slice(cursor, match.index))
    const mark = marks[Number(match[1])]
    if (mark?.type === 'open') {
      const tag = document.createElement(mark.tag)
      if (tag instanceof HTMLAnchorElement && mark.href && /^https?:\/\//i.test(mark.href)) {
        tag.href = mark.href
        tag.rel = 'noopener noreferrer'
      }
      container.append(tag)
      container = tag
    } else if (mark?.type === 'close') {
      if (container !== host && container.parentElement) container = container.parentElement
    } else if (mark?.type === 'code') {
      const code = document.createElement('code')
      code.textContent = mark.value
      container.append(code)
    } else if (mark?.type === 'literal') {
      const el = document.createElement(mark.tag ?? 'span')
      el.translate = false
      el.textContent = mark.value
      container.append(el)
    } else if (mark?.type === 'inline') {
      if (mark.node) {
        container.append(mark.node.cloneNode(true))
      } else if (mark.value) {
        const span = document.createElement('span')
        span.translate = false
        span.className = 'ot-formula'
        span.textContent = mark.value
        container.append(span)
      }
    } else if (mark?.type === 'br' || mark?.type === 'newline')
      container.append(document.createElement('br'))
    else if (mark?.type === 'text' || mark?.type === 'emoji') container.append(mark.value)
    cursor = match.index! + match[0].length
  }
  container.append(translated.slice(cursor))
}
export function blockAt(element: Element | null, include = '', enhance = true): HTMLElement | null {
  if (twitter) return tweetBodyAt(element)
  if (enhance && element) {
    const post = postParagraph(element)
    if (post) return post
  }
  return element?.closest<HTMLElement>(blockSelector(include)) ?? null
}
function pairedBreak(node: Element) {
  for (const direction of ['previousSibling', 'nextSibling'] as const) {
    let adjacent = node[direction]
    while (
      adjacent &&
      (adjacent.nodeType === Node.COMMENT_NODE ||
        (adjacent.nodeType === Node.TEXT_NODE && !adjacent.textContent?.trim()))
    )
      adjacent = adjacent[direction]
    if (adjacent instanceof HTMLBRElement) return true
  }
  return false
}
export function segments(
  parent: HTMLElement,
  s: Settings,
  include: string,
  rule?: Rule,
  { manual = false, bio = false }: { manual?: boolean; bio?: boolean } = {},
): Segment[] {
  if (twitter && !bio && !readableTweet(parent)) return []
  if (
    composedClosest(parent, excluded(rule, false, bio)) ||
    !parent.isConnected ||
    parent.isContentEditable
  )
    return []
  const omitted = omittedExcluded(rule, bio)
  if (!manual && include && !composedClosest(parent, include)) return []
  const blocks = blockSelector(include)
  const post = twitter ? parent : s.enhance ? postParagraph(parent) : undefined
  if (post && post !== parent) return []
  if (
    !twitter &&
    !manual &&
    !rule?.include &&
    s.scope === 'article' &&
    composedClosest(parent, chromeParts)
  )
    return []
  const hint = composedClosest(parent, '[lang]')?.getAttribute('lang') || ''
  const result: Segment[] = []
  let run: Node[] = []
  const flush = () => {
    const nodes = run
    run = []
    if (!nodes.length) return
    const { text, marks } = serialize(nodes, omitted, blocks, twitter, s.enhance, !!post)
    if (!hasWords(text) || text.length > 30000 || marks.length > 500) return
    if (!manual && skipTarget(text, s, hint)) return
    if (/^(https?:\/\/|www\.)\S+$/i.test(text)) return
    result.push({ parent, nodes, text, marks, hint, bio })
  }
  for (const child of parent.childNodes) {
    if (child instanceof Element) {
      if (child.matches(own)) continue
      if (site?.splitBreaks && child instanceof HTMLBRElement && pairedBreak(child)) {
        flush()
        continue
      }
      if (post) {
        if (!child.matches(omitted) || child.matches(inlineCode)) run.push(child)
        continue
      }
      if (
        child.matches('picture,canvas,iframe') ||
        child.matches(blocks) ||
        hasBlockDescendant(child, blocks) ||
        child.matches(omitted) ||
        (!child.matches(inlineCode) &&
          (child.matches(inlineMedia) || child.matches(inlineLiteralSelector(twitter))) &&
          !isInlinePreserved(child, omitted, blocks, twitter))
      ) {
        flush()
        continue
      }
    } else if (child.nodeType !== Node.TEXT_NODE) continue
    run.push(child)
  }
  flush()
  return result
}
export function discover(
  root: HTMLElement,
  s: Settings,
  include: string,
  rule: Rule | undefined,
  observeShadow: (root: ShadowRoot) => void,
) {
  const skip = excluded(rule)
  if (!root.isConnected || composedClosest(root, skip)) return []
  if (twitter) {
    const bodies = Array.from(root.querySelectorAll<HTMLElement>(tweetBodies))
    if (root.matches(tweetBodies)) bodies.unshift(root)
    return bodies.flatMap((body) => segments(body, s, include, rule))
  }
  const blocks = blockSelector(include)
  const items: Segment[] = []
  const roots: Array<HTMLElement | ShadowRoot> = [root]
  function visit(e: Element) {
    if (e instanceof HTMLElement && e.shadowRoot) {
      observeShadow(e.shadowRoot)
      roots.push(e.shadowRoot)
    }
    if (e instanceof HTMLElement && e.matches(blocks)) items.push(...segments(e, s, include, rule))
  }
  // TreeWalker stays within one DOM tree. Only follow roots exposed by a host.
  for (const tree of roots) {
    const walker = document.createTreeWalker(tree, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        const e = node as Element
        if (e.matches(skip)) return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_ACCEPT
      },
    })
    if (tree instanceof HTMLElement) visit(tree)
    for (let e = walker.nextNode(); e; e = walker.nextNode()) visit(e as Element)
  }
  return items
}

function skipTarget(text: string, s: Settings, hint: string) {
  if (!s.skipTarget || s.source !== 'auto') return false
  if (!twitter) return isTargetText(text, s.target, hint)
  if (s.target.startsWith('zh-') && !/\p{Script=Han}/u.test(text)) return false
  const prose = stripMarkers(maskTerms(text, [], s.target, { source: s.source }).masked)
  return isTargetText(prose, s.target, hint)
}

/** Recheck just before a request. Pending work may have moved into a hidden or editable area. */
export function snapshot(segment: Segment, s: Settings, rule?: Rule): Segment | undefined {
  const { parent, nodes, hint } = segment
  if (
    !parent.isConnected ||
    (twitter &&
      ((segment.bio ? profileBio() !== parent : !readableTweet(parent)) ||
        (rule?.include && !composedClosest(parent, rule.include)))) ||
    composedClosest(parent, excluded(rule, false, segment.bio)) ||
    parent.isContentEditable ||
    hidden(parent) ||
    nodes.some((n) => n.parentNode !== parent)
  )
    return
  const { text, marks, textNodes } = serialize(
    nodes,
    omittedExcluded(rule, segment.bio),
    blockSelector(rule?.include ?? ''),
    twitter,
    s.enhance,
    twitter || (s.enhance && postParagraph(parent) === parent),
    true,
  )
  if (!hasWords(text) || text.length > 30000 || marks.length > 500) return
  if (skipTarget(text, s, hint)) return
  return { ...segment, text, marks, textNodes }
}
