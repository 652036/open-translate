import type { SelectionFrame, LocalWindow } from '../shared/senses'
import { addSheet } from './style'
import { engine } from '../shared/catalog'
import { choose, type Settings } from '../shared/settings'
import { explain } from '../shared/errors'
import { rpc, translate, newGroup, cancel } from '../shared/messages'
import type { Draft } from './input'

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
.pick-box{pointer-events:none!important;outline:2px solid var(--accent);outline-offset:-1px;background:color-mix(in srgb,var(--accent) 14%,transparent);border-radius:6px;transition:top 50ms,left 50ms,width 50ms,height 50ms}
.pick-bar{top:18px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:#112c25;color:#fff;border:1px solid #ffffff2a;padding:8px 12px;border-radius:12px;box-shadow:0 8px 28px #09261c38;max-width:min(94vw,560px);font-size:13px}
.pick-bar code{background:#ffffff1c;color:#c9fff1;padding:2px 6px;border-radius:5px;font:12px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pick-bar button{background:#ffffff1a;color:#fff;padding:4px 9px;font-size:12px;border-radius:7px}
.pick-bar button.primary{background:var(--accent)}
.pick-bar button:disabled{opacity:.45;cursor:default}
@media print{:host{display:none!important}}
`

export class Overlay {
  readonly host = element('div')
  private wrap = element('div', 'wrap')
  private float?: HTMLButtonElement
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
  private picker?: { dispose: () => void }
  private clearSlot(slot: 'float' | 'panel' | 'quick' | 'originalTip' | 'toast' | 'capture') {
    this[slot]?.remove()
    this[slot] = undefined
  }
  private clearPicker() {
    const active = this.picker
    this.picker = undefined
    active?.dispose()
  }
  private clearToast() {
    clearTimeout(this.timer)
    this.timer = 0
    this.clearSlot('toast')
  }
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
        if (e.target !== this.host && !this.picker) this.dismiss()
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
    this.clearSlot('panel')
    this.clearSlot('quick')
    this.clearSlot('capture')
    this.clearPicker()
    if (this.group) cancel(this.group)
    this.group = ''
  }
  hideOriginal() {
    this.clearSlot('originalTip')
  }
  original(text: string, x: number, y: number) {
    this.hideOriginal()
    if (this.capture || this.panel || this.picker) return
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
  pickRegion(onSelect: (root: HTMLElement) => void) {
    this.dismiss()
    this.clearToast()
    const box = element('div', 'pick-box')
    box.style.display = 'none'
    const bar = element('div', 'pick-bar')
    bar.setAttribute('role', 'dialog')
    bar.setAttribute('aria-label', this.t('选择翻译区域', 'Pick region to translate'))
    const label = element('span', '', this.t('点击选择要翻译的区域', 'Click a region to translate'))
    const tag = element('code', '', '')
    tag.style.display = 'none'
    let current: HTMLElement | undefined
    const history: HTMLElement[] = []
    const describe = (el: HTMLElement) => {
      const id = el.id ? '#' + el.id : ''
      const cls =
        typeof el.className === 'string' && el.className.trim()
          ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
          : ''
      return el.tagName.toLowerCase() + id + cls
    }
    const syncHighlight = () => {
      if (!current || !current.isConnected) {
        box.style.display = 'none'
        tag.style.display = 'none'
        expandBtn.disabled = true
        applyBtn.disabled = true
        return
      }
      const r = current.getBoundingClientRect()
      box.style.display = 'block'
      Object.assign(box.style, {
        left: Math.max(0, r.left) + 'px',
        top: Math.max(0, r.top) + 'px',
        width: Math.max(0, r.width) + 'px',
        height: Math.max(0, r.height) + 'px',
      })
      tag.textContent = describe(current)
      tag.style.display = ''
      expandBtn.disabled = !current.parentElement || current.parentElement === document.documentElement
      applyBtn.disabled = false
    }
    const setCandidate = (el: HTMLElement | undefined, resetHistory = true) => {
      if (el === current) return
      if (resetHistory) history.length = 0
      current = el
      syncHighlight()
    }
    const expand = () => {
      if (!current?.parentElement || current.parentElement === document.documentElement) return
      history.push(current)
      current = current.parentElement
      syncHighlight()
    }
    const shrink = () => {
      const prev = history.pop()
      if (!prev || !prev.isConnected) return
      current = prev
      syncHighlight()
    }
    const confirm = () => {
      const chosen = current
      this.clearPicker()
      if (chosen && chosen.isConnected) onSelect(chosen)
    }
    const expandBtn = button(this.t('扩大 ↑', 'Expand ↑'), expand)
    expandBtn.disabled = true
    const applyBtn = button(this.t('翻译此区', 'Translate'), confirm, 'primary')
    applyBtn.disabled = true
    const cancelBtn = button(this.t('取消', 'Cancel'), () => this.clearPicker())
    bar.append(label, tag, expandBtn, applyBtn, cancelBtn)
    this.wrap.append(box, bar)

    const controller = new AbortController()
    const { signal } = controller
    const inlineTags = new Set([
      'SPAN',
      'A',
      'EM',
      'STRONG',
      'B',
      'I',
      'U',
      'SMALL',
      'MARK',
      'ABBR',
      'TIME',
      'CODE',
      'SUB',
      'SUP',
      'BR',
    ])
    const resolveCandidate = (e: PointerEvent): HTMLElement | undefined => {
      const fromPoint =
        typeof document.elementsFromPoint === 'function'
          ? document.elementsFromPoint(e.clientX, e.clientY)
          : []
      const rawList = fromPoint.length ? fromPoint : e.target instanceof Element ? [e.target] : []
      for (const node of rawList) {
        if (node === this.host || node.closest('[data-open-translate]')) continue
        let el: Element | null = node
        while (el && !(el instanceof HTMLElement)) el = el.parentElement
        if (!el || el === document.documentElement) continue
        let candidate: HTMLElement = el
        while (
          candidate.parentElement &&
          candidate.parentElement !== document.body &&
          candidate.parentElement !== document.documentElement &&
          inlineTags.has(candidate.tagName)
        ) {
          candidate = candidate.parentElement
        }
        return candidate
      }
      return undefined
    }
    document.addEventListener(
      'pointermove',
      (e) => {
        if (e.target === this.host) return
        setCandidate(resolveCandidate(e))
      },
      { capture: true, passive: true, signal },
    )
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target === this.host) return
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
      },
      { capture: true, signal },
    )
    document.addEventListener(
      'click',
      (e) => {
        if (e.target === this.host) return
        if (!e.isTrusted) return
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        if (!current) setCandidate(resolveCandidate(e as unknown as PointerEvent))
        confirm()
      },
      { capture: true, signal },
    )
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          this.clearPicker()
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          e.stopPropagation()
          expand()
        } else if (e.key === 'ArrowDown') {
          e.preventDefault()
          e.stopPropagation()
          shrink()
        } else if (e.key === 'Enter' && current) {
          e.preventDefault()
          e.stopPropagation()
          confirm()
        }
      },
      { capture: true, signal },
    )
    const syncOnScroll = () => syncHighlight()
    window.addEventListener('scroll', syncOnScroll, { capture: true, passive: true, signal })
    window.addEventListener('resize', syncOnScroll, { passive: true, signal })

    this.picker = {
      dispose: () => {
        controller.abort()
        box.remove()
        bar.remove()
      },
    }
  }
}
