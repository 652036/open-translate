import type { Settings, Rule } from '../shared/settings'

// Profile chrome has short, predictable labels. Keep it out of the translation
// queue, including account handles, social graph, counts and verification prompts.
const months =
  'January February March April May June July August September October November December'.split(' ')
const actions: Record<string, string> = {
  Message: '私信|私訊',
  Follow: '关注|追蹤',
  Following: '已关注|正在追蹤',
  Unfollow: '取消关注|取消追蹤',
  Subscribe: '订阅|訂閱',
  Subscribed: '已订阅|已訂閱',
  'Edit profile': '编辑资料|編輯個人資料',
  'Set up profile': '设置资料|設定個人資料',
  'View more': '查看更多',
  'Show more': '显示更多|顯示更多',
  'Get verified': '获取认证|取得認證',
  'Get Verified': '获取认证|取得認證',
  'Follow back': '回关|回追',
  Pending: '待确认|待確認',
  Requested: '已请求|已提出請求',
  'View profile': '查看资料|查看個人資料',
  'Send message': '发送私信|傳送私訊',
  'Show less': '收起',
  'View all': '查看全部',
  'View more replies': '查看更多回复|查看更多回覆',
}
const sections: Record<string, string> = {
  Posts: '帖子|貼文',
  Replies: '回复|回覆',
  Highlights: '精选|精選',
  Articles: '文章',
  Media: '媒体|媒體',
  Likes: '喜欢|喜歡',
  Videos: '视频|影片',
  Subscribers: '订阅者|訂閱者',
}
const details: Record<string, string> = {
  'Follows you': '关注了你|正在追蹤你',
  'Not followed by anyone you’re following': '你关注的人都没有关注此账号|你追蹤的人都沒有追蹤此帳號',
  'Followers you know': '你认识的粉丝|你認識的跟隨者',
  'Get verified like': '像',
  'to stand out and get boosted reach.':
    '一样获得认证，让更多人看到你的内容。|一樣取得認證，讓更多人看見你的內容。',
  'Get verified': '获取认证|取得認證',
}
export const description = '[data-testid="UserDescription" i]'
const skip = [
  'article',
  '[role=article]',
  '[data-testid="tweetText"]',
  '[data-testid=quoteTweet]',
  '[data-testid="UserName"]',
  '[data-testid="User-Name"]',
  description,
  '[data-testid="UserUrl"]',
  '[data-testid="sidebarColumn"]',
  '[data-testid="UserCell"]',
  '[data-testid^="dm" i]:not([data-testid="DMButton" i])',
  '[data-testid="conversation"]',
  '[data-open-translate]',
  '[role=dialog]',
  '[role=menu]',
  '[role=navigation]:not(:has([role=tab]))',
  '[hidden]',
  '[inert]',
  '[aria-hidden=true]',
  '[translate=no]',
  '.notranslate',
  '[contenteditable]:not([contenteditable=false])',
  'script',
  'style',
  'svg',
  'form',
  'input',
  'textarea',
  'video',
  'pre',
  'code',
].join(',')
const profileMarker =
  '[data-testid="UserName"],[data-testid="UserProfileHeader_Items"],[data-testid="UserJoinDate"],[data-testid="UserDescription"]'

function handle() {
  const match =
    /^\/(\w{1,15})(?:\/(?:with_replies|highlights|media|articles|likes|videos|superfollows))?\/?$/i.exec(
      location.pathname,
    )
  if (
    match &&
    !/^(?:i|home|messages|settings|login|signup|explore|search|compose|notifications|chat|jobs|communities|bookmarks|lists|premium)$/i.test(
      match[1],
    )
  )
    return match[1].toLowerCase()
}

function profileRoot() {
  return (
    document.querySelector<HTMLElement>('[data-testid=primaryColumn]') ??
    document.querySelector<HTMLElement>('main,[role=main]')
  )
}

