import type { Rule, Settings } from '../shared/settings'
import {
  articleRegion,
  independentPosts,
  siteRegion,
  siteExclusions,
  site,
  validSelector,
} from './sites'
import { compact, hasWords, marker, maskTerms, stripMarkers } from '../shared/text'
import { isIdentity, protectIdentities } from '../shared/quality'
import { isTargetText } from '../shared/languages'
import {
  profileExcluded,
  longPostBody,
  readableTweet,
  tweetBodies,
  tweetBodyAt,
  tweetExcluded,
  twitter,
} from './twitter'
import { profileBio } from './twitter-profile'
import { players, meetingSelector, xCaptions } from './caption-selectors'

export const own = '[data-open-translate]'
const modalHidden = '[hidden],[inert],[aria-hidden=true]'
const persistentForbidden = [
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
  'svg',
  'math',
  'pre',
  'code',
  'kbd',
  'samp',
  'var',
  's',
  'del',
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
  '.katex',
  '.MathJax',
  '.sr-only',
  '.visually-hidden',
  '.ytp-caption-window-container',
  '.caption-window',
  '.player-timedtext',
  '.vjs-text-track-display',
  '[data-ot-captions]',
  ...players,
]
  .filter(Boolean)
  .join(',')
const forbidden = persistentForbidden + ',' + modalHidden
const postText = '[data-testid=tweetText],[data-testid=UserDescription]'
const blocksInsidePost =
  'p,h1,h2,h3,h4,h5,h6,li,dt,dd,td,th,caption,figcaption,blockquote,summary,section,article,main,aside,header,footer,nav,body,address,details,figure,legend,button,label,form,ul,ol,dl,table,tr,thead,tbody,tfoot,fieldset,[role=heading],[role=listitem],[role=article],' +
  postText
const structural = 'div,' + blocksInsidePost
const chromeParts =
  'nav,footer,aside,[role=navigation],[role=toolbar],[role=menu],.sidebar,.breadcrumbs,.advertisement,button,label'
export { validSelector }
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

const excludedCache = new Map<string, string>()
let cachedHost = ''
let cachedSite: ReturnType<typeof site>
function buildExcluded(base: string, rule?: Rule, keepLinks = false, bio = false) {
  const host = typeof location === 'undefined' ? '' : location.hostname
  const profile = site()
  if (host !== cachedHost || profile !== cachedSite) {
    excludedCache.clear()
    cachedHost = host
    cachedSite = profile
  }
  const key = `${base === forbidden ? 1 : 0}|${keepLinks ? 1 : 0}|${bio ? 1 : 0}|${rule?.exclude ?? ''}\0${rule?.captionSelector ?? ''}`
  const cached = excludedCache.get(key)
  if (cached !== undefined) return cached
  // X often marks an individual link as non-translatable. Keep its label
  // locally in the translation, while still respecting all other exclusions.
  const literal = keepLinks ? ':is([translate=no],.notranslate):not(a)' : '[translate=no],.notranslate'
  const captions = rule?.captionSelector
  const value = [
    base,
    twitter ? xCaptions : meetingSelector(host),
    literal,
    twitter ? (bio ? profileExcluded : tweetExcluded) : siteExclusions(),
    rule?.exclude,
    captions && validSelector(captions) && captions,
  ]
    .filter(Boolean)
    .join(',')
  if (excludedCache.size >= 64) excludedCache.clear()
  excludedCache.set(key, value)
  return value
}
export function excluded(rule?: Rule, keepLinks = false, bio = false) {
  return buildExcluded(forbidden, rule, keepLinks, bio)
}
export function attrExcluded(rule?: Rule, bio = false) {
  return buildExcluded(persistentForbidden, rule, false, bio)
}

export type Mark =
  | { type: 'open'; tag: 'a' | 'em' | 'strong'; href?: string }
  | { type: 'close' }
  | { type: 'code' | 'text' | 'emoji'; value: string }
  | { type: 'br' | 'newline' }
