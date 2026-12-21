import type { SelectionFrame, LocalWindow } from '../shared/senses'
import { addSheet } from './style'
import { engine, engineIds, type EngineId } from '../shared/catalog'
import {
  langCodes,
  languageName,
  normalizeLang,
  scriptLang,
  type Lang,
  type Source,
} from '../shared/languages'
import { choose, type Settings } from '../shared/settings'
import { explain } from '../shared/errors'
import { rpc, translateWithSource, newGroup, cancel } from '../shared/messages'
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
button:focus-visible,select:focus-visible{outline:2px solid #24af9b;outline-offset:2px}
select{cursor:pointer;border:1px solid var(--line);background:var(--surface);color:var(--fg);font:inherit;font-size:12px;border-radius:8px;padding:4px 8px;max-width:100%;min-width:0;flex:1 1 120px}
.primary,.float.on{background:var(--accent);color:#fff}
.float,.quick{box-shadow:0 2px 6px #002d2312,0 5px 22px #002d231a;border:1px solid var(--line);background:var(--paper);padding:0}
.float{right:9px;top:clamp(6px,58svh,100dvh - 46px);border-radius:13px;width:40px;height:40px;color:var(--fg);font-size:16px;transition:transform .16s}
.float:hover{transform:translateX(-3px)}
.quick{background:var(--accent);color:white;border-radius:10px;padding:5px 12px;font-size:13px}
.panel{background:var(--paper);max-width:calc(100vw - 24px);width:354px;border-radius:18px;box-shadow:0 10px 48px #09261c29,0 2px 9px #09261c10;border:1px solid var(--line);padding:16px;max-height:calc(100vh - 24px);overflow:auto;overscroll-behavior:contain}
.heading,.heading-actions,.controls,.buttons{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.heading{font-size:13px;justify-content:space-between;font-weight:600}
.heading.drag{cursor:grab;user-select:none;touch-action:none}
.heading.dragging{cursor:grabbing}
.heading-actions{gap:4px;flex-wrap:nowrap}
.pin{padding:3px 8px;font-size:12px;color:var(--muted);border-radius:7px}
.pin[aria-pressed=true]{background:var(--accent);color:#fff}
.close{padding:0 7px;font-size:18px;background:transparent}
.controls{margin-top:10px}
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
  private root: ShadowRoot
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
  private configured: EngineId[] = []
  private pinned = false
  private dragged = false
  private consentOpen = false
  private onEnter?: () => void
  get consenting() {
    return this.consentOpen && !!this.panel
  }
  constructor(public s: Settings) {
    this.host.dataset.openTranslate = 'controls'
    this.host.translate = false
    this.root = this.host.attachShadow({ mode: 'closed' })
    addSheet(this.root, sheet)
    this.root.append(this.wrap)
    document.documentElement.append(this.host)
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target !== this.host) {
          if (this.pinned) {
            this.hideOriginal()
            this.hideSelection()
          } else this.dismiss()
        }
      },
      true,
    )
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') this.dismiss()
        else if (
          e.key === 'Enter' &&
          e.isTrusted &&
          !e.isComposing &&
          !e.shiftKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey &&
          this.onEnter
        ) {
          const active = this.root.activeElement
          if (!(active instanceof HTMLElement && active.matches('button,select,input,textarea,a'))) {
            e.preventDefault()
            e.stopPropagation()
            this.onEnter()
          }
        }
      },
      true,
    )
    window.addEventListener(
      'scroll',
      () => {
        this.hideSelection()
      },
      { passive: true },
    )
  }
  private t(zh: string, en: string) {
    return choose(this.s, zh, en)
  }
  update(s: Settings, running: boolean, toggle: () => void, configured: EngineId[] = this.configured) {
    this.s = s
    this.configured = configured
    this.wrap.className = 'wrap ' + s.theme
    this.float?.remove()
    if (!s.floating) return
    const title = running ? this.t('显示原文', 'Show original') : this.t('翻译网页', 'Translate page')
    this.float = button(this.t('译', 'A文'), toggle, 'float' + (running ? ' on' : ''))
    this.float.title = title + ' · Alt+A'
    this.float.setAttribute('aria-label', title)
    this.wrap.append(this.float)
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
  hideSelection() {
    this.quick?.remove()
    this.quick = undefined
  }
  dismiss() {
    this.hideOriginal()
    this.panel?.remove()
    this.panel = undefined
    this.hideSelection()
    this.capture?.remove()
    this.capture = undefined
    this.pinned = false
    this.dragged = false
    this.consentOpen = false
    this.onEnter = undefined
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
    this.hideSelection()
    this.quick = button(this.t('译', 'Translate'), open, 'quick')
    this.wrap.append(this.quick)
    position(this.quick, rect)
  }
  private card(title: string, options?: { pinnable?: boolean; draggable?: boolean }) {
    this.dismiss()
    const panel = element('div', 'panel')
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', title)
    const heading = element('div', 'heading' + (options?.draggable ? ' drag' : ''))
    const titleEl = element('span', 'title', title)
    const actions = element('div', 'heading-actions')
    if (options?.pinnable) {
      const pin = button(
        this.t('固定', 'Pin'),
        () => {
          this.pinned = !this.pinned
          pin.setAttribute('aria-pressed', String(this.pinned))
          pin.textContent = this.pinned ? this.t('已固定', 'Pinned') : this.t('固定', 'Pin')
        },
        'pin',
      )
      pin.setAttribute('aria-pressed', 'false')
      pin.setAttribute('aria-label', this.t('固定窗口', 'Pin card'))
      actions.append(pin)
    }
    const close = button('×', () => this.dismiss(), 'close')
    close.setAttribute('aria-label', this.t('关闭', 'Close'))
    actions.append(close)
    heading.append(titleEl, actions)
    if (options?.draggable) {
      let dragging = false
      let startX = 0
      let startY = 0
      let origLeft = 0
      let origTop = 0
      heading.addEventListener('pointerdown', (e) => {
        if (!e.isTrusted || (e.pointerType === 'mouse' && e.button !== 0)) return
        if ((e.target as Element | null)?.closest('button,select,input,textarea,a')) return
        dragging = true
        startX = e.clientX
        startY = e.clientY
        origLeft = panel.offsetLeft
        origTop = panel.offsetTop
        heading.setPointerCapture(e.pointerId)
        heading.classList.add('dragging')
      })
      heading.addEventListener('pointermove', (e) => {
        if (!dragging) return
        const pad = 12
        const left = Math.max(
          pad,
          Math.min(origLeft + (e.clientX - startX), innerWidth - panel.offsetWidth - pad),
        )
        const top = Math.max(
          pad,
          Math.min(origTop + (e.clientY - startY), innerHeight - panel.offsetHeight - pad),
        )
        panel.style.left = left + 'px'
        panel.style.top = top + 'px'
        this.dragged = true
      })
      const stopDrag = () => {
        if (!dragging) return
        dragging = false
        heading.classList.remove('dragging')
      }
      heading.addEventListener('pointerup', stopDrag)
      heading.addEventListener('pointercancel', stopDrag)
    }
    panel.append(heading)
    this.wrap.append(panel)
    this.panel = panel
    return { panel, titleEl }
  }
  voicePrompt(accept: () => void) {
    const { panel } = this.card(this.t('英语声音翻译', 'Translate English audio'))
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
    const { panel } = this.card('Open Translate')
    this.consentOpen = true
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
    let currentTarget: Lang = draft ? s.writing : s.target
    let currentProvider: EngineId = s.provider
    const source: Source = draft ? 'auto' : s.source
    let detectedSource: Lang | undefined =
      source !== 'auto' ? source : (scriptLang(text) ?? normalizeLang(document.documentElement.lang))
    const headingText = () => `${engine(currentProvider).name}   ·   ${currentTarget}`
    const { panel, titleEl } = this.card(headingText(), { pinnable: true, draggable: true })

    const controls = element('div', 'controls')
    const providerSelect = element('select')
    providerSelect.setAttribute('aria-label', this.t('翻译服务', 'Provider'))
    const availableProviders = engineIds.filter(
      (id) =>
        id === currentProvider ||
        (s.provider !== 'native' &&
          ((engine(id).free && !engine(id).custom) || this.configured.includes(id))),
    )
    for (const id of availableProviders) {
      const opt = element('option', '', engine(id).name)
      opt.value = id
      opt.selected = id === currentProvider
      providerSelect.append(opt)
    }

    const targetSelect = element('select')
    targetSelect.setAttribute('aria-label', this.t('目标语言', 'Target language'))
    for (const code of langCodes) {
      const opt = element('option', '', languageName(code, s.locale))
      opt.value = code
      opt.selected = code === currentTarget
      targetSelect.append(opt)
    }
    controls.append(providerSelect, targetSelect)

    const value = element('div', 'result', this.t('正在翻译…', 'Translating…'))
    value.setAttribute('role', 'status')
    value.dir = 'auto'
    const buttons = element('div', 'buttons')
    panel.append(controls, element('div', 'source', text), value, buttons)
    position(panel, rect)

    const run = async () => {
      if (this.group) cancel(this.group)
      const group = (this.group = newGroup())
      this.onEnter = undefined
      titleEl.textContent = headingText()
      panel.setAttribute('aria-label', headingText())
      value.textContent = this.t('正在翻译…', 'Translating…')
      buttons.replaceChildren()
      try {
        const translated = await translateWithSource({ ...s, provider: currentProvider }, text, group, {
          target: currentTarget,
          source,
          localContext: context?.localContext,
          frame: context?.frame,
        })
        if (group !== this.group || this.panel !== panel) return
        const result = translated.text
        detectedSource = translated.detected ?? detectedSource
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
            await rpc('add', { original: text, translation: result, source, target: currentTarget })
            save.textContent = this.t('已收藏', 'Saved')
          } catch (err) {
            this.error(err)
          }
        })
        if (draft) {
          const runReplace = () => {
            if (draft.apply(result)) this.dismiss()
            else this.info(this.t('输入内容已变更，请重新翻译。', 'Text changed. Translate again.'))
          }
          this.onEnter = runReplace
          buttons.append(button(this.t('替换原文', 'Replace'), runReplace, 'primary'))
        }
        buttons.append(copy, save)
        if ('speechSynthesis' in window) {
          buttons.append(
            button(this.t('朗读原文', 'Listen source'), () => {
              const utterance = new SpeechSynthesisUtterance(text)
              if (detectedSource) utterance.lang = detectedSource
              speechSynthesis.cancel()
              speechSynthesis.speak(utterance)
            }),
            button(this.t('朗读', 'Listen'), () => {
              const utterance = new SpeechSynthesisUtterance(result)
              utterance.lang = currentTarget
              speechSynthesis.cancel()
              speechSynthesis.speak(utterance)
            }),
          )
        }
      } catch (err) {
        if (group !== this.group || this.panel !== panel) return
        this.onEnter = undefined
        value.textContent = explain(err, s.locale)
        buttons.append(
          button(this.t('重试', 'Retry'), () => void run()),
          button(this.t('设置', 'Settings'), () => void rpc('open', { page: 'services' })),
        )
      }
      if (!this.dragged && this.panel === panel) position(panel, rect)
    }

    providerSelect.addEventListener('change', () => {
      currentProvider = providerSelect.value as EngineId
      void run()
    })
    targetSelect.addEventListener('change', () => {
      currentTarget = targetSelect.value as Lang
      void run()
    })

    await run()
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
