import { useEffect, useRef, useState } from 'preact/hooks'
import { Languages, RotateCcw, ScrollText, Settings2, Star, X } from 'lucide-preact'
import type { PageState } from '../shared/messages'
import { engine } from '../shared/catalog'
import { matchingRule } from '../shared/settings'
import { languageName, useSession } from '../ui/common'
import { dockKey, read } from './runtime'

export type DockOptions = {
  side: 'right' | 'left'
  y: number
  viewport?: { width: number; height: number }
  opacity: number
  small: boolean
  click: 'translate' | 'panel'
  hidden: string[]
}
export type DockPatch = Partial<DockOptions> | ((current: DockOptions) => Partial<DockOptions>)
export function getDock(): DockOptions {
  const raw = read<Partial<DockOptions>>(dockKey)
  const viewport = raw?.viewport
  return {
    side: raw?.side === 'left' ? 'left' : 'right',
    y: typeof raw?.y === 'number' ? Math.max(0, Math.min(1, raw.y)) : 0.43,
    viewport:
      viewport &&
      [viewport.width, viewport.height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 32768)
        ? viewport
        : undefined,
    opacity: typeof raw?.opacity === 'number' ? Math.max(30, Math.min(100, raw.opacity)) : 70,
    small: raw?.small === true,
    click: raw?.click === 'panel' ? 'panel' : 'translate',
    hidden: Array.isArray(raw?.hidden)
      ? raw.hidden.filter((x) => typeof x === 'string').slice(-500)
      : [],
  }
}

export type DockPanel = 'quick' | 'hide' | 'library'
type Props = {
  options: DockOptions
  update: (value: Partial<DockOptions>) => void
  page: PageState
  toggle: () => void
  onTranscript?: () => void
  panel: (page: DockPanel) => void
  close: () => void
  opened: boolean
  height: number
  center: number
}

