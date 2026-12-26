import type { SelectionFrame, LocalWindow } from '../shared/senses'
import { addSheet } from './style'
import { engine, type EngineId } from '../shared/catalog'
import { choose, type Settings } from '../shared/settings'
import { explain } from '../shared/errors'
import { rpc, translate, newGroup, cancel } from '../shared/messages'
import type { Draft } from './input'
import type { Segment } from './segments'

export interface ActionBarOptions {
  rect: DOMRect
  original: string
  translation?: string
  source: Settings['source']
  target: Settings['target']
  hidden?: boolean
  failed?: boolean
  errorText?: string
  currentEngine: EngineId
  engines: EngineId[]
  onRetry: () => void | Promise<void>
  onToggle?: () => boolean
  onSwitchEngine: (id: EngineId) => void | Promise<void>
  onPointerEnter?: () => void
  onPointerLeave?: () => void
  onFocusIn?: () => void
  onFocusOut?: () => void
}

export function segmentRect(item: Segment, renderedHost?: HTMLElement): DOMRect | undefined {
  const { parent, nodes } = item
  if (!parent.isConnected) return
  if (
    parent.checkVisibility &&
    !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
    return
  const inView = (r: DOMRect) =>
    r.width > 0 &&
    r.height > 0 &&
    r.bottom > 0 &&
    r.top < innerHeight &&
    r.right > 0 &&
    r.left < innerWidth
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  const include = (r: DOMRect) => {
    if (!inView(r)) return
    left = Math.min(left, r.left)
    top = Math.min(top, r.top)
    right = Math.max(right, r.right)
    bottom = Math.max(bottom, r.bottom)
  }
  if (
    document.createRange &&
    nodes.length &&
    nodes[0].parentNode === parent &&
    nodes.at(-1)!.parentNode === parent
  ) {
    const range = document.createRange()
    range.setStartBefore(nodes[0])
    range.setEndAfter(nodes.at(-1)!)
    const rects = range.getClientRects()
    for (let i = 0; i < rects.length; i++) include(rects[i])
  }
  if (renderedHost?.isConnected) include(renderedHost.getBoundingClientRect())
  if (left < right && top < bottom) {
    return new DOMRect(left, top, right - left, bottom - top)
  }
  const box = parent.getBoundingClientRect()
  if (inView(box)) return box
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

const sheet = `
:host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147483646!important;pointer-events:none!important;display:block!important;direction:ltr!important;color-scheme:light dark!important}
.wrap{--paper:#fff;--fg:#192825;--muted:#61706e;--surface:#f1f6f4;--line:#dbe4df;--accent:#066f62;font:14px/1.5 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--fg);text-align:left;letter-spacing:normal;word-break:normal}
@media(prefers-color-scheme:dark){.system{--fg:#e8f6ef;--paper:#18221f;--muted:#9cb2aa;--surface:#243530;--line:#394943;--accent:#166e62}}
.dark{--fg:#e8f6ef;--paper:#18221f;--muted:#9cb2aa;--surface:#243530;--line:#394943;--accent:#166e62}
.wrap>*{pointer-events:auto;position:fixed;box-sizing:border-box}
button{cursor:pointer;border:none;background:var(--surface);color:var(--fg);font:inherit;font-weight:550;border-radius:9px;padding:7px 11px;white-space:nowrap}
button:hover{filter:brightness(.94)}
button:focus-visible{outline:2px solid #24af9b;outline-offset:2px}
.primary,.float.on{background:var(--accent);color:#fff}
.float,.quick{box-shadow:0 2px 6px #002d2312,0 5px 22px #002d231a;border:1px solid var(--line);background:var(--paper);padding:0}
.float{right:9px;top:clamp(6px,58svh,100dvh - 46px);border-radius:13px;width:40px;height:40px;color:var(--fg);font-size:16px;transition:transform .16s}
.float:hover{transform:translateX(-3px)}
.quick{background:var(--accent);color:white;border-radius:10px;padding:5px 12px;font-size:13px}
.panel{background:var(--paper);max-width:calc(100vw - 24px);width:354px;border-radius:18px;box-shadow:0 10px 48px #09261c29,0 2px 9px #09261c10;border:1px solid var(--line);padding:16px;max-height:calc(100vh - 24px);overflow:auto;overscroll-behavior:contain}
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
.action-bar{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:4px 6px;box-shadow:0 4px 18px #09261c24,0 1px 4px #09261c12;max-width:calc(100vw - 24px);z-index:2}
.action-bar button{font-size:12px;padding:4px 8px;border-radius:8px;line-height:1.3}
.action-bar button[aria-pressed="true"]{background:var(--accent);color:#fff}
.action-bar .err-note{font-size:11px;color:#b42318;padding:0 4px;max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(prefers-color-scheme:dark){.system .action-bar .err-note{color:#fda29b}}
.dark .action-bar .err-note{color:#fda29b}
.engine-wrap{position:relative;display:inline-flex}
.engine-menu{position:absolute;top:calc(100% + 6px);right:0;min-width:172px;max-height:220px;overflow:auto;background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:4px;box-shadow:0 8px 28px #09261c29;display:flex;flex-direction:column;gap:2px;z-index:3}
.engine-menu[hidden]{display:none}
.engine-menu button{text-align:left;width:100%;background:transparent;padding:6px 9px;font-size:12px;border-radius:8px;display:flex;align-items:center;justify-content:space-between;gap:8px}
.engine-menu button:hover{background:var(--surface);filter:none}
.engine-menu button.current{color:var(--accent);font-weight:650}
.badges{inset:0;pointer-events:none!important;z-index:1}
.badge{position:fixed;pointer-events:auto;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;font-size:11px;font-weight:700;line-height:1;background:#b42318;color:#fff;border:1px solid #ffffff66;box-shadow:0 2px 8px #00000028}
@media(prefers-color-scheme:dark){.system .badge{background:#d92d20;border-color:#00000055}}
.dark .badge{background:#d92d20;border-color:#00000055}
`

export class Overlay {
  readonly host = element('div')
  private root: ShadowRoot
  private wrap = element('div', 'wrap')
  private badges = element('div', 'badges')
  private float?: HTMLButtonElement
  floatingRect() {
    return this.float?.getBoundingClientRect()
  }
  private panel?: HTMLElement
  private quick?: HTMLElement
  private actionBar?: HTMLElement
  private originalTip?: HTMLElement
  private toast?: HTMLElement
  private timer = 0
  private group = ''
  private capture?: HTMLElement
  private clearSlot(
    slot: 'float' | 'panel' | 'quick' | 'actionBar' | 'originalTip' | 'toast' | 'capture',
  ) {
    this[slot]?.remove()
    this[slot] = undefined
  }
  private clearToast() {
    clearTimeout(this.timer)
    this.timer = 0
    this.clearSlot('toast')
  }
  constructor(public s: Settings) {
    this.host.dataset.openTranslate = 'controls'
    this.host.translate = false
    this.root = this.host.attachShadow({ mode: 'closed' })
    addSheet(this.root, sheet)
    this.wrap.append(this.badges)
    this.root.append(this.wrap)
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
        this.clearSlot('quick')
      },
      { passive: true },
    )
  }
  private t(zh: string, en: string) {
    return choose(this.s, zh, en)
  }
  update(s: Settings, running: boolean, toggle: () => void) {
    this.s = s
    this.wrap.className = 'wrap ' + s.theme
    this.clearSlot('float')
    if (!s.floating) return
    const title = running ? this.t('显示原文', 'Show original') : this.t('翻译网页', 'Translate page')
    this.float = button(this.t('译', 'A文'), toggle, 'float' + (running ? ' on' : ''))
    this.float.title = title + ' · Alt+A'
    this.float.setAttribute('aria-label', title)
    this.wrap.append(this.float)
  }
  info(message: string) {
    this.clearToast()
    this.toast = element('div', 'toast', message)
    this.toast.setAttribute('role', 'status')
    this.wrap.append(this.toast)
    this.timer = window.setTimeout(() => this.clearToast(), 3800)
  }
  error(err: unknown) {
    this.info(explain(err, this.s.locale))
  }
  dismiss() {
    this.hideOriginal()
    this.hideActionBar()
    this.clearSlot('panel')
    this.clearSlot('quick')
    this.clearSlot('capture')
    if (this.group) cancel(this.group)
    this.group = ''
  }
  hideOriginal() {
    this.clearSlot('originalTip')
  }
  hideActionBar() {
    this.clearSlot('actionBar')
  }
  hasActionBar() {
    return !!this.actionBar
  }
  hasActionBarFocus() {
    return !!(
      this.actionBar &&
      this.root.activeElement &&
      this.actionBar.contains(this.root.activeElement)
    )
  }
  focusActionBar() {
    const first = this.actionBar?.querySelector<HTMLButtonElement>('button')
    if (!first) return false
    first.focus()
    return true
  }
  repositionActionBar(rect: DOMRect) {
    if (this.actionBar) position(this.actionBar, rect)
  }
  showActionBar(opts: ActionBarOptions) {
    this.hideActionBar()
    if (this.capture || this.panel) return
    const bar = element('div', 'action-bar')
    bar.setAttribute('role', 'toolbar')
    bar.setAttribute('aria-label', this.t('段落操作栏', 'Paragraph actions'))
    if (opts.failed && opts.errorText) {
      const note = element('span', 'err-note', opts.errorText)
      note.title = opts.errorText
      bar.append(note)
    }
    const retry = button(this.t('重试', 'Retry'), () => {
      void opts.onRetry()
    })
    retry.dataset.action = 'retry'
    bar.append(retry)
    if (opts.translation) {
      const translationText = opts.translation
      const copy = button(this.t('复制', 'Copy'), async () => {
        try {
          await navigator.clipboard.writeText(translationText)
          copy.textContent = this.t('已复制', 'Copied')
        } catch {
          this.info(this.t('请手动选择译文复制', 'Select the translation to copy manually.'))
        }
      })
      copy.dataset.action = 'copy'
      const save = button(this.t('收藏', 'Save'), async () => {
        try {
          await rpc('add', {
            original: opts.original,
            translation: translationText,
            source: opts.source,
            target: opts.target,
          })
          save.textContent = this.t('已收藏', 'Saved')
        } catch (err) {
          this.error(err)
        }
      })
      save.dataset.action = 'save'
      bar.append(copy, save)
      if (opts.onToggle) {
        const onToggle = opts.onToggle
        let isHidden = !!opts.hidden
        const toggle = button(
          isHidden ? this.t('译文', 'Translation') : this.t('原文', 'Original'),
          () => {
            const shown = onToggle()
            isHidden = !shown
            toggle.textContent = isHidden ? this.t('译文', 'Translation') : this.t('原文', 'Original')
            toggle.setAttribute('aria-pressed', String(isHidden))
          },
        )
        toggle.dataset.action = 'toggle'
        toggle.setAttribute('aria-pressed', String(isHidden))
        bar.append(toggle)
      }
    }
    if (opts.engines.length) {
      const wrap = element('div', 'engine-wrap')
      const menu = element('div', 'engine-menu')
      menu.setAttribute('role', 'menu')
      menu.hidden = true
      const trigger = button(this.t('换引擎 ▾', 'Engine ▾'), () => {
        const open = menu.hidden
        menu.hidden = !open
        trigger.setAttribute('aria-expanded', String(open))
      })
      trigger.dataset.action = 'engine'
      trigger.setAttribute('aria-haspopup', 'menu')
      trigger.setAttribute('aria-expanded', 'false')
      for (const id of opts.engines) {
        const current = id === opts.currentEngine
        const item = button(
          engine(id).name + (current ? ' ✓' : ''),
          () => {
            menu.hidden = true
            trigger.setAttribute('aria-expanded', 'false')
            void opts.onSwitchEngine(id)
          },
          current ? 'current' : '',
        )
        item.setAttribute('role', 'menuitem')
        item.dataset.engine = id
        menu.append(item)
      }
      wrap.append(trigger, menu)
      bar.append(wrap)
    }
    if (opts.onPointerEnter) bar.addEventListener('pointerenter', opts.onPointerEnter)
    if (opts.onPointerLeave) bar.addEventListener('pointerleave', opts.onPointerLeave)
    if (opts.onFocusIn) bar.addEventListener('focusin', opts.onFocusIn)
    if (opts.onFocusOut) bar.addEventListener('focusout', opts.onFocusOut)
    this.wrap.append(bar)
    this.actionBar = bar
    position(bar, opts.rect)
  }
  failureBadge(
    item: Segment,
    errorText: string,
    onRetry: () => void,
    onInteract?: () => void,
  ): (() => void) | undefined {
    const { parent, nodes } = item
    if (!document.createRange || !nodes.length) return
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    let range: Range | undefined
    let badge: HTMLButtonElement | undefined
    let resize: ResizeObserver | undefined
    let events: AbortController | undefined
    let frame = 0
    const label = `${errorText} · ${this.t('点击重试', 'Click to retry')}`
    const lastVisibleLine = () => {
      if (
        parent.checkVisibility &&
        !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      )
        return
      range ??= document.createRange()
      range.setStartBefore(first)
      range.setEndAfter(last)
      const lines = range.getClientRects()
      const root = parent.getRootNode()
      const surface = root instanceof ShadowRoot ? root : document
      for (let i = lines.length - 1; i >= 0; i--) {
        const r = lines[i]
        const y = r.top + r.height / 2
        if (!r.width || !r.height || y < 0 || y >= innerHeight || r.right <= 0 || r.left >= innerWidth)
          continue
        const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2
        const hit = surface.elementFromPoint?.(x, y)
        if (!hit || parent.contains(hit)) return r
      }
      const box = parent.getBoundingClientRect()
      if (box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight) return box
    }
    const place = () => {
      frame = 0
      if (!parent.isConnected || first.parentNode !== parent || last.parentNode !== parent) {
        stop()
        return
      }
      const line = lastVisibleLine()
      if (!line) {
        if (badge) badge.style.visibility = 'hidden'
        return
      }
      const rtl = getComputedStyle(parent).direction === 'rtl'
      const box = parent.getBoundingClientRect()
      const size = 18
      const trailing = rtl ? line.left : innerWidth - line.right
      const margin = rtl ? innerWidth - box.right : box.left
      const after = trailing >= size + 6 || trailing >= margin
      const gap = after ? 5 : 3
      const edge = after ? line : box
      const x = after !== rtl ? edge.right + gap : edge.left - gap - size
      const left = Math.max(2, Math.min(innerWidth - size - 2, x))
      const top = Math.max(2, Math.min(innerHeight - size - 2, line.top + (line.height - size) / 2))
      if (!badge) {
        badge = button('!', onRetry, 'badge')
        badge.title = label
        badge.setAttribute('aria-label', label)
        if (onInteract) {
          badge.addEventListener('pointerenter', onInteract)
          badge.addEventListener('focus', onInteract)
        }
        this.badges.append(badge)
      }
      badge.style.left = Math.round(left) + 'px'
      badge.style.top = Math.round(top) + 'px'
      badge.style.visibility = 'visible'
    }
    const update = () => {
      if (events && !frame) frame = requestAnimationFrame(place)
    }
    events = new AbortController()
    const options = { signal: events.signal, capture: true, passive: true }
    window.addEventListener('scroll', update, options)
    window.addEventListener('resize', update, options)
    const root = parent.getRootNode()
    if (root instanceof ShadowRoot) root.addEventListener('scroll', update, options)
    if (typeof ResizeObserver === 'function') {
      resize = new ResizeObserver(update)
      resize.observe(parent)
      resize.observe(document.documentElement)
    }
    place()
    const stop = () => {
      events?.abort()
      events = undefined
      resize?.disconnect()
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      badge?.remove()
      badge = undefined
    }
    return stop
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
    this.clearSlot('quick')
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
  consent(accept: () => void, providerId?: EngineId) {
    const panel = this.card('Open Translate')
    const provider = engine(providerId ?? this.s.provider).name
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
    const allow = button(
      this.t('同意并翻译', 'Allow & translate'),
      () => {
        this.dismiss()
        accept()
      },
      'primary',
    )
    buttons.append(
      allow,
      button(this.t('选择服务', 'Choose service'), () => {
        this.dismiss()
        void rpc('open', { page: 'services' })
      }),
    )
    panel.append(buttons)
    position(panel, new DOMRect(innerWidth / 2 - 177, innerHeight / 2 - 100, 0, 0))
    allow.focus()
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
      if (group !== this.group) return
      value.textContent = explain(err, s.locale)
      buttons.append(
        button(this.t('重试', 'Retry'), () => void this.preview(text, rect, draft, context)),
        button(this.t('设置', 'Settings'), () => void rpc('open', { page: 'services' })),
      )
    }
    if (group !== this.group) return
    position(panel, rect)
  }
  screenshot() {
    this.dismiss()
    this.clearToast()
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
    let pointerId: number | undefined
    const finishCapture = () => {
      start = undefined
      if (pointerId !== undefined) {
        const id = pointerId
        pointerId = undefined
        try {
          if (overlay.hasPointerCapture?.(id)) overlay.releasePointerCapture(id)
        } catch {
          /* Pointer capture may already be released. */
        }
      }
      if (this.capture === overlay) this.clearSlot('capture')
      else overlay.remove()
    }
    overlay.onpointerdown = (e) => {
      if (!e.isTrusted || e.button !== 0) return
      start = { x: e.clientX, y: e.clientY }
      pointerId = e.pointerId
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
    overlay.onpointercancel = () => {
      finishCapture()
    }
    overlay.onlostpointercapture = () => {
      if (start) finishCapture()
    }
    overlay.onpointerup = async (e) => {
      if (!start || !e.isTrusted) return
      const rect = box.getBoundingClientRect()
      finishCapture()
      if (rect.width < 8 || rect.height < 8) return
      if (this.float) this.float.hidden = true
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
        if (this.float) this.float.hidden = false
      }
    }
  }
}
