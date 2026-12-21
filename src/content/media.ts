import { twitter } from './twitter'
import { composedClosest, shadowHost } from './segments'

export type ControlRect = () => DOMRect | undefined

// A padded inline element can leave WebKit's last line off-center on wrap.
// Keep the background in one centered box and balance its text independently.
export const captionRow =
  'display:block;box-sizing:border-box;width:fit-content;max-width:100%;margin-inline:auto;text-align:center;white-space:pre-line;overflow-wrap:anywhere;text-wrap:balance;'

export function captionBackground(opacity: number, rgb = '9, 27, 24') {
  const alpha = Math.max(0, Math.min(100, opacity)) / 100
  return `rgba(${rgb}, ${Number(alpha.toFixed(2))})`
}

function composedContains(ancestor: Element, node: Element) {
  for (let el: Element | null = node; el; el = shadowHost(el)) {
    if (ancestor.contains(el)) return true
  }
  return false
}

export function visibleRect(node: Element, ignoreOpacity = false) {
  if (document.fullscreenElement && !composedContains(document.fullscreenElement, node)) return
  if (
    twitter &&
    (/^\/(?:i\/)?(?:messages|chat|compose)(?:\/|$)/i.test(location.pathname) ||
      composedClosest(
        node,
        '[data-testid^="dm" i],[data-testid=conversation],[data-testid=tweetText],[data-testid=UserDescription]',
      ))
  )
    return
  const r = node.getBoundingClientRect()
  if (
    !r.width ||
    !r.height ||
    r.top >= innerHeight ||
    r.bottom <= 0 ||
    r.left >= innerWidth ||
    r.right <= 0 ||
    !node.checkVisibility({ checkOpacity: !ignoreOpacity, checkVisibilityCSS: true }) ||
    composedClosest(
      node,
      '[data-open-translate],[hidden],[inert],[aria-hidden=true],[translate=no],textarea,input,[contenteditable]:not([contenteditable=false])',
    ) ||
    getComputedStyle(node).visibility === 'hidden'
  )
    return
  return r
}
// Anchor both languages to the visible player's midpoint. A side control can
// narrow the available line symmetrically, but must never move that midpoint.
export function placeCaption(
  host: HTMLElement,
  line: HTMLElement,
  rect: DOMRect,
  scale: number,
  control: ControlRect,
  mode: 'captions' | 'audio' | 'voice',
  originalTop?: number,
  offset = 0,
) {
  const audio = mode === 'audio'
  const baseRatio = mode === 'voice' ? 0.84 : 0.78
  const ratio = Math.max(0.2, Math.min(0.96, baseRatio - offset / 100))
  const y = audio ? (rect.top >= 148 ? rect.top - 6 : rect.bottom + 136) : rect.top + rect.height * ratio
  let top = Math.min(innerHeight - 12, Math.max(82, y))
  // DOM captions can wrap above the usual bottom margin. Ignore full-height
  // player containers and captions positioned in the upper part of the frame.
  if (
    originalTop !== undefined &&
    originalTop > rect.top + rect.height * 0.35 &&
    originalTop < rect.bottom
  )
    top = Math.min(top, Math.max(82, originalTop - 6))
  const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2
  let half = Math.min(x, innerWidth - x) - 8
  const ball = control()
  if (ball?.width && ball.height && ball.top < top + 6 && ball.bottom > top - (170 * scale) / 100) {
    const space = Math.max(ball.left - x, x - ball.right) - 12
    // A small player near the dock (or a drag across the video) can leave
    // too little room for a line. Clear the control vertically in that case.
    if (space >= 70) half = Math.min(half, space)
    else if (ball.top >= 90) top = Math.min(top, ball.top - 8)
  }
  const width = Math.max(1, Math.min(half * 2, audio ? 560 : Math.max(140, rect.width * 0.94), 1120))
  host.style.setProperty('left', x + 'px', 'important')
  host.style.setProperty('top', top + 'px', 'important')
  host.style.setProperty('width', width + 'px', 'important')
  line.style.fontSize =
    (Math.max(14, Math.min(30, (audio ? width : rect.width) / 42)) * scale) / 100 + 'px'
}