export type Segment = {
  parent: HTMLElement
  nodes: Node[]
  text: string
  hint: string
  explicitHint?: boolean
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
export function hidden(element: HTMLElement) {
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
    !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
}

// A short post can contain several presentation-only divs around a single
// mention. Treat those as inline, but never join replies or article blocks.
function postParagraph(element: Element) {
  const post = element.closest<HTMLElement>(postText)
  return post && !post.querySelector(blocksInsidePost) ? post : undefined
}

function serialize(nodes: Node[], skip: string, enhance: boolean, post: boolean, checkStyle = false) {
  const marks: Mark[] = []
  const textNodes: Text[] = []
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
    if (!(node instanceof HTMLElement) || node.matches(own) || (checkStyle && hidden(node))) return ''
    if (node.matches('code,kbd,samp,var')) return token({ type: 'code', value: node.textContent ?? '' })
    if (node.matches(skip)) return ''
    if (node.tagName === 'BR') return token({ type: 'br' })
    if (
      post &&
      node instanceof HTMLImageElement &&
      node.alt.length <= 24 &&
      /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(node.alt) &&
      !/\p{L}/u.test(node.alt)
    ) {
      return token({ type: 'emoji', value: node.alt })
    }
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
  const stack: Array<{ tag: 'a' | 'em' | 'strong'; el: HTMLElement }> = []
  const current = () => stack.at(-1)?.el ?? host
  let cursor = 0
  for (const match of translated.matchAll(marker)) {
    if (match.index! > cursor) current().append(translated.slice(cursor, match.index))
    const mark = marks[Number(match[1])]
    if (mark?.type === 'open') {
      if (mark.tag === 'a') {
        const openAnchor = stack.findIndex((entry) => entry.tag === 'a')
        if (openAnchor !== -1) stack.length = openAnchor
      }
      const tag = document.createElement(mark.tag)
      if (tag instanceof HTMLAnchorElement && mark.href && /^https?:\/\//i.test(mark.href)) {
        tag.href = mark.href
        tag.rel = 'noopener noreferrer'
      }
      current().append(tag)
      stack.push({ tag: mark.tag, el: tag })
    } else if (mark?.type === 'close') {
      if (stack.length) stack.pop()
    } else if (mark?.type === 'code') {
      const code = document.createElement('code')
      code.textContent = mark.value
      current().append(code)
    } else if (mark?.type === 'br' || mark?.type === 'newline') {
      current().append(document.createElement('br'))
    } else if (mark?.type === 'text' || mark?.type === 'emoji') {
      current().append(mark.value)
    }
    cursor = match.index! + match[0].length
  }
  if (cursor < translated.length) current().append(translated.slice(cursor))
  stack.length = 0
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
type ScanContext = {
  skip: string
  blocks: string
  hint: string
  explicitHint: boolean
  post?: HTMLElement
}
function isDocumentLangElement(el: Element) {
  const tag = el.tagName.toUpperCase()
  return tag === 'HTML' || tag === 'BODY'
}
function resolveLang(start: Element): { hint: string; explicitHint: boolean } {
  const el = composedClosest(start, '[lang]')
  if (!el) return { hint: '', explicitHint: false }
  return {
    hint: el.getAttribute('lang') || '',
    explicitHint: !isDocumentLangElement(el),
  }
}
function hasDirectInlineContent(el: HTMLElement, blocks: string, skip: string) {
  for (let child = el.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.textContent && /\S/.test(child.textContent)) return true
    } else if (child instanceof Element) {
      if (
        child.tagName !== 'BR' &&
        !child.matches(own) &&
        !child.matches('img,picture,canvas,svg,math,iframe') &&
        !child.matches(blocks) &&
        (child.matches('code,kbd,samp,var') || !child.matches(skip))
      )
        return true
    }
  }
  return false
}

// A long post can fit X's character limit yet exceed a single transport
// payload after links, emoji and line breaks have become structural markers.
// Keep bounded discovery and split only at the reader/transport boundary.
function fitsSegment(parent: HTMLElement, text: string, marks: Mark[]) {
  return (
    fitsRequest(text, marks) || (text.length <= 120000 && marks.length <= 4096 && longPostBody(parent))
  )
}
export function fitsRequest(text: string, marks: Mark[]) {
  return text.length <= 30000 && marks.length <= 500
}