const outsideProfile = [
  'article,aside,nav,form,dialog,button,a,h1,h2,h3',
  '[role=article],[role=feed],[role=dialog],[role=link],[role=heading],[role=tablist]',
  '[data-testid=User-Name],[data-testid=UserName],[data-testid=UserCell],[data-testid=sidebarColumn]',
  '[data-testid=UserUrl],[data-testid=UserLocation],[data-testid=UserJoinDate]',
  '[data-testid=tweetText],[data-testid^="dm" i],[data-testid=conversation],[data-open-translate]',
  '[hidden],[inert],[aria-hidden=true],.sr-only,[contenteditable]:not([contenteditable=false])',
].join(',')

// A profile in the newer X layout has no test IDs. Bound the search to the
// identity and the current account's own metadata links, never the feed.
export function profileBio() {
  const user = handle()
  const root = user && profileRoot()
  if (!root) return
  const named = root.querySelector<HTMLElement>(description)
  if (named && !named.closest(outsideProfile)) return named
  const end = root.querySelector(
    ['about', 'following', 'followers', 'verified_followers']
      .map((part) => 'a[href="/' + user + '/' + part + '" i]')
      .join(','),
  )
  const name =
    root.querySelector('[data-testid=UserName]') ??
    root.querySelector('h1:not(.sr-only,[hidden],[aria-hidden=true])')
  if (!end || !name || !(name.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING)) return
  let area = name.parentElement
  while (area && !area.contains(end)) area = area.parentElement
  if (!area) return
  const identity = document.createRange()
  identity.setStartAfter(name)
  for (const bio of area.querySelectorAll<HTMLElement>('div[dir=auto],p[dir=auto]')) {
    if (end.compareDocumentPosition(bio) & Node.DOCUMENT_POSITION_FOLLOWING) break
    if (
      !(name.compareDocumentPosition(bio) & Node.DOCUMENT_POSITION_FOLLOWING) ||
      name.contains(bio) ||
      bio.contains(end) ||
      bio.closest(outsideProfile + ',[role=button]') ||
      bio.querySelector('h1,h2,h3,div[dir=auto],article') ||
      bio.textContent?.trim().toLowerCase() === '@' + user
    )
      continue
    // An affiliation badge can have exactly the same typography as the bio.
    // In the unmarked layout the actual bio starts after the account handle.
    if (name.matches('h1')) {
      identity.setEndBefore(bio)
      if (!new RegExp('@' + user + '(?!\\w)', 'i').test(identity.toString())) continue
    }
    if (
      bio.matches('.whitespace-pre-wrap.text-body') ||
      (name.matches('[data-testid=UserName]') && getComputedStyle(bio).whiteSpace === 'pre-wrap')
    )
      return bio
  }
}
function wording(text: string, el: HTMLElement, user: string, tw: boolean) {
  const label = (raw: string) => {
    const [cn, traditional] = raw.split('|')
    return tw ? (traditional ?? cn) : cn
  }
  const link = el.closest('a')
  if (link && link.origin === location.origin) {
    const path = link.pathname.toLowerCase().replace(/\/$/, '')
    if (
      path === '/' + user + '/following' ||
      path === '/' + user + '/followers' ||
      path === '/' + user + '/verified_followers'
    ) {
      const count = /^((?:[\d,.\u00a0]+[KMB]?\s*)?)(Following|Followers?|Verified Followers?)$/i.exec(
        text,
      )
      if (count) {
        if (/^following$/i.test(count[2])) return count[1] + label('正在关注|正在追蹤')
        const counter = count[1] || /\d/.test(link.textContent ?? '') ? '位' : ''
        const title = /^verified/i.test(count[2])
          ? label('认证粉丝|已認證的跟隨者')
          : label('粉丝|跟隨者')
        return count[1] + counter + title
      }
    }
  }
  if (
    Object.hasOwn(sections, text) &&
    el.closest('[role=tab],[role=tablist],[data-testid=ScrollSnap-List]')
  )
    return label(sections[text])
  if (
    Object.hasOwn(actions, text) &&
    el.closest('button,[role=button],a[data-testid],a[href^="/messages"]')
  )
    return label(actions[text])
  if (el.closest('h1,h2,h3,[role=heading]')) return
  if (Object.hasOwn(details, text)) return label(details[text])
  if (/^\d/.test(text)) {
    const count = /^([\d,.]+[KMB]?)\s+(?:posts?|tweets?)$/i.exec(text)
    if (count) return count[1] + label(' 条帖子| 則貼文')
  }
  if (
    /^(?:posts?|tweets?)$/i.test(text) &&
    (/^\s*[\d,.]+[KMB]?\s*$/i.test(el.previousSibling?.textContent ?? '') ||
      /^\s*[\d,.]+[KMB]?\s*(?:posts?|tweets?)\s*$/i.test(el.textContent ?? ''))
  )
    return label('条帖子|則貼文')
  if (el.closest('[data-testid=UserLocation]')) {
    if (text === 'UK' || text === 'United Kingdom') return label('英国|英國')
    if (text === 'US' || text === 'USA' || text === 'United States') return label('美国|美國')
  }
  const dateField =
    el.closest('[data-testid=UserJoinDate]') ??
    (link?.origin === location.origin && link.pathname.toLowerCase() === '/' + user + '/about'
      ? link
      : null)
  if (dateField || el.closest('[data-testid=UserProfileHeader_Items]')) {
    if (dateField && text === 'Joined') return label('加入时间|加入時間')
    const joined = /^(Joined )?([A-Z][a-z]+) (\d{4})$/.exec(text)
    if (joined && (joined[1] || dateField)) {
      const month = months.findIndex((m) => m === joined[2] || m.slice(0, 3) === joined[2]) + 1
      if (month) return joined[3] + '年' + month + '月' + (joined[1] ? '加入' : '')
    }
  }
  const notice = /^(@\w{1,15})?,?\s*you (?:aren['’]t|are not) verified yet([.!]?)$/i.exec(text)
  if (notice)
    return (
      (notice[1] ?? '') +
      (text.includes(',') ? '，' : '') +
      label('你还没有通过认证|你還沒有通過認證') +
      (notice[2] ? '。' : '')
    )
  const pitch = /^Get verified like (@\w{1,15}) to stand out and get boosted reach\.$/i.exec(text)
  if (pitch) return '像 ' + pitch[1] + ' ' + label(details['to stand out and get boosted reach.'])
}

// Never replace an element. When React updates a label in place, its new text
// becomes the new original. Removing the translator cannot undo a follow action.
export class ProfileLabels {
  private edits = new Map<Text, { before: string; after: string }>()
  get relevant() {
    return this.edits.size > 0 || !!handle()
  }
  restore() {
    for (const [node, { before, after }] of this.edits) if (node.data === after) node.data = before
    this.edits.clear()
  }
  sync(s: Settings, rule?: Rule, bio?: HTMLElement) {
    const user = handle()
    if (
      !user ||
      !s.enhance ||
      !['auto', 'en'].includes(s.source) ||
      !['zh-CN', 'zh-TW'].includes(s.target)
    )
      return this.restore()
    const root = profileRoot()
    if (
      !root ||
      (!bio &&
        !root.querySelector(profileMarker) &&
        !root.querySelector('a[href="/' + user + '/following" i],a[href="/' + user + '/about" i]'))
    )
      return this.restore()
    const excluded = rule?.exclude ? skip + ',' + rule.exclude : skip
    if (root.closest(excluded)) return this.restore()
    const visited = new Set<Text>()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n instanceof Element)
          return n === bio || n.matches(excluded) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
        return NodeFilter.FILTER_ACCEPT
      },
    })
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!(n instanceof Text) || !n.parentElement) continue
      const el = n.parentElement
      const old = this.edits.get(n)
      const before = old && old.after === n.data ? old.before : n.data
      if (before.length > 180 || el.isContentEditable || (rule?.include && !el.closest(rule.include)))
        continue
      const text = before.trim()
      if (!text) continue
      const translated = wording(
        text.replace(/\s+/g, ' ').replace(/'/g, '’'),
        el,
        user,
        s.target === 'zh-TW',
      )
      if (!translated || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
      const after = before.replace(text, () => translated)
      if (n.data !== after) n.data = after
      visited.add(n)
      this.edits.set(n, { before, after })
    }
    for (const [node, entry] of this.edits)
      if (!visited.has(node)) {
        if (node.data === entry.after) node.data = entry.before
        this.edits.delete(node)
      }
  }
}
