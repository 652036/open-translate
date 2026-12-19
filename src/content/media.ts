import { twitter } from './twitter'

export type ControlRect = () => DOMRect | undefined

export function visibleRect(node: Element) {
  if (document.fullscreenElement && !document.fullscreenElement.contains(node)) return
  if (
    twitter &&
    (/^\/(?:i\/)?(?:messages|chat|compose)(?:\/|$)/i.test(location.pathname) ||
      node.closest(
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
    !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
    node.closest(
      '[data-open-translate],[hidden],[inert],[aria-hidden=true],[translate=no],textarea,input,[contenteditable]:not([contenteditable=false])',
    ) ||
    getComputedStyle(node).visibility === 'hidden'
  )
    return
  return r
}
// Reserve only the edge occupied by the draggable control. Both overlays float
// above the player and never resize it or write to its own captions.
export function placeCaption(
  host: HTMLElement,
  line: HTMLElement,
  rect: DOMRect,
  scale: number,
  control: ControlRect,
  mode: 'captions' | 'audio' | 'voice',
) {
  const audio = mode === 'audio'
  const y = audio
    ? rect.top >= 148
      ? rect.top - 6
      : rect.bottom + 136
    : rect.top + rect.height * (mode === 'voice' ? 0.84 : 0.78)
  const top = Math.min(innerHeight - 12, Math.max(82, y))
  let start = 8,
    end = innerWidth - 8
  const ball = control()
  if (ball?.width && ball.height && ball.top < top + 6 && ball.bottom > top - (170 * scale) / 100) {
    if (ball.right <= innerWidth / 2) start = Math.max(start, ball.right + 12)
    else if (ball.left >= innerWidth / 2) end = Math.min(end, ball.left - 12)
  }
  const width = Math.max(1, Math.min(end - start, audio ? 560 : Math.max(140, rect.width * 0.94), 1120))
  const x = Math.max(start + width / 2, Math.min(end - width / 2, rect.left + rect.width / 2))
  host.style.setProperty('left', x + 'px', 'important')
  host.style.setProperty('top', top + 'px', 'important')
  host.style.setProperty('width', width + 'px', 'important')
  line.style.fontSize =
    (Math.max(14, Math.min(30, (audio ? width : rect.width) / 42)) * scale) / 100 + 'px'
}
