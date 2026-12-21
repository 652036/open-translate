import type { SelectionFrame, LocalWindow } from '../shared/senses'
import { addSheet } from './style'
import { engine } from '../shared/catalog'
import { languageName } from '../shared/languages'
import { choose, normalizeHost, type Settings } from '../shared/settings'
import { explain } from '../shared/errors'
import { rpc, translate, newGroup, cancel, type DockPatch } from '../shared/messages'
import type { Draft } from './input'

const SVG_NS = 'http://www.w3.org/2000/svg'
const ICONS = {
  languages: ['m5 8 6 6', 'm4 14 6-6 2-3', 'M2 5h12', 'M7 2h1', 'm22 22-5-10-5 10', 'M14 18h6'],
  restore: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'],
  settings: [
    'M20 7h-9',
    'M14 17H5',
    'M17 14a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
    'M7 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  ],
  star: [
    'M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z',
  ],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  globe: [
    'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z',
    'M2 12h20',
    'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z',
  ],
  eyeOff: [
    'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49',
    'M14.084 14.158a3 3 0 0 1-4.242-4.242',
    'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
    'm2 2 20 20',
  ],
} as const

function svgIcon(paths: readonly string[], size: number, strokeWidth = 2) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', String(strokeWidth))
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', d)
    svg.append(p)
  }
  return svg
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
function button(label: string, onClick: () => void, cls = '') {
  const b = element('button', cls, label)
  b.type = 'button'
  b.addEventListener('click', (event) => {
    if (event.isTrusted) {
      event.stopPropagation()
      onClick()
    }
  })
  return b
}
function position(panel: HTMLElement, rect: DOMRect) {
  const pad = 12
  panel.style.left = Math.max(pad, Math.min(rect.left, innerWidth - panel.offsetWidth - pad)) + 'px'
  const below = rect.bottom + 9
  const above = rect.top - panel.offsetHeight - 9
  panel.style.top =
    Math.max(
      pad,
      Math.min(
        below + panel.offsetHeight < innerHeight - pad ? below : above,
        innerHeight - panel.offsetHeight - pad,
      ),
    ) + 'px'
}

