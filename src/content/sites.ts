import profiles from '../../third_party/immersive-translate/sites.json'
import { firstPartyRules, type SiteRule } from './site-registry'

export type Profile = {
  hosts: string[]
  path?: string
  include: string[]
  exclude?: string[]
  multilingual?: boolean
  splitBreaks?: boolean
  allowPre?: boolean
}

export type ResolvedSite = {
  profile: Profile | undefined
  include: string
  independentPosts: boolean
  siteExclusions: string
  knownSite: boolean
  splitBreaks: boolean
  allowPre: boolean
}

const sites: Profile[] = profiles

function hostMatches(host: string, pattern: string) {
  return pattern.startsWith('*.')
    ? host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1
    : host === pattern
}

function ruleMatches(rule: { hosts: string[]; path?: string }, host: string, path: string) {
  return (
    rule.hosts.some((domain) => hostMatches(host, domain)) &&
    (!rule.path || new RegExp(rule.path).test(path))
  )
}

export function profileFor(host: string, path: string): Profile | undefined {
  return sites.find((rule) => ruleMatches(rule, host, path))
}

export function firstPartyRuleFor(host: string, path: string): SiteRule | undefined {
  return firstPartyRules.find((rule) => ruleMatches(rule, host, path))
}

function validCssSelector(input: string) {
  if (!input.trim()) return false
  if (typeof document === 'undefined') return true
  try {
    document.createDocumentFragment().querySelector(input)
    return true
  } catch {
    return false
  }
}

function cleanSelectors(list: string[]) {
  return [...new Set(list.map((s) => s.trim()).filter((s) => validCssSelector(s)))]
}

export function resolveSite(host: string, path = '/'): ResolvedSite {
  if (!host) {
    return {
      profile: undefined,
      include: '',
      independentPosts: false,
      siteExclusions: '',
      knownSite: false,
      splitBreaks: false,
      allowPre: false,
    }
  }
  const archive = profileFor(host, path)
  const override = firstPartyRuleFor(host, path)

  if (override?.mode === 'suppress') {
    return {
      profile: undefined,
      include: '',
      independentPosts: false,
      siteExclusions: '',
      knownSite: false,
      splitBreaks: false,
      allowPre: false,
    }
  }

  let profile: Profile | undefined
  if (override?.mode === 'replace') {
    profile = {
      hosts: override.hosts,
      path: override.path,
      include: cleanSelectors(override.include ?? []),
      exclude: override.exclude ? cleanSelectors(override.exclude) : undefined,
      multilingual: override.multilingual,
      splitBreaks: override.splitBreaks,
      allowPre: override.allowPre,
    }
  } else if (override?.mode === 'merge') {
    const include = cleanSelectors([...(override.include ?? []), ...(archive?.include ?? [])])
    const exclude = cleanSelectors([...(archive?.exclude ?? []), ...(override.exclude ?? [])])
    profile = {
      hosts: override.hosts,
      path: override.path ?? archive?.path,
      include,
      exclude: exclude.length ? exclude : undefined,
      multilingual: override.multilingual ?? archive?.multilingual,
      splitBreaks: override.splitBreaks ?? archive?.splitBreaks,
      allowPre: override.allowPre ?? archive?.allowPre,
    }
  } else if (archive) {
    profile = {
      ...archive,
      include: cleanSelectors(archive.include),
      exclude: archive.exclude ? cleanSelectors(archive.exclude) : undefined,
    }
  }

  const independentPosts = !!profile?.multilingual
  const exclusions = cleanSelectors([
    ...(profile?.exclude ?? []),
    ...(independentPosts ? ['time', '[role=toolbar]', '[role=menuitem]', '[role=button]'] : []),
  ])
  const include = profile?.include.join(',') ?? ''

  return {
    profile,
    include,
    independentPosts,
    siteExclusions: exclusions.join(','),
    knownSite: !!profile,
    splitBreaks: !!profile?.splitBreaks,
    allowPre: !!profile?.allowPre,
  }
}

export function currentSite(): ResolvedSite {
  return typeof location === 'undefined'
    ? resolveSite('', '/')
    : resolveSite(location.hostname, location.pathname)
}

export function siteRegion(resolved = currentSite()) {
  const selectors = resolved.include
  // A missing feed is normal while the app hydrates. Do not translate the
  // sidebar or the account menu during that interval.
  if (selectors && validCssSelector(selectors)) {
    if (resolved.independentPosts || document.querySelector(selectors)) return selectors
  }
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
