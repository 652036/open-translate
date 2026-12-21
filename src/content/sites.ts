import profiles from '../../third_party/immersive-translate/sites.json'

type Profile = {
  hosts: string[]
  path?: string
  include: string[]
  exclude?: string[]
  multilingual?: boolean
  splitBreaks?: boolean
}

const sites: Profile[] = profiles
export function profileFor(host: string, path: string) {
  return sites.find(
    (rule) =>
      rule.hosts.some((domain) =>
        domain.startsWith('*.')
          ? host.endsWith(domain.slice(1)) && host.length > domain.length - 1
          : host === domain,
      ) &&
      (!rule.path || new RegExp(rule.path).test(path)),
  )
}

// The archived selectors are a baseline. Give newer layouts their current
// elements and keep metadata out of feeds. Do not run scripts from the archive.
const current: Record<string, string> = {
  'github.com': '.comment-body,[data-testid=issue-title],.repository-content h1,.markdown-body',
  'mail.google.com': 'div[data-message-id] :is(.a3s,[data-message-body],.ii.gt)',
  'www.youtube.com':
    '#title h1,#description-inline-expander,#content-text,#video-title,#description-text',
  'm.youtube.com':
    'ytm-slim-video-metadata-section-renderer h1,ytm-comment-renderer .comment-text,ytm-video-with-context-renderer h3',
  'www.reddit.com': 'shreddit-post,shreddit-comment,[data-testid=post-container]',
  'www.google.com': '#search,#rso,#rhs',
  'news.ycombinator.com': '.titleline,.commtext,.toptext',
  'www.bing.com': '#b_results,#b_context',
  'www.facebook.com':
    '[data-ad-preview=message],[data-ad-comet-preview=message],[data-testid=post_message]',
  'web.telegram.org':
    '.message-content .text-content,.message .translatable-message,.message .message-text',
  'www.linkedin.com':
    '.feed-shared-update-v2__description,.update-components-text,.comments-comment-item__main-content',
  'arxiv.org': 'h1.title,blockquote.abstract',
  'stackoverflow.com': '.s-prose,.js-post-body,.question-hyperlink',
  'www.producthunt.com': '[data-test=post-name],[data-test=post-tagline]',
  'bsky.app': '[data-testid=postText],[data-testid=postThreadItem-by-author] [data-testid=postText]',
}
const metadata: Record<string, string> = {
  'www.reddit.com':
    '[slot=authorName],[slot=author-name],a[href^="/user/"],[data-testid=post_author_link]',
  'www.facebook.com': '[data-hovercard],h2,h3',
  'mail.google.com': '.gH,.gK,.gD,[email],[role=toolbar],[role=menu],[role=dialog],[data-draft-id],.M9',
  'github.com': 'a.author,.author-link,[data-testid=issue-body-header-author],.timeline-comment-header',
  'old.reddit.com': 'a.author,.tagline,.midcol,.flat-list',
  'm.youtube.com': '.comment-header,.comment-title,.comment-author',
  'discord.com': '[class^=username],[class^=timestamp]',
  'web.telegram.org': '.peer-title,.message-time,.sender-title,.time',
  'www.linkedin.com': '.update-components-actor,.comments-post-meta',
  'www.youtube.com': '#author-text,#published-time-text',
  'news.ycombinator.com': '.sitestr,.yclinks,.comhead,.reply,.hnuser',
  'bsky.app': '[data-testid=profileHeaderDisplayName],[data-testid=profileHeaderHandle]',
}
function currentHost() {
  return typeof location === 'undefined' ? '' : location.hostname
}
function currentPath() {
  return typeof location === 'undefined' ? '' : location.pathname
}
function metadataFor(host: string) {
  return Object.hasOwn(metadata, host) ? metadata[host] : undefined
}
export function validSelector(input: string) {
  try {
    document.createDocumentFragment().querySelector(input)
    return true
  } catch {
    return false
  }
}
export function site(host = currentHost(), path = currentPath()) {
  return host ? profileFor(host, path) : undefined
}
export function independentPosts(host = currentHost(), path = currentPath()) {
  return !!site(host, path)?.multilingual || !!metadataFor(host)
}
export function siteExclusions(host = currentHost(), path = currentPath()) {
  const profile = site(host, path)
  const omit = metadataFor(host)
  const independent = !!profile?.multilingual || !!omit
  return [
    ...(profile?.exclude ?? []),
    omit,
    independent && 'time,[role=toolbar],[role=menuitem],[role=button]',
  ]
    .filter(
      (selector): selector is string =>
        !!selector && (typeof document === 'undefined' || validSelector(selector)),
    )
    .join(',')
}
export function knownSite(host = currentHost(), path = currentPath()) {
  return !!site(host, path) || Object.hasOwn(current, host)
}

export function siteRegion(
  host = currentHost(),
  path = currentPath(),
  rule = host ? profileFor(host, path) : undefined,
) {
  const selectors = [Object.hasOwn(current, host) ? current[host] : '', ...(rule?.include ?? [])]
    .filter((selector): selector is string => !!selector && validSelector(selector))
    .join(',')
  const independent = !!rule?.multilingual || !!metadataFor(host)
  // A missing feed is normal while the app hydrates. Do not translate the
  // sidebar or the account menu during that interval.
  if (selectors && validSelector(selectors) && (independent || document.querySelector(selectors)))
    return selectors
  if (document.querySelector('#mastodon')) return '.status__content__text,.status__content--text'
  if (document.querySelector('meta[property="og:site_name"][content="Nitter"]'))
    return '.tweet-content,.quote-text'
  return ''
}

// On unlabelled article pages, look for a cluster of substantial paragraphs
// instead of treating a single oversized comment or a menu as the article.
export function articleRegion() {
  const paragraphs = document.querySelectorAll('p')
  if (paragraphs.length < 3 || paragraphs.length > 800) return ''
  const totals = new Map<HTMLElement, number>()
  let best = 0,
    total = 0,
    count = 0
  let seed: HTMLElement | undefined
  for (const p of paragraphs) {
    if (
      p.closest(
        'aside,nav,footer,form,[role=navigation],[hidden],[aria-hidden=true],[contenteditable],[id*="comment" i],[class*="comment" i],[translate=no],.notranslate,.sidebar,[data-open-translate]',
      )
    )
      continue
    const score = (p.textContent || '').trim().length
    if (score < 60 || !p.getClientRects().length) continue
    count++
    total += score
    if (score > best) {
      best = score
      seed = p
    }
    for (let el = p.parentElement; el && el !== document.body; el = el.parentElement)
      totals.set(el, (totals.get(el) ?? 0) + score)
  }
  if (count < 3 || total < 480 || !seed) return ''
  for (let el = seed.parentElement; el && el !== document.body; el = el.parentElement) {
    const score = totals.get(el) ?? 0
    if (score === best || score < total * 0.4) continue
    const selector = el.id
      ? '#' + CSS.escape(el.id)
      : Array.from(el.classList, (c) => '.' + CSS.escape(c)).join('')
    if (selector && document.querySelectorAll(selector).length === 1) return selector
  }
  return ''
}