export type DockStatus = {
  running: boolean
  busy: boolean
  failed: number
  approved: boolean
}
export type DockActions = {
  toggle: () => void
  openPanel: () => void
  openLibrary: () => void
  persistDock: (patch: DockPatch) => void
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

const sheet = `
:host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483646!important;pointer-events:none!important;display:block!important;direction:ltr!important;color-scheme:light dark!important}
.wrap{--paper:#fff;--fg:#192825;--muted:#61706e;--surface:#f1f6f4;--line:#dbe4df;--accent:#066f62;--mint:#e6f5f2;font:14px/1.5 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--fg);text-align:left;letter-spacing:normal;word-break:normal}
@media(prefers-color-scheme:dark){.system{--fg:#e8f6ef;--paper:#18221f;--muted:#9cb2aa;--surface:#243530;--line:#394943;--accent:#166e62;--mint:#1d3932}}
.dark{--fg:#e8f6ef;--paper:#18221f;--muted:#9cb2aa;--surface:#243530;--line:#394943;--accent:#166e62;--mint:#1d3932}
.wrap>*{pointer-events:auto;position:fixed;box-sizing:border-box}
button{cursor:pointer;border:none;background:var(--surface);color:var(--fg);font:inherit;font-weight:550;border-radius:9px;padding:7px 11px;white-space:nowrap}
button:hover{filter:brightness(.94)}
button:focus-visible{outline:2px solid #24af9b;outline-offset:2px}
.primary,.float.on{background:var(--accent);color:#fff}
.dock{width:var(--ball,44px);height:var(--ball,44px);display:flex;align-items:center;z-index:3;touch-action:none;user-select:none;-webkit-touch-callout:none;opacity:var(--idle,.7);transition:opacity .18s}
.dock[hidden]{display:none}
.dock.hot,.dock.opened,.dock:hover,.dock.dragging,.dock:focus-within{opacity:1}
.float,.quick{box-shadow:0 2px 6px #002d2312,0 5px 22px #002d231a;border:1px solid var(--line);background:var(--paper);padding:0}
.float{touch-action:none;width:var(--ball,44px);height:var(--ball,44px);flex:none;display:grid;place-items:center;color:var(--accent);border-radius:50%;position:relative;z-index:2;transition:box-shadow .16s}
.dock.right:not(.dragging) .float{border-radius:50% 0 0 50%;border-right:0}
.dock.left:not(.dragging) .float{border-radius:0 50% 50% 0;border-left:0}
.float.on{border-color:#ffffff80}
.float:focus-visible{outline-offset:-3px}
.float.loading::after{content:"";position:absolute;inset:3px;border-radius:50%;border:2px solid transparent;border-top-color:currentColor;animation:ot-spin 1.2s linear infinite;pointer-events:none}
@keyframes ot-spin{to{transform:rotate(360deg)}}
.flag{position:absolute;top:3px;left:3px;width:9px;height:9px;border-radius:50%;background:#ed712c;border:1px solid var(--paper);pointer-events:none}
.flag[hidden]{display:none}
.dock.dragging .float{cursor:grabbing;box-shadow:0 5px 25px #13352c38}
.tools{display:flex;align-items:center;gap:2px;position:absolute;top:50%;height:var(--ball,44px);border-radius:999px;box-shadow:0 2px 6px #002b2210,0 10px 32px #002b221b;background:var(--paper);border:1px solid var(--line);transition:opacity .13s,transform .16s,visibility .13s;visibility:hidden;opacity:0;pointer-events:none}
.dock.right .tools{right:8px;padding:3px calc(var(--ball,44px) - 3px) 3px 7px;transform:translate(12px,-50%);flex-direction:row-reverse}
.dock.left .tools{left:8px;padding:3px 7px 3px calc(var(--ball,44px) - 3px);transform:translate(-12px,-50%)}
.dock.hot:not(.dragging):not(.opened) .tools{opacity:1;pointer-events:auto;transform:translate(0,-50%);visibility:visible}
.dock.hot:not(.dragging):not(.opened) .float:not(.on){border-color:transparent;box-shadow:none}
.tools button{width:30px;height:30px;padding:0;border-radius:50%;background:transparent;color:var(--fg);display:grid;place-items:center}
.tools button:hover{background:var(--mint);color:var(--accent);filter:none}
.tip{position:absolute;width:max-content;max-width:min(280px,86vw);background:#112e2b;color:#f6fffc;padding:7px 11px;border-radius:9px;bottom:calc(100% + 8px);font-size:12px;line-height:1.55;pointer-events:none;box-shadow:0 2px 6px #002b2210,0 10px 32px #002b221b;display:none}
.dock.right .tip{right:8px}
.dock.left .tip{left:8px}
.tip.below{top:calc(100% + 8px);bottom:auto}
.dock.hot:not(.dragging):not(.opened) .tip{display:block}
.tip kbd{margin-left:9px;font-size:11px;color:#c7e2db;background:transparent;border:none;font-family:inherit}
.tip small{display:block;color:#cfede6;font-size:11px}
.quick{background:var(--accent);color:white;border-radius:10px;padding:5px 12px;font-size:13px}
.panel{background:var(--paper);max-width:calc(100vw - 24px);width:354px;border-radius:18px;box-shadow:0 10px 48px #09261c29,0 2px 9px #09261c10;border:1px solid var(--line);padding:16px;max-height:calc(100vh - 24px);overflow:auto;overscroll-behavior:contain}
.panel.hide-menu{width:248px;padding:12px}
.hide-list{display:flex;flex-direction:column;gap:4px;margin-top:8px}
.hide-list button{display:flex;align-items:center;gap:9px;width:100%;text-align:left;background:transparent;padding:8px 10px;border-radius:10px;font-weight:500}
.hide-list button:hover{background:var(--surface);filter:none}
.hide-note{margin:8px 4px 2px;font-size:12px;color:var(--muted);line-height:1.5}
.heading,.buttons{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.heading{font-size:13px;justify-content:space-between;font-weight:600}
.close{padding:0 7px;font-size:18px;background:transparent}
.source,.result{white-space:pre-wrap;overflow:auto;overflow-wrap:anywhere;max-height:min(18vh,130px);font-size:13px;color:var(--muted);margin:10px 0;line-height:1.65}
.result{font-size:16px;color:var(--fg);max-height:min(36vh,260px);border-top:1px solid var(--line);padding-top:12px}
.original{pointer-events:none;white-space:pre-wrap;overflow-wrap:anywhere;padding:12px 14px;font-size:14px;line-height:1.5;max-height:45vh;overflow:hidden;border-radius:12px}
.buttons{margin-top:15px}
.buttons button{font-size:12px}
.toast{left:50%;bottom:38px;transform:translateX(-50%);background:#132b26;border:1px solid #ffffff2a;color:#fff;max-width:min(90vw,460px);padding:12px 19px;border-radius:13px;box-shadow:0 6px 26px #0e272414}
.capture{inset:0;cursor:crosshair;touch-action:none;background:#0d291d44;color:white}
.capture>div{position:absolute;outline:2px solid #65ffdb;box-shadow:0 0 0 100vmax #0c241c55;pointer-events:none}
.capture>span{position:absolute;top:26px;left:50%;transform:translateX(-50%);background:#112c25;padding:9px 16px;border-radius:10px}
`

export class Overlay {
  readonly host = element('div')
  private wrap = element('div', 'wrap')
  private dock?: HTMLDivElement
  private float?: HTMLButtonElement
  private flag?: HTMLSpanElement
  private tools?: HTMLDivElement
  private toolButtons: HTMLButtonElement[] = []
  private tip?: HTMLDivElement
  private status: DockStatus = { running: false, busy: false, failed: 0, approved: false }
  private actions?: DockActions
  private hiddenTemporarily = false
  private hideOpen = false
  private moving?: { x: number; y: number }
  private gesture: Gesture | null = null
  private holdTimer = 0
  private hideTimer = 0
  private skipUntil = 0
  private lastIconKey = ''
  floatingRect() {
    return this.float?.getBoundingClientRect()
  }
  private panel?: HTMLElement
  private quick?: HTMLElement
  private originalTip?: HTMLElement
  private toast?: HTMLElement
  private timer = 0
  private group = ''
  private capture?: HTMLElement
  constructor(public s: Settings) {
    this.host.dataset.openTranslate = 'controls'
    this.host.translate = false
    const root = this.host.attachShadow({ mode: 'closed' })
    addSheet(root, sheet)
    root.append(this.wrap)
    document.documentElement.append(this.host)
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target !== this.host) this.dismiss()
      },
      true,
    )
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') this.dismiss()
      },
      true,
    )
    window.addEventListener(
      'scroll',
      () => {
        this.quick?.remove()
      },
      { passive: true },
    )
    window.addEventListener(
      'resize',
      () => {
        if (this.dock && !this.moving) this.positionDock()
      },
      { passive: true },
    )
  }
  private t(zh: string, en: string) {
    return choose(this.s, zh, en)
  }
  private setHot(hot: boolean) {
    if (!this.dock || !this.tools) return
    this.dock.classList.toggle('hot', hot)
    this.tools.setAttribute('aria-hidden', String(!hot))
    for (const b of this.toolButtons) b.tabIndex = hot ? 0 : -1
  }
  private reveal() {
    clearTimeout(this.hideTimer)
    this.setHot(true)
  }
  private delayHide() {
    clearTimeout(this.hideTimer)
    this.hideTimer = window.setTimeout(() => this.setHot(false), 170)
  }
  private activate() {
    this.setHot(false)
    if (this.s.dock.click === 'panel') this.actions?.openPanel()
    else this.actions?.toggle()
  }
  private removeDock() {
    clearTimeout(this.holdTimer)
    clearTimeout(this.hideTimer)
    this.gesture = null
    this.moving = undefined
    this.lastIconKey = ''
    this.dock?.remove()
    this.dock = undefined
    this.float = undefined
    this.flag = undefined
    this.tools = undefined
    this.toolButtons = []
    this.tip = undefined
  }
  private ensureDock() {
    if (this.dock) return
    const dock = element('div', 'dock')
    const float = element('button', 'float')
    float.type = 'button'
    float.dataset.otBall = ''
    const flag = element('span', 'flag')
    flag.setAttribute('aria-hidden', 'true')
    flag.hidden = true
    float.append(flag)

    dock.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') this.reveal()
    })
    dock.addEventListener('pointerleave', () => this.delayHide())
    dock.addEventListener('focusin', (e) => {
      if ((e.target as Element).matches(':focus-visible')) this.reveal()
    })
    dock.addEventListener('focusout', (e) => {
      if (!dock.contains(e.relatedTarget as Node | null)) this.delayHide()
    })

    float.addEventListener(
      'touchstart',
      (e) => {
        if (e.isTrusted && e.cancelable) e.preventDefault()
      },
      { passive: false },
    )
    float.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.isTrusted && !this.gesture?.held) {
        this.setHot(false)
        this.actions?.openPanel()
      }
    })
    float.addEventListener('pointerdown', (e) => {
      if (!e.isTrusted || e.button !== 0 || !e.isPrimary) return
      e.stopPropagation()
      const r = float.getBoundingClientRect()
      const g: Gesture = {
        id: e.pointerId,
        left: e.clientX,
        top: e.clientY,
        dx: e.clientX - r.x,
        dy: e.clientY - r.y,
        moved: false,
        held: false,
      }
      this.gesture = g
      this.skipUntil = 0
      try {
        float.setPointerCapture(e.pointerId)
      } catch {
        /* Synthetic pointer events may not have an active pointer id. */
      }
      clearTimeout(this.holdTimer)
      this.holdTimer = window.setTimeout(() => {
        if (this.gesture !== g || g.moved) return
        g.held = true
        this.skipUntil = Date.now() + 1000
        this.setHot(false)
        this.actions?.openPanel()
      }, 500)
    })
    float.addEventListener('pointermove', (e) => {
      const g = this.gesture
      if (!g || g.id !== e.pointerId || g.held) return
      if (!g.moved && Math.hypot(e.clientX - g.left, e.clientY - g.top) < 7) return
      const size = this.s.dock.small ? 34 : 44
      if (!g.moved) {
        clearTimeout(this.holdTimer)
        g.moved = true
        if (this.hideOpen) this.dismiss()
        this.setHot(false)
        dock.classList.add('dragging')
      }
      this.moving = {
        x: Math.max(0, Math.min(innerWidth - size, e.clientX - g.dx)),
        y: Math.max(6, Math.min(innerHeight - size - 6, e.clientY - g.dy)),
      }
      this.positionDock()
    })
    float.addEventListener('pointerup', (e) => {
      const g = this.gesture
      if (!g || g.id !== e.pointerId) return
      clearTimeout(this.holdTimer)
      this.gesture = null
      const touch = e.pointerType === 'touch'
      if (g.moved || g.held || touch) this.skipUntil = Date.now() + 800
      if (touch && e.isTrusted && !g.moved && !g.held) this.activate()
      if (g.moved) {
        const size = this.s.dock.small ? 34 : 44
        const side: 'left' | 'right' = e.clientX < innerWidth / 2 ? 'left' : 'right'
        const y = Math.max(0, Math.min(1, (e.clientY - g.dy + size / 2) / Math.max(1, innerHeight)))
        this.moving = undefined
        dock.classList.remove('dragging')
        this.s = { ...this.s, dock: { ...this.s.dock, side, y } }
        this.renderDock()
        this.actions?.persistDock({ side, y })
      }
    })
    float.addEventListener('pointercancel', () => {
      clearTimeout(this.holdTimer)
      this.gesture = null
      this.moving = undefined
      dock.classList.remove('dragging')
      this.skipUntil = Date.now() + 800
      this.positionDock()
    })
    float.addEventListener('click', (e) => {
      e.stopPropagation()
      if (!e.isTrusted || (e.detail !== 0 && Date.now() < this.skipUntil)) return
      this.activate()
    })

    const tools = element('div', 'tools')
    tools.setAttribute('aria-hidden', 'true')
    const settingsBtn = button('', () => {
      this.setHot(false)
      this.actions?.openPanel()
    })
    settingsBtn.append(svgIcon(ICONS.settings, 17))
    const libraryBtn = button('', () => {
      this.setHot(false)
      this.actions?.openLibrary()
    })
    libraryBtn.append(svgIcon(ICONS.star, 17))
    const hideBtn = button('', () => {
      this.setHot(false)
      this.openHide()
    })
    hideBtn.append(svgIcon(ICONS.x, 16))
    for (const b of [settingsBtn, libraryBtn, hideBtn]) {
      b.tabIndex = -1
      tools.append(b)
    }

    const tip = element('div', 'tip')
    tip.setAttribute('role', 'tooltip')

    dock.append(float, tools, tip)
    this.wrap.append(dock)
    this.dock = dock
    this.float = float
    this.flag = flag
    this.tools = tools
    this.toolButtons = [settingsBtn, libraryBtn, hideBtn]
    this.tip = tip
  }
  private positionDock() {
    if (!this.dock) return
    const size = this.s.dock.small ? 34 : 44
    this.dock.style.setProperty('--ball', size + 'px')
    this.dock.style.setProperty('--idle', String(this.s.dock.opacity / 100))
    if (this.moving) {
      this.dock.style.left = this.moving.x + 'px'
      this.dock.style.right = ''
      this.dock.style.top = this.moving.y + 'px'
      return
    }
    const top = Math.max(
      6,
      Math.min(innerHeight - size - 6, Math.round(innerHeight * this.s.dock.y - size / 2)),
    )
    if (this.s.dock.side === 'left') {
      this.dock.style.left = '0px'
      this.dock.style.right = ''
    } else {
      this.dock.style.right = '0px'
      this.dock.style.left = ''
    }
    this.dock.style.top = top + 'px'
    if (this.tip) this.tip.classList.toggle('below', top < 96)
  }
  private renderDock() {
    if (!this.dock || !this.float || !this.flag || !this.tip) return
    const { running, busy, failed, approved } = this.status
    const progress = running && busy
    const edge = this.s.dock.side
    this.dock.classList.toggle('left', edge === 'left')
    this.dock.classList.toggle('right', edge === 'right')
    this.dock.classList.toggle('opened', this.hideOpen)
    this.dock.classList.toggle('dragging', !!this.moving)

    const label = running
      ? this.t('显示原文', 'Show original')
      : this.t('翻译成', 'Translate to ') + languageName(this.s.target, this.s.locale)
    const desc = this.s.dock.click === 'panel' ? this.t('打开设置', 'Open settings') : label
    const shortcut = this.s.dock.click === 'translate' ? 'Alt+A' : ''
    const disclosure =
      !approved && this.s.dock.click === 'translate' && !running
        ? (this.s.pageCaptions
            ? this.t('点击发送正文和视频字幕至 ', 'Click to send text and video captions to ')
            : this.t('点击即同意发送待译文字至 ', 'Click to send text to ')) +
          engine(this.s.provider).name
        : ''

    this.float.className = 'float' + (running ? ' on' : '') + (progress ? ' loading' : '')
    this.float.setAttribute('aria-label', desc)
    this.float.setAttribute('aria-pressed', String(running))
    this.float.setAttribute('aria-busy', String(progress))
    if (shortcut) this.float.setAttribute('aria-keyshortcuts', shortcut)
    else this.float.removeAttribute('aria-keyshortcuts')
    if (disclosure) this.float.setAttribute('aria-description', disclosure)
    else this.float.removeAttribute('aria-description')

    const iconKey = `${running ? 'restore' : 'languages'}:${this.s.dock.small ? 18 : 22}`
    if (this.lastIconKey !== iconKey) {
      this.lastIconKey = iconKey
      this.float.querySelector('svg')?.remove()
      this.float.prepend(
        svgIcon(running ? ICONS.restore : ICONS.languages, this.s.dock.small ? 18 : 22, 2.15),
      )
    }
    this.flag.hidden = failed <= 0

    const [settingsBtn, libraryBtn, hideBtn] = this.toolButtons
    if (settingsBtn) {
      const l = this.t('设置', 'Settings')
      settingsBtn.title = l
      settingsBtn.setAttribute('aria-label', l)
    }
    if (libraryBtn) {
      const l = this.t('我的收藏', 'Saved translations')
      libraryBtn.title = l
      libraryBtn.setAttribute('aria-label', l)
    }
    if (hideBtn) {
      const l = this.t('隐藏悬浮球', 'Hide floating button')
      hideBtn.title = l
      hideBtn.setAttribute('aria-label', l)
    }

    this.tip.textContent = ''
    this.tip.append(element('strong', '', desc))
    if (shortcut) this.tip.append(element('kbd', '', shortcut))
    if (disclosure) this.tip.append(element('small', '', disclosure))

    this.positionDock()
  }
  private openHide() {
    const rect = this.float?.getBoundingClientRect()
    const panel = this.card(this.t('隐藏悬浮球', 'Hide floating button'))
    panel.classList.add('hide-menu')
    this.hideOpen = true
    this.dock?.classList.add('opened')
    const list = element('div', 'hide-list')
    const addOption = (icon: readonly string[], label: string, onClick: () => void) => {
      const item = button('', onClick)
      item.append(svgIcon(icon, 16), element('span', '', label))
      list.append(item)
    }
    addOption(ICONS.x, this.t('仅本页隐藏', 'Hide until refresh'), () => {
      this.hiddenTemporarily = true
      this.dismiss()
      this.removeDock()
    })
    if (normalizeHost(location.hostname)) {
      addOption(ICONS.globe, this.t('在此网站隐藏', 'Hide on this site'), () => {
        this.dismiss()
        this.removeDock()
        this.actions?.persistDock({ hideHost: true })
      })
    }
    addOption(ICONS.eyeOff, this.t('在所有网站隐藏', 'Hide everywhere'), () => {
      this.dismiss()
      this.removeDock()
      this.actions?.persistDock({ hideEverywhere: true })
    })
    panel.append(
      list,
      element(
        'p',
        'hide-note',
        this.t(
          '可在扩展设置中重新开启。Alt+A 仍可翻译。',
          'Re-enable in extension settings. Alt+A still translates.',
        ),
      ),
    )
    if (rect) position(panel, rect)
  }
  update(s: Settings, status: DockStatus, actions: DockActions) {
    this.s = s
    this.status = status
    this.actions = actions
    this.wrap.className = 'wrap ' + s.theme
    if (!s.floating || this.hiddenTemporarily) {
      if (this.hideOpen) this.dismiss()
      this.removeDock()
      return
    }
    this.ensureDock()
    this.renderDock()
  }
  info(message: string) {
    this.toast?.remove()
    clearTimeout(this.timer)
    this.toast = element('div', 'toast', message)
    this.toast.setAttribute('role', 'status')
    this.wrap.append(this.toast)
    this.timer = window.setTimeout(() => this.toast?.remove(), 3800)
  }
  error(err: unknown) {
    this.info(explain(err, this.s.locale))
  }
  dismiss() {
    this.hideOriginal()
    this.hideOpen = false
    this.dock?.classList.remove('opened')
    this.panel?.remove()
    this.panel = undefined
    this.quick?.remove()
    this.capture?.remove()
    if (this.group) cancel(this.group)
    this.group = ''
  }
  hideOriginal() {
    this.originalTip?.remove()
    this.originalTip = undefined
  }
  original(text: string, x: number, y: number) {
    this.hideOriginal()
    if (this.capture || this.panel) return
    const tip = element('div', 'panel original', text)
    tip.setAttribute('role', 'tooltip')
    tip.dir = 'auto'
    this.wrap.append(tip)
    this.originalTip = tip
    position(tip, new DOMRect(x, y, 0, 0))
  }
  selection(rect: DOMRect, open: () => void) {
    this.quick?.remove()
    this.quick = button(this.t('译', 'Translate'), open, 'quick')
    this.wrap.append(this.quick)
    position(this.quick, rect)
  }
  private card(title: string) {
    this.dismiss()
    const panel = element('div', 'panel')
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', title)
    const heading = element('div', 'heading')
    const close = button('×', () => this.dismiss(), 'close')
    close.setAttribute('aria-label', this.t('关闭', 'Close'))
    heading.append(element('span', '', title), close)
    panel.append(heading)
    this.wrap.append(panel)
    this.panel = panel
    return panel
  }
  voicePrompt(accept: () => void) {
    const panel = this.card(this.t('英语声音翻译', 'Translate English audio'))
    const provider = engine(this.s.provider).name
    const destination =
      this.s.target === 'en' || this.s.provider === 'native'
        ? this.t('文字仅在本机处理。', 'Text stays on this device.')
        : this.t('识别出的文字会发送给 ' + provider + '。', 'Recognised text goes to ' + provider + '.')
    panel.append(
      element(
        'p',
        'source',
        this.t(
          '只读取当前播放器的英语音轨，在本机转写，不使用麦克风。首次在本站使用需下载约 41 MB 的 Vosk 英语包。',
          'Transcribe this player’s English audio locally, without a microphone. First use on this site downloads a 41 MB Vosk model. ',
        ) + destination,
      ),
    )
    const controls = element('div', 'buttons')
    controls.append(
      button(
        this.t('开始听译', 'Start listening'),
        () => {
          this.dismiss()
          accept()
        },
        'primary',
      ),
      button(this.t('取消', 'Cancel'), () => this.dismiss()),
    )
    panel.append(controls)
    position(panel, new DOMRect(innerWidth / 2 - 177, innerHeight / 2 - 100, 0, 0))
  }
  consent(accept: () => void) {
    const panel = this.card('Open Translate')
    const provider = engine(this.s.provider).name
    panel.append(
      element(
        'p',
        'source',
        this.t(
          `待译文字将发送至 ${provider}。翻译网页可包含视频字幕。请勿翻译敏感信息，可在设置中关闭字幕或更换服务。`,
          `Text goes to ${provider}. Page translation can include video captions. Avoid sensitive content. Disable captions or change providers in settings.`,
        ),
      ),
    )
    const buttons = element('div', 'buttons')
    buttons.append(
      button(
        this.t('同意并翻译', 'Allow & translate'),
        () => {
          this.dismiss()
          accept()
        },
        'primary',
      ),
      button(this.t('选择服务', 'Choose service'), () => {
        this.dismiss()
        void rpc('open', { page: 'services' })
      }),
    )
    panel.append(buttons)
    position(panel, new DOMRect(innerWidth / 2 - 177, innerHeight / 2 - 100, 0, 0))
  }
  async preview(
    text: string,
    rect: DOMRect,
    draft?: Draft,
    context?: { localContext?: string | LocalWindow; frame?: SelectionFrame },
  ) {
    const s = this.s
    const target = draft ? s.writing : s.target
    const source = draft ? 'auto' : s.source
    const panel = this.card(`${engine(s.provider).name}   ·   ${target}`)
    const group = (this.group = newGroup())
    const value = element('div', 'result', this.t('正在翻译…', 'Translating…'))
    value.setAttribute('role', 'status')
    value.dir = 'auto'
    const buttons = element('div', 'buttons')
    panel.append(element('div', 'source', text), value, buttons)
    position(panel, rect)
    try {
      const result = await translate(s, text, group, {
        target,
        source,
        localContext: context?.localContext,
        frame: context?.frame,
      })
      if (group !== this.group) return
      value.textContent = result
      const copy = button(this.t('复制', 'Copy'), async () => {
        try {
          await navigator.clipboard.writeText(result)
          copy.textContent = this.t('已复制', 'Copied')
        } catch {
          this.info(this.t('请手动选择译文复制', 'Select the translation to copy manually.'))
        }
      })
      const save = button(this.t('收藏', 'Save'), async () => {
        try {
          await rpc('add', { original: text, translation: result, source, target })
          save.textContent = this.t('已收藏', 'Saved')
        } catch (err) {
          this.error(err)
        }
      })
      if (draft)
        buttons.append(
          button(
            this.t('替换原文', 'Replace'),
            () => {
              if (draft.apply(result)) this.dismiss()
              else this.info(this.t('输入内容已变更，请重新翻译。', 'Text changed. Translate again.'))
            },
            'primary',
          ),
        )
      buttons.append(copy, save)
      if ('speechSynthesis' in window)
        buttons.append(
          button(this.t('朗读', 'Listen'), () => {
            const utterance = new SpeechSynthesisUtterance(result)
            utterance.lang = target
            speechSynthesis.cancel()
            speechSynthesis.speak(utterance)
          }),
        )
    } catch (err) {
      value.textContent = explain(err, s.locale)
      buttons.append(
        button(this.t('重试', 'Retry'), () => void this.preview(text, rect, draft, context)),
        button(this.t('设置', 'Settings'), () => void rpc('open', { page: 'services' })),
      )
    }
    position(panel, rect)
  }
  screenshot() {
    this.dismiss()
    this.toast?.remove()
    const overlay = element('div', 'capture')
    this.capture = overlay
    const box = element('div')
    overlay.append(
      element(
        'span',
        '',
        this.t('拖动框选要翻译的区域 · Esc 退出', 'Drag to select an area · Esc to cancel'),
      ),
    )
    this.wrap.append(overlay)
    let start: { x: number; y: number } | undefined
    overlay.onpointerdown = (e) => {
      if (!e.isTrusted || e.button !== 0) return
      start = { x: e.clientX, y: e.clientY }
      overlay.setPointerCapture(e.pointerId)
      overlay.append(box)
    }
    overlay.onpointermove = (e) => {
      if (!start) return
      const x = Math.max(0, Math.min(innerWidth, e.clientX)),
        y = Math.max(0, Math.min(innerHeight, e.clientY))
      Object.assign(box.style, {
        left: Math.min(start.x, x) + 'px',
        top: Math.min(start.y, y) + 'px',
        width: Math.abs(x - start.x) + 'px',
        height: Math.abs(y - start.y) + 'px',
      })
    }
    overlay.onpointerup = async (e) => {
      if (!start || !e.isTrusted) return
      start = undefined
      const rect = box.getBoundingClientRect()
      overlay.remove()
      if (rect.width < 8 || rect.height < 8) return
      if (this.dock) this.dock.hidden = true
      try {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const data = await rpc('capture')
        const image = new Image()
        image.src = data
        await image.decode()
        const sx = image.width / innerWidth,
          sy = image.height / innerHeight
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(rect.width * sx)
        canvas.height = Math.round(rect.height * sy)
        canvas
          .getContext('2d')!
          .drawImage(
            image,
            rect.left * sx,
            rect.top * sy,
            canvas.width,
            canvas.height,
            0,
            0,
            canvas.width,
            canvas.height,
          )
        await rpc('sendImage', canvas.toDataURL('image/png'))
      } catch (err) {
        this.error(err)
      } finally {
        if (this.dock) this.dock.hidden = false
      }
    }
  }
}
