import type { Rule, Settings } from '../shared/settings'
import { compact, hasWords, marker, stripMarkers } from '../shared/text'
import { isIdentity } from '../shared/quality'
import { isTargetText } from '../shared/languages'

export const own = '[data-open-translate]'
const forbidden = [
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
  '[translate=no]',
  '.notranslate',
  '.katex',
  '.MathJax',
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
].join(',')
const postText = '[data-testid=tweetText],[data-testid=UserDescription]'
const blocksInsidePost =
  'p,h1,h2,h3,h4,h5,h6,li,dt,dd,td,th,caption,figcaption,blockquote,summary,section,article,main,aside,header,footer,nav,body,address,details,figure,legend,button,label,form,ul,ol,dl,table,tr,thead,tbody,tfoot,fieldset,[role=heading],[role=listitem],[role=article],' +
  postText
const structural = 'div,' + blocksInsidePost
const chromeParts =
  'nav,footer,aside,[role=navigation],[role=toolbar],[role=menu],.sidebar,.breadcrumbs,.advertisement,button,label'
const layouts: Record<string, string> = {
  'github.com': '.markdown-body,.comment-body,[data-testid=issue-title],.repository-content h1',
  'www.youtube.com':
    '#title h1,#description-inline-expander,#content-text,#video-title,#description-text',
  'x.com': '[data-testid=tweetText],[data-testid=UserDescription],[data-testid="card.wrapper"]',
  'twitter.com': '[data-testid=tweetText],[data-testid=UserDescription]',
  'www.reddit.com': 'shreddit-post,shreddit-comment,[data-testid=post-container]',
  'www.google.com': '#search,#rso,#rhs',
  'news.ycombinator.com': '.titleline,.commtext,.toptext',
  'www.bing.com': '#b_results,#b_context',
}
export function validSelector(input: string) {
  try {
    document.querySelector(input)
    return true
  } catch {
    return false
  }
}
export function region(settings: Settings, rule?: Rule): string {
  if (rule?.include) return rule.include
  if (settings.scope === 'full') return ''
  const site = layouts[location.hostname]
  if (site && validSelector(site) && document.querySelector(site)) return site
  const main = 'main,[role=main]'
  if (document.querySelector(main)) return main
  if (document.querySelector('article')) return 'article'
  return ''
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

function excluded(rule?: Rule) {
  if (rule?.exclude) return forbidden + ',' + rule.exclude
  return forbidden
}

export type Mark =
  | { type: 'open'; tag: 'a' | 'em' | 'strong'; href?: string }
  | { type: 'close' }
  | { type: 'code' | 'text'; value: string }
  | { type: 'br' }
export type Segment = {
  parent: HTMLElement
  nodes: Node[]
  text: string
  hint: string
  marks: Mark[]
}

const labels =
  'a,button,label,summary,nav,h1,h2,h3,h4,h5,h6,[role=button],[role=link],[role=menuitem],[role=tab]'
export function isWebLabel(item: Segment) {
  if (item.text.length > 128) return false
  if (item.parent.closest(labels)) return true
  const meaningful = item.nodes.filter((node) => node instanceof Element || node.textContent?.trim())
  return meaningful.length === 1 && meaningful[0] instanceof Element && meaningful[0].matches(labels)
}

function blockSelector(include: string) {
  return include ? structural + ',' + include : structural
}
function hidden(element: HTMLElement) {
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
  function token(mark: Mark) {
    return `⟦${marks.push(mark) - 1}⟧`
  }
  function read(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = (node.textContent ?? '').replace(marker, (value) => token({ type: 'text', value }))
      return post
        ? value.replace(/\n[ \t]*\n/g, () => token({ type: 'br' }) + token({ type: 'br' }))
        : value
    }
    if (!(node instanceof HTMLElement) || node.matches(own) || (checkStyle && hidden(node))) return ''
    if (node.tagName === 'BR') return token({ type: 'br' })
    if (node.matches('code,kbd,samp,var')) return token({ type: 'code', value: node.textContent ?? '' })
    if (node.matches(skip)) return ''
    if (
      post &&
      node instanceof HTMLImageElement &&
      node.alt.length <= 24 &&
      /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(node.alt) &&
      !/\p{L}/u.test(node.alt)
    ) {
      return token({ type: 'text', value: node.alt })
    }
    if (node instanceof HTMLAnchorElement && /^https?:$/.test(node.protocol)) {
      const open = token({ type: 'open', tag: 'a', href: node.href })
      const start = marks.length
      let label = inner(node)
      if (enhance) {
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
  return { text: compact(nodes.map(read).join('')), marks }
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
    } else if (mark?.type === 'br') container.append(document.createElement('br'))
    else if (mark?.type === 'text') container.append(mark.value)
    cursor = match.index! + match[0].length
  }
  container.append(translated.slice(cursor))
}
export function blockAt(element: Element | null, include = '', enhance = true): HTMLElement | null {
  if (enhance && element) {
    const post = postParagraph(element)
    if (post) return post
  }
  return element?.closest<HTMLElement>(blockSelector(include)) ?? null
}
export function segments(
  parent: HTMLElement,
  s: Settings,
  include: string,
  rule?: Rule,
  manual = false,
): Segment[] {
  const skip = excluded(rule)
  if (composedClosest(parent, skip) || !parent.isConnected || parent.isContentEditable) return []
  if (!manual && include && !composedClosest(parent, include)) return []
  const blocks = blockSelector(include)
  const post = s.enhance ? postParagraph(parent) : undefined
  if (post && post !== parent) return []
  if (!manual && !rule?.include && s.scope === 'article' && composedClosest(parent, chromeParts))
    return []
  const hint = composedClosest(parent, '[lang]')?.getAttribute('lang') || ''
  const result: Segment[] = []
  let run: Node[] = []
  const flush = () => {
    const nodes = run
    run = []
    if (!nodes.length) return
    const { text, marks } = serialize(nodes, skip, s.enhance, !!post)
    if (!hasWords(text) || text.length > 30000 || marks.length > 500) return
    if (!manual && s.skipTarget && s.source === 'auto' && isTargetText(text, s.target, hint)) return
    if (/^(https?:\/\/|www\.)\S+$/i.test(text)) return
    result.push({ parent, nodes, text, marks, hint })
  }
  for (const child of parent.childNodes) {
    if (child instanceof Element) {
      if (child.matches(own)) continue
      if (post) {
        if (!child.matches(skip) || child.matches('code,kbd,samp,var')) run.push(child)
        continue
      }
      if (
        child.matches('img,picture,canvas,svg,math,iframe') ||
        child.matches(blocks) ||
        child.querySelector(blocks) ||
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
) {
  const skip = excluded(rule)
  if (!root.isConnected || composedClosest(root, skip)) return []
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

/** Recheck just before a request. Pending work may have moved into a hidden or editable area. */
export function snapshot(segment: Segment, s: Settings, rule?: Rule): Segment | undefined {
  const { parent, nodes, hint } = segment
  const skip = excluded(rule)
  if (
    !parent.isConnected ||
    composedClosest(parent, skip) ||
    parent.isContentEditable ||
    hidden(parent) ||
    nodes.some((n) => n.parentNode !== parent)
  )
    return
  const { text, marks } = serialize(
    nodes,
    skip,
    s.enhance,
    s.enhance && postParagraph(parent) === parent,
    true,
  )
  if (!hasWords(text) || text.length > 30000 || marks.length > 500) return
  if (s.skipTarget && s.source === 'auto' && isTargetText(text, s.target, hint)) return
  return { ...segment, text, marks }
}
