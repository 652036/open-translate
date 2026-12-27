import { compact, marker } from '../shared/text-utils'
import type { Mark, Segment } from './segments'
import { description } from './twitter-profile'

// A timeline is frequently empty at start and on client-side navigation. Never
// fall back to scanning an unpopulated column, even in full-page mode.
export const twitter = /^(?:(?:www|mobile|pro|tweetdeck)\.)?(?:x|twitter)\.com$/.test(location.hostname)
export const postText = [
  '[data-testid=tweetText]',
  'article :is(.tweet-text,.js-quoted-tweet-text)',
  // X also serves a layout without tweetText on detail and embedded posts.
  ':is([data-navigation-stop],[data-slot=embedded-tweet-frame]) article [dir=auto].text-primary.whitespace-pre-wrap:is(.text-body,.text-lead)',
].join(',')
const articleText =
  ':is([data-testid=twitterArticleReadView],[data-testid=twitterArticleRichTextView],[data-testid=longformRichTextComponent],article .x-article-body)'
export const tweetBodies = [
  postText,
  description,
  ':is([data-testid="card.layoutSmall.detail"],[data-testid="card.layoutLarge.detail"],[data-testid=developerBuiltCardContainer]) > div:nth-child(2):not(:has([role=heading],h2,h3,[data-testid$=".title"]))',
  '[data-testid=twitterArticleTitle]',
  articleText + ' :is([data-block=true],.longform-unstyled,p,h1,h2,h3,h4,li,blockquote)',
  '[data-testid="card.layoutLarge.detail"] [data-testid$=".title"]',
  '[data-testid="card.layoutSmall.detail"] [data-testid$=".title"]',
  '[data-testid="card.wrapper"] :is(h2,h3,[role=heading])',
].join(',')

export const tweetControls =
  'button,[role=button],[data-testid=tweet-text-show-more-link],[data-testid=translateTweet]'
// A verified profile bio can live inside a clickable header. Controls and
// metadata inside the bio are still skipped by the regular serializer.
export const profileExcluded = [
  'button,time,nav,form,[role=toolbar],[role=menu],[role=navigation],[role=tab]',
  '[data-testid=tweet-text-show-more-link],[data-testid=translateTweet]',
  '[data-testid=sidebarColumn],[data-testid=videoComponent],[data-testid=userFollowIndicator]',
  '[data-testid=User-Name],[data-testid=UserName]',
  '[data-testid=socialContext],[data-testid=Tweet-User-Avatar]',
  '[data-testid^="tweetTextarea"],[data-testid^="dm" i],[data-testid=conversation]',
].join(',')
export const tweetExcluded =
  profileExcluded + ',header,[role=button],[data-testid=UserProfileHeader_Items]'

// Article paragraphs can be nested inside Draft.js blocks. Discovery and
// subsequent edits must agree about which node owns the translation.
export function tweetBodyAt(element: Element | null) {
  let body = element?.closest<HTMLElement>(tweetBodies) ?? null
  for (;;) {
    const outer = body?.parentElement?.closest<HTMLElement>(tweetBodies)
    if (!outer) return body
    body = outer
  }
}

export function readableTweet(parent: HTMLElement) {
  return (
    !/^\/(?:i\/)?(?:messages|chat|compose)(?:\/|$)/i.test(location.pathname) &&
    tweetBodyAt(parent) === parent
  )
}
const quote = '[role=link],[data-testid=quoteTweet],[data-slot=embedded-tweet-frame]'
const conversation =
  '[aria-label="Timeline: Conversation" i],[aria-label="时间线：对话"],[aria-label="时间线：会话"],[data-testid=conversationTimeline]'
// Find the actual focal post by permalink, never by the order in which a
// virtualized feed happens to have loaded its rows. A quote is not a reply.
export function replySubject(parent: HTMLElement) {
  const status = /^\/([\w]{1,15})\/status\/(\d{1,22})\/?$/.exec(location.pathname)
  if (!status || !parent.matches('[data-testid=tweetText]') || parent.closest(quote)) return
  const article = parent.closest('article')
  if (
    !article ||
    article.querySelector('[data-testid=placementTracking],[data-testid=promotedIndicator]')
  )
    return
  const [, handle, id] = status
  const thread = article.closest(conversation)
  const scope = thread ?? article.closest('[data-testid=primaryColumn],main')
  if (!scope) return
  const explicit = article.getAttribute('data-in-reply-to-status-id')
  if (explicit && explicit !== id) return
  const replyLabel = article.querySelector(
    ':is([data-testid=replyingTo],[data-testid=tweetReplyContext]) a[href="/' + handle + '" i]',
  )
  if (!explicit && !replyLabel && !thread) return
  const permalink = '/' + handle + '/status/' + id
  for (const time of scope.querySelectorAll<HTMLTimeElement>('article a[href] time')) {
    const link = time.closest('a')
    if (
      !link ||
      link.origin !== location.origin ||
      link.pathname.toLowerCase() !== permalink.toLowerCase() ||
      link.closest(quote)
    )
      continue
    const focus = link.closest('article')
    if (
      !focus ||
      focus === article ||
      !(focus.compareDocumentPosition(article) & Node.DOCUMENT_POSITION_FOLLOWING)
    )
      return
    const body = focus.querySelector<HTMLElement>('[data-testid=tweetText]')
    if (body && !body.closest(quote) && body.closest('article') === focus) return body
  }
}
// A translator can keep the real line break but move its placeholder before
// a trailing verb. Only rejoin plain text on that same line, never a link.
export function alignTweetBreaks(item: Segment, result: string) {
  if (!result.includes('\n')) return result
  const lines = result.split('\n')
  const source = item.text.split('\n')
  if (source.length !== lines.length) return result
  for (let i = 0; i < lines.length - 1; i++) {
    const group = /(?:⟦\d+⟧)+$/u.exec(source[i])?.[0]
    if (!group || lines[i].endsWith(group)) continue
    const index = lines[i].indexOf(group)
    if (index < 0) continue
    const tail = lines[i].slice(index + group.length)
    if (/[⟦⟧]/.test(tail) || !tail.trim()) continue
    if (
      [...group.matchAll(marker)].every((m) =>
        ['newline', 'br'].includes(item.marks[Number(m[1])]?.type),
      )
    )
      lines[i] = lines[i].slice(0, index) + tail.trimStart() + group
  }
  return lines.join('\n')
}