export function segments(
  parent: HTMLElement,
  s: Settings,
  include: string,
  rule?: Rule,
  { manual = false, bio = false, ctx }: { manual?: boolean; bio?: boolean; ctx?: ScanContext } = {},
): Segment[] {
  if (twitter && !bio && !readableTweet(parent)) return []
  let skip: string
  let blocks: string
  let post: HTMLElement | undefined
  let hint: string
  let explicitHint: boolean
  if (ctx) {
    if (parent.isContentEditable) return []
    ;({ skip, blocks, hint, explicitHint, post } = ctx)
  } else {
    if (
      composedClosest(parent, excluded(rule, false, bio)) ||
      !parent.isConnected ||
      parent.isContentEditable
    )
      return []
    skip = excluded(rule, twitter)
    if (!manual && include && !composedClosest(parent, include)) return []
    blocks = blockSelector(include)
    post = twitter ? parent : s.enhance ? postParagraph(parent) : undefined
    if (post && post !== parent) return []
    if (
      !twitter &&
      !manual &&
      !rule?.include &&
      s.scope === 'article' &&
      composedClosest(parent, chromeParts)
    )
      return []
    ;({ hint, explicitHint } = resolveLang(parent))
  }
  const result: Segment[] = []
  let run: Node[] = []
  const flush = () => {
    const nodes = run
    run = []
    if (!nodes.length) return
    const { text, marks } = serialize(nodes, skip, s.enhance, !!post)
    if (!hasWords(text) || !fitsSegment(parent, text, marks)) return
    if (!manual && skipTarget(text, s, hint, explicitHint)) return
    if (/^(https?:\/\/|www\.)\S+$/i.test(text)) return
    result.push({ parent, nodes, text, marks, hint, explicitHint, bio })
  }
  for (const child of parent.childNodes) {
    if (child instanceof Element) {
      if (child.matches(own)) continue
      if (site()?.splitBreaks && child instanceof HTMLBRElement && pairedBreak(child)) {
        flush()
        continue
      }
      if (post) {
        if (!child.matches(skip) || child.matches('code,kbd,samp,var')) run.push(child)
        continue
      }
      if (
        child.matches('img,picture,canvas,svg,math,iframe') ||
        child.matches(blocks) ||
        (child.firstElementChild !== null && child.querySelector(blocks)) ||
        (!child.matches('code,kbd,samp,var') && child.matches(skip))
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
  tracked?: { has(el: HTMLElement): boolean },
) {
  const skip = excluded(rule)
  if (!root.isConnected || composedClosest(root, skip)) return []
  if (twitter) {
    const bodies = Array.from(root.querySelectorAll<HTMLElement>(tweetBodies))
    if (root.matches(tweetBodies)) bodies.unshift(root)
    return bodies.flatMap((body) => (tracked?.has(body) ? [] : segments(body, s, include, rule)))
  }
  const rejectChrome = !rule?.include && s.scope === 'article'
  const reject = rejectChrome ? skip + ',' + chromeParts : skip
  if (rejectChrome && composedClosest(root, chromeParts)) return []
  const blocks = blockSelector(include)
  const items: Segment[] = []
  const roots: Array<{ root: ShadowRoot; inInclude: boolean; lang: string; explicitLang: boolean }> = []
  const walk = (
    e: Element,
    inInclude: boolean,
    lang: string,
    explicitLang: boolean,
    inPost: boolean,
    checkReject = true,
  ) => {
    if (checkReject && e.matches(reject)) return
    const nextInclude = inInclude || (include ? e.matches(include) : true)
    const ownLang = e.getAttribute('lang')
    const nextLang = ownLang ?? lang
    const nextExplicitLang = ownLang != null ? !isDocumentLangElement(e) : explicitLang
    if (e instanceof HTMLElement && e.shadowRoot) {
      observeShadow(e.shadowRoot)
      roots.push({
        root: e.shadowRoot,
        inInclude: nextInclude,
        lang: nextLang,
        explicitLang: nextExplicitLang,
      })
    }
    const isPost = s.enhance && !inPost && e.matches(postText) && !e.querySelector(blocksInsidePost)
    if (
      e instanceof HTMLElement &&
      nextInclude &&
      !inPost &&
      !e.isContentEditable &&
      !tracked?.has(e) &&
      e.matches(blocks) &&
      (e.tagName !== 'DIV' || isPost || hasDirectInlineContent(e, blocks, skip))
    ) {
      items.push(
        ...segments(e, s, include, rule, {
          ctx: {
            skip,
            blocks,
            hint: nextLang,
            explicitHint: nextExplicitLang,
            post: isPost ? e : undefined,
          },
        }),
      )
    }
    for (let child = e.firstElementChild; child; child = child.nextElementSibling)
      walk(child, nextInclude, nextLang, nextExplicitLang, inPost || isPost)
  }
  const rootInclude = !include || !!composedClosest(root, include)
  const { hint: rootLang, explicitHint: rootExplicitLang } = resolveLang(root)
  const rootPost = s.enhance ? postParagraph(root) : undefined
  walk(root, rootInclude, rootLang, rootExplicitLang, !!rootPost && rootPost !== root, false)
  // Stay within each exposed DOM tree and follow shadow roots discovered from hosts.
  for (const tree of roots) {
    for (let child = tree.root.firstElementChild; child; child = child.nextElementSibling)
      walk(child, tree.inInclude, tree.lang, tree.explicitLang, false)
  }
  return items
}

function skipTarget(text: string, s: Settings, hint: string, explicitHint = true) {
  if (!s.skipTarget || s.source !== 'auto') return false
  const trustedHint = explicitHint || !independentPosts()
  if (!twitter) return isTargetText(text, s.target, hint, { trustedHint })
  if (s.target.startsWith('zh-') && !/\p{Script=Han}/u.test(text)) return false
  const prose = stripMarkers(maskTerms(text, [], s.target, { source: s.source }).masked)
  return isTargetText(prose, s.target, hint, { trustedHint })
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
    excluded(rule, twitter),
    s.enhance,
    twitter || (s.enhance && postParagraph(parent) === parent),
    true,
  )
  if (!hasWords(text) || !fitsSegment(parent, text, marks)) return
  if (skipTarget(text, s, hint, segment.explicitHint)) return
  return { ...segment, text, marks, textNodes }
}