interface Gesture {
  id: number
  left: number
  top: number
  dx: number
  dy: number
  moved: boolean
  held: boolean
}
export function Dock({
  options,
  update,
  page,
  toggle,
  onTranscript,
  panel,
  close,
  opened,
  height,
  center,
}: Props) {
  const { s, t, config } = useSession()
  const gesture = useRef<Gesture | null>(null)
  const hold = useRef(0)
  const hide = useRef(0)
  const menuDelay = useRef(0)
  const skip = useRef(0)
  const [hot, show] = useState(false)
  const [moving, move] = useState<{ x: number; y: number }>()
  const size = options.small ? 34 : 44
  const edge = options.side
  const top = Math.max(6, Math.min(height - size - 6, Math.round(center - size / 2)))
  const enabled = page.running
  const target = matchingRule(s.rules, location.hostname)?.target ?? s.target
  const label = enabled
    ? t('显示原文', 'Show original')
    : t('翻译成', 'Translate to ') + languageName(target, s.locale)
  const desc = options.click === 'panel' ? t('打开翻译面板', 'Open translation panel') : label
  const shortcut = options.click === 'panel' ? 'Alt+S' : 'Alt+A'
  const disclosure =
    !config.approved && options.click === 'translate' && !enabled
      ? (s.pageCaptions
          ? t('点击发送正文和视频字幕至 ', 'Click to send text and video captions to ')
          : t('点击即同意发送待译文字至 ', 'Click to send text to ')) + engine(s.provider).name
      : undefined
  const delayHide = () => {
    clearTimeout(hide.current)
    hide.current = window.setTimeout(() => show(false), 170)
  }
  function reveal() {
    clearTimeout(hide.current)
    show(true)
  }
  function expand(page: DockPanel) {
    clearTimeout(menuDelay.current)
    show(false)
    panel(page)
  }
  function activate() {
    show(false)
    if (options.click === 'panel') panel('quick')
    else toggle()
  }
  useEffect(
    () => () => {
      clearTimeout(hide.current)
      clearTimeout(hold.current)
      clearTimeout(menuDelay.current)
    },
    [],
  )
  useEffect(() => {
    if (opened) clearTimeout(menuDelay.current)
  }, [opened])
  const progress = page.running && page.busy
  const Icon = enabled ? RotateCcw : Languages
  const placement = moving
    ? { left: moving.x + 'px', top: moving.y + 'px' }
    : { [edge]: '0px', top: top + 'px' }
  return (
    <div
      class={
        'ot-dock ' +
        edge +
        (moving ? ' dragging' : '') +
        (opened ? ' opened' : '') +
        (hot ? ' hot' : '') +
        (options.small ? ' mini' : '')
      }
      style={{ ...placement, '--ball': size + 'px', '--idle': options.opacity / 100 }}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') reveal()
      }}
      onPointerLeave={delayHide}
      onFocusIn={(e) => {
        if ((e.target as Element).matches(':focus-visible')) reveal()
      }}
      onFocusOut={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) delayHide()
      }}
    >
      <button
        class={'ot-ball' + (enabled ? ' active' : '') + (progress ? ' loading-page' : '')}
        type="button"
        aria-label={desc}
        aria-description={disclosure}
        aria-busy={progress || false}
        aria-pressed={enabled}
        aria-keyshortcuts={shortcut}
        data-ot-ball=""
        onTouchStart={(e) => {
          // Pointer-up handles taps. Suppress the delayed compatibility click, which
          // could otherwise hit a menu button under a finger after a long press.
          if (e.isTrusted && e.cancelable) e.preventDefault()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (e.isTrusted && !gesture.current?.held) expand('quick')
        }}
        onPointerDown={(e) => {
          if (!e.isTrusted || e.button !== 0 || !e.isPrimary) return
          e.stopPropagation()
          const r = e.currentTarget.getBoundingClientRect()
          const g: Gesture = {
            id: e.pointerId,
            left: e.clientX,
            top: e.clientY,
            dx: e.clientX - r.x,
            dy: e.clientY - r.y,
            moved: false,
            held: false,
          }
          gesture.current = g
          skip.current = 0
          e.currentTarget.setPointerCapture(e.pointerId)
          clearTimeout(hold.current)
          hold.current = window.setTimeout(() => {
            if (gesture.current !== g || g.moved) return
            g.held = true
            skip.current = Date.now() + 1000
            expand('quick')
          }, 500)
        }}
        onPointerMove={(e) => {
          const g = gesture.current
          if (!g || g.id !== e.pointerId || g.held) return
          if (!g.moved && Math.hypot(e.clientX - g.left, e.clientY - g.top) < 7) return
          if (!g.moved) {
            clearTimeout(hold.current)
            g.moved = true
            close()
            show(false)
          }
          move({
            x: Math.max(0, Math.min(innerWidth - size, e.clientX - g.dx)),
            y: Math.max(6, Math.min(height - size - 6, e.clientY - g.dy)),
          })
        }}
        onPointerUp={(e) => {
          const g = gesture.current
          if (!g || g.id !== e.pointerId) return
          clearTimeout(hold.current)
          gesture.current = null
          const touch = e.pointerType === 'touch'
          if (g.moved || g.held || touch) skip.current = Date.now() + 800
          if (touch && e.isTrusted && !g.moved && !g.held) activate()
          if (g.moved) {
            update({
              side: e.clientX < innerWidth / 2 ? 'left' : 'right',
              y: Math.max(0, Math.min(1, (e.clientY - g.dy + size / 2) / height)),
              viewport: matchMedia('(pointer: coarse)').matches
                ? { width: innerWidth, height }
                : undefined,
            })
            move(undefined)
            // Touch has no hover toolbar. Open only on release, after saving
            // the new anchor, and swallow the compatibility click above.
            if (touch && e.isTrusted) expand('quick')
          }
        }}
        onPointerCancel={() => {
          clearTimeout(hold.current)
          gesture.current = null
          move(undefined)
          skip.current = Date.now() + 800
        }}
        onClick={(e) => {
          e.stopPropagation()
          if (!e.isTrusted || (e.detail !== 0 && Date.now() < skip.current)) return
          activate()
        }}
      >
        <Icon size={options.small ? 18 : 23} strokeWidth={2.15} />
        {page.failed > 0 && <span class="ot-flag" />}
      </button>
      {!opened && !moving && (
        <div class="ot-tools" aria-hidden={!hot}>
          <button
            tabIndex={hot ? 0 : -1}
            title={t('翻译面板', 'Translation panel') + ' · Alt+S'}
            aria-label={t('翻译面板', 'Translation panel')}
            onPointerEnter={(e) => {
              if (e.isTrusted && e.pointerType === 'mouse' && !e.buttons)
                menuDelay.current = window.setTimeout(() => expand('quick'), 500)
            }}
            onPointerLeave={() => clearTimeout(menuDelay.current)}
            onPointerDown={() => clearTimeout(menuDelay.current)}
            onClick={(e) => {
              if (e.isTrusted) expand('quick')
            }}
          >
            <Settings2 size={17} />
          </button>
          {onTranscript && ((page.transcript ?? 0) > 0 || page.captions || page.voice) && (
            <button
              key="transcript"
              tabIndex={hot ? 0 : -1}
              title={
                t('字幕记录', 'Transcript') + ((page.transcript ?? 0) > 0 ? ` (${page.transcript})` : '')
              }
              aria-label={t('字幕记录', 'Transcript')}
              onClick={(e) => {
                if (e.isTrusted) {
                  show(false)
                  onTranscript()
                }
              }}
            >
              <ScrollText size={16} />
            </button>
          )}
          <button
            tabIndex={hot ? 0 : -1}
            title={t('我的收藏', 'Saved translations')}
            aria-label={t('我的收藏', 'Saved translations')}
            onClick={(e) => {
              if (e.isTrusted) expand('library')
            }}
          >
            <Star size={17} />
          </button>
          <button
            tabIndex={hot ? 0 : -1}
            title={t('隐藏悬浮球', 'Hide floating button')}
            aria-label={t('隐藏悬浮球', 'Hide floating button')}
            onClick={(e) => {
              if (e.isTrusted) expand('hide')
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}
      {!moving && !opened && hot && (
        <div class={'ot-tip' + (top < 96 ? ' below' : '')} role="tooltip">
          <strong>{desc}</strong>
          <kbd>{shortcut}</kbd>
          {disclosure && <small>{disclosure}</small>}
        </div>
      )}
    </div>
  )
}