// Split around the existing DOM elements. Only literal text (including
// newlines in a text node) can be written back. Never rewrite a link label,
// emoji, inline code or the markup of an untrusted translation.
function runs(text: string, marks: Mark[]) {
  const parts = text.split(marker)
  const output: string[] = []
  let line = ''
  let link = false
  for (let i = 0; i < parts.length; i += 2) {
    if (!link) line += parts[i].replace(/\s+/gu, ' ')
    const mark = marks[Number(parts[i + 1])]
    if (mark?.type === 'open' && mark.tag === 'a') link = true
    if (link && mark?.type !== 'close') continue
    link = false
    if (mark?.type === 'newline') line += '\n'
    else if (mark?.type === 'text') line += mark.value
    else {
      output.push(line.replace(/[ \t]*\n[ \t]*/g, '\n').trim())
      line = ''
    }
  }
  return output
}

// Keep the exact nodes, React listeners, line boxes and native link handling
// in translation-only mode. If the mapping is ambiguous, don't patch at all.
export function replaceTweetText(item: Segment, translated: string) {
  if (!item.textNodes?.length) return
  const source = runs(item.text, item.marks)
  const target = runs(translated, item.marks)
  if (source.length !== target.length) return
  const edits: { node: Text; before: string; after: string }[] = []
  for (let i = 0; i < source.length; i++) {
    if (!source[i] && !target[i]) continue
    const node = item.textNodes[edits.length]
    if (!node || !target[i] || compact(node.data) !== compact(source[i])) return
    const before = node.data
    // Retain the actual spacing around adjacent anchors, blank lines, tabs
    // and indentation. Only substitute the readable part of each source line.
    const lines = target[i].split('\n').filter(Boolean)
    let index = 0
    const after = before.replace(/[^\r\n]+/g, (line) => {
      if (!line.trim()) return line
      const start = line.length - line.trimStart().length
      return line.slice(0, start) + (lines[index++] ?? '') + line.slice(line.trimEnd().length)
    })
    if (index !== lines.length) return
    edits.push({ node, before, after })
  }
  if (edits.length !== item.textNodes.length) return
  for (const { node, after } of edits) node.data = after
  return () => {
    // A recycled post or an expanded reply can have newer text by now.
    for (const { node, before, after } of edits) if (node.data === after) node.data = before
  }
}

export function longPostBody(parent: HTMLElement) {
  return twitter && (parent.matches(postText) || !!parent.closest(articleText))
}

// Limit any extra space to a text-only wrapper. Never grow a shared card,
// a timeline row, a media container or the whole article.
function textWrapper(parent: HTMLElement) {
  const box = parent.parentElement
  if (
    box?.tagName === 'DIV' &&
    box.childElementCount === 1 &&
    !box.matches('[role],[data-testid]') &&
    !Array.from(box.childNodes).some((node) => node instanceof Text && node.data.trim())
  )
    return box
}

const moreControl = '[data-testid=tweet-text-show-more-link]'

// Some previews reveal existing spans by changing only a class or inline
// style. Observe these small text trees, not the virtual timeline's styles.
export function watchPreview(parent: HTMLElement, refresh: () => void) {
  if (!longPostBody(parent)) return
  const wrapper = textWrapper(parent)
  const more =
    parent.querySelector(moreControl) ??
    (wrapper ?? parent).parentElement?.querySelector(
      ':scope > ' + moreControl + ',:scope > div > ' + moreControl,
    )
  if (!more) return
  const observer = new MutationObserver((records) => {
    // Hover and focus often restyle the control without changing the post.
    if (
      records.some(
        (record) =>
          record.attributeName === 'aria-expanded' ||
          (record.target instanceof Element &&
            !record.target.closest(tweetControls + ',[data-open-translate]')),
      )
    )
      refresh()
  })
  const styles = { attributeFilter: ['style', 'class'] }
  observer.observe(parent, { ...styles, subtree: true })
  if (wrapper) observer.observe(wrapper, styles)
  observer.observe(more, { attributeFilter: ['aria-expanded'] })
  return observer
}

// Release only boxes clipping the rendered copy, undoing our own flags when
// the source changes. Keep the site's controls and hidden spans intact.
export function fitTweet(parent: HTMLElement) {
  const post = longPostBody(parent)
  const wrapper = post && textWrapper(parent)
  const changed: HTMLElement[] = []
  for (const box of [parent, wrapper]) {
    if (!box || box.hasAttribute('data-ot-unclamp') || box.scrollHeight <= box.clientHeight + 1) continue
    const style = getComputedStyle(box)
    if (
      Number.parseInt(style.webkitLineClamp) ||
      (post && Number.parseFloat(style.maxHeight) > 0 && /^(hidden|clip)$/.test(style.overflowY))
    ) {
      box.dataset.otUnclamp = 'true'
      changed.push(box)
    }
  }
  if (changed.length)
    return () => {
      for (const box of changed) delete box.dataset.otUnclamp
    }
}
