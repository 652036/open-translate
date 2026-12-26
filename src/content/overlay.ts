import type { SelectionFrame, LocalWindow } from '../shared/senses'
import { addSheet } from './style'
import { engine } from '../shared/catalog'
import { choose, type Settings } from '../shared/settings'
import { explain } from '../shared/errors'
import { rpc, translate, newGroup, cancel } from '../shared/messages'
import type { Draft } from './input'
import {
  canSeekEntry,
  formatClipboardText,
  formatDisplayTimestamp,
  seekEntry,
  serializeTranscript,
  type TranscriptEntry,
  type TranscriptFormat,
  type TranscriptLog,
  type TranscriptMode,
} from './transcript'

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
.wrap{--paper:#fff;--fg:#192825;--muted:#61706e;--surface:#f1f6f4;--line:#dbe4df;--accent:#066f62;--accent-fg:#066f62;font:14px/1.5 system-ui,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--fg);text-align:left;letter-spacing:normal;word-break:normal}
@media(prefers-color-scheme:dark){.system{--fg:#e8f6ef;--paper:#18221f;--muted:#9cb2aa;--surface:#243530;--line:#394943;--accent:#166e62;--accent-fg:#52d1bd}}
.dark{--fg:#e8f6ef;--paper:#18221f;--muted:#9cb2aa;--surface:#243530;--line:#394943;--accent:#166e62;--accent-fg:#52d1bd}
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
.float-transcript{right:9px;top:clamp(54px,calc(58svh + 48px),100dvh - 46px);border-radius:13px;width:40px;height:40px;color:var(--fg);font-size:12px;box-shadow:0 2px 6px #002d2312,0 5px 22px #002d231a;border:1px solid var(--line);background:var(--paper);padding:0;transition:transform .16s}
.float-transcript:hover{transform:translateX(-3px)}
.float-transcript.on{background:var(--accent);color:#fff;border-color:transparent}
.drawer{top:8px;bottom:8px;right:8px;width:min(380px,calc(100vw - 16px));background:var(--paper);border:1px solid var(--line);border-radius:16px;box-shadow:0 10px 42px #09261c26,0 2px 10px #09261c12;display:flex;flex-direction:column;overflow:hidden;overscroll-behavior:contain}
.drawer.left{right:auto;left:8px}
.drawer-head{display:flex;align-items:center;gap:6px;padding:11px 14px 10px;border-bottom:1px solid var(--line);flex:none}
.drawer-title{font-size:14px;font-weight:650}
.drawer-badge{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--surface);color:var(--muted);font-variant-numeric:tabular-nums}
.drawer-spacer{margin-right:auto}
.drawer-icon{padding:2px 7px;font-size:14px;background:transparent;color:var(--muted)}
.drawer-controls{display:flex;flex-direction:column;gap:8px;padding:10px 14px;border-bottom:1px solid var(--line);flex:none}
.drawer-search{width:100%;box-sizing:border-box;padding:7px 10px;border-radius:9px;border:1px solid var(--line);background:var(--surface);color:var(--fg);font:inherit;font-size:13px;outline:none}
.drawer-search:focus-visible{border-color:var(--accent);box-shadow:0 0 0 2px #066f6224}
.drawer-bar{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.drawer-bar button{font-size:12px;padding:5px 8px;border-radius:8px}
.drawer-seg{display:inline-flex;background:var(--surface);border-radius:8px;padding:2px;gap:2px;margin-right:auto}
.drawer-seg button{background:transparent;color:var(--muted);padding:4px 7px;border-radius:6px;font-size:12px}
.drawer-seg button.active{background:var(--accent);color:#fff}
.drawer-export{position:relative}
.drawer-menu{position:absolute;top:calc(100% + 4px);right:0;min-width:116px;background:var(--paper);border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px #09261c24;padding:4px;display:flex;flex-direction:column;gap:2px;z-index:2}
.drawer-menu[hidden]{display:none}
.drawer-menu button{width:100%;text-align:left;background:transparent;padding:6px 10px;border-radius:7px;font-size:12px}
.drawer-menu button:hover{background:var(--surface);filter:none}
.drawer-list{flex:1;overflow-y:auto;padding:8px 10px 12px;display:flex;flex-direction:column;gap:6px;overscroll-behavior:contain}
.drawer-item{padding:9px 10px;border-radius:10px;background:var(--surface);border:1px solid transparent;display:flex;flex-direction:column;gap:4px;transition:border-color .14s}
.drawer-item.seekable{cursor:pointer}
.drawer-item.seekable:hover{border-color:var(--accent-fg)}
.drawer-meta{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted)}
.drawer-time{font-variant-numeric:tabular-nums;font-weight:600;color:var(--accent-fg);background:transparent;padding:0;border-radius:4px;font-size:11px}
span.drawer-time{color:var(--muted);font-weight:500}
.drawer-origin{font-size:10px;padding:0 5px;border-radius:4px;border:1px solid var(--line);color:var(--muted)}
.drawer-src{font-size:12px;color:var(--muted);line-height:1.45;overflow-wrap:anywhere}
.drawer-dst{font-size:13.5px;color:var(--fg);line-height:1.5;font-weight:500;overflow-wrap:anywhere}
.drawer-empty{margin:auto;padding:28px 16px;text-align:center;color:var(--muted);font-size:13px}
`

export type TranscriptTrigger = {
  show: boolean
  open: boolean
  count: number
  toggle: () => void
}

function downloadName(extension: TranscriptFormat) {
  const raw = (document.title || location.hostname || 'transcript')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return `${raw || 'transcript'}-transcript.${extension}`
}

export class Overlay {
  readonly host = element('div')
  private wrap = element('div', 'wrap')
  private float?: HTMLButtonElement
  private transcriptFloat?: HTMLButtonElement
  private drawer?: HTMLElement
  private drawerList?: HTMLElement
  private drawerCount?: HTMLElement
  private drawerSearch?: HTMLInputElement
  private drawerMenu?: HTMLElement
  private drawerExportBtn?: HTMLButtonElement
  private drawerCopyBtn?: HTMLButtonElement
  private drawerModeDual?: HTMLButtonElement
  private drawerModeOnly?: HTMLButtonElement
  private drawerSide: 'right' | 'left' = 'right'
  private drawerQuery = ''
  private drawerMode: TranscriptMode = 'dual'
  private transcript?: TranscriptLog
  private unsubscribeTranscript?: () => void
  private onDrawerChange?: () => void
  floatingRect() {
    return this.float?.getBoundingClientRect()
  }
  drawerRect() {
    return this.drawer?.getBoundingClientRect()
  }
  get transcriptOpen() {
    return !!this.drawer
  }
  private panel?: HTMLElement
  private quick?: HTMLElement
  private originalTip?: HTMLElement
  private toast?: HTMLElement
  private timer = 0
  private group = ''
  private capture?: HTMLElement
  private clearSlot(
    slot: 'float' | 'transcriptFloat' | 'panel' | 'quick' | 'originalTip' | 'toast' | 'capture',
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
        if (e.key !== 'Escape') return
        if (this.panel || this.quick || this.capture || this.originalTip) {
          this.dismiss()
        } else if (this.drawer) {
          if (this.drawerMenu && !this.drawerMenu.hidden) {
            this.setExportMenu(false)
          } else if (e.target === this.host) {
            this.toggleTranscript(false)
          }
        }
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
  setTranscript(log: TranscriptLog, onChange?: () => void) {
    this.unsubscribeTranscript?.()
    this.transcript = log
    this.onDrawerChange = onChange
    this.drawerMode = this.s.mode === 'only' ? 'only' : 'dual'
    this.unsubscribeTranscript = log.subscribe(() => {
      if (this.drawer) this.renderTranscriptList(true)
    })
  }
  toggleTranscript(open?: boolean) {
    const next = open ?? !this.drawer
    if (next === !!this.drawer) return next
    if (next) this.openDrawer()
    else this.closeDrawer()
    this.onDrawerChange?.()
    return next
  }
  private setExportMenu(open: boolean) {
    if (!this.drawerMenu || !this.drawerExportBtn) return
    this.drawerMenu.hidden = !open
    this.drawerExportBtn.setAttribute('aria-expanded', String(open))
  }
  private closeDrawer() {
    this.drawer?.remove()
    this.drawer = undefined
    this.drawerList = undefined
    this.drawerCount = undefined
    this.drawerSearch = undefined
    this.drawerMenu = undefined
    this.drawerExportBtn = undefined
    this.drawerCopyBtn = undefined
    this.drawerModeDual = undefined
    this.drawerModeOnly = undefined
  }
  private openDrawer() {
    this.closeDrawer()
    const drawer = element('aside', 'drawer' + (this.drawerSide === 'left' ? ' left' : ''))
    drawer.setAttribute('role', 'region')
    drawer.setAttribute('aria-label', this.t('字幕记录', 'Transcript'))
    drawer.dataset.openTranslateDrawer = 'transcript'
    drawer.addEventListener('pointerdown', (e) => {
      if (
        this.drawerMenu &&
        !this.drawerMenu.hidden &&
        e.target instanceof Node &&
        !this.drawerMenu.contains(e.target) &&
        e.target !== this.drawerExportBtn
      )
        this.setExportMenu(false)
    })

    const head = element('div', 'drawer-head')
    const title = element('span', 'drawer-title', this.t('字幕记录', 'Transcript'))
    const badge = element('span', 'drawer-badge', '0')
    const spacer = element('span', 'drawer-spacer')
    const dockToggle = button(
      this.drawerSide === 'right' ? '⇤' : '⇥',
      () => {
        this.drawerSide = this.drawerSide === 'right' ? 'left' : 'right'
        drawer.className = 'drawer' + (this.drawerSide === 'left' ? ' left' : '')
        dockToggle.textContent = this.drawerSide === 'right' ? '⇤' : '⇥'
        dockToggle.title = this.t('切换停靠边', 'Switch dock side')
        dockToggle.setAttribute('aria-label', dockToggle.title)
        this.onDrawerChange?.()
      },
      'drawer-icon',
    )
    dockToggle.title = this.t('切换停靠边', 'Switch dock side')
    dockToggle.setAttribute('aria-label', dockToggle.title)
    const close = button('×', () => this.toggleTranscript(false), 'close')
    close.setAttribute('aria-label', this.t('关闭', 'Close'))
    head.append(title, badge, spacer, dockToggle, close)

    const controls = element('div', 'drawer-controls')
    const search = document.createElement('input')
    search.type = 'search'
    search.className = 'drawer-search'
    search.value = this.drawerQuery
    search.placeholder = this.t('搜索原文或译文…', 'Search source or translation…')
    search.setAttribute('aria-label', this.t('搜索字幕记录', 'Search transcript'))
    search.addEventListener('input', () => {
      this.drawerQuery = search.value
      this.renderTranscriptList(false)
    })
    for (const type of ['keydown', 'keyup', 'keypress']) {
      search.addEventListener(type, (e) => {
        if (type === 'keydown' && (e as KeyboardEvent).key === 'Escape') {
          if (search.value) {
            e.stopPropagation()
            search.value = ''
            this.drawerQuery = ''
            this.renderTranscriptList(false)
          }
          return
        }
        e.stopPropagation()
      })
    }

    const bar = element('div', 'drawer-bar')
    const seg = element('div', 'drawer-seg')
    seg.setAttribute('role', 'group')
    seg.setAttribute('aria-label', this.t('显示模式', 'Display mode'))
    const dualBtn = button(this.t('双语', 'Bilingual'), () => {
      this.drawerMode = 'dual'
      this.syncDrawerModeButtons()
      this.renderTranscriptList(false)
    })
    const onlyBtn = button(this.t('仅译文', 'Translation'), () => {
      this.drawerMode = 'only'
      this.syncDrawerModeButtons()
      this.renderTranscriptList(false)
    })
    seg.append(dualBtn, onlyBtn)

    const copyBtn = button(this.t('复制', 'Copy'), async () => {
      const visible = this.visibleTranscriptEntries()
      const text = formatClipboardText(visible, this.drawerMode)
      if (!text) return
      try {
        await navigator.clipboard.writeText(text)
        copyBtn.textContent = this.t('已复制', 'Copied')
        window.setTimeout(() => {
          if (this.drawerCopyBtn === copyBtn) copyBtn.textContent = this.t('复制', 'Copy')
        }, 1600)
      } catch {
        this.info(
          this.t(
            '无法写入剪贴板，请使用导出功能。',
            'Could not write to clipboard. Use Export instead.',
          ),
        )
      }
    })

    const exportWrap = element('div', 'drawer-export')
    const exportBtn = button(this.t('导出 ▾', 'Export ▾'), () => {
      this.setExportMenu(Boolean(menu.hidden))
    })
    exportBtn.setAttribute('aria-haspopup', 'menu')
    exportBtn.setAttribute('aria-expanded', 'false')
    const menu = element('div', 'drawer-menu')
    menu.setAttribute('role', 'menu')
    menu.hidden = true
    for (const fmt of ['srt', 'vtt', 'txt'] as const) {
      const item = button(`.${fmt}`, () => {
        this.setExportMenu(false)
        this.exportTranscript(fmt)
      })
      item.setAttribute('role', 'menuitem')
      item.dataset.format = fmt
      menu.append(item)
    }
    exportWrap.append(exportBtn, menu)

    const clearBtn = button(this.t('清空', 'Clear'), () => {
      this.transcript?.clear()
      this.drawerQuery = ''
      if (this.drawerSearch) this.drawerSearch.value = ''
      this.renderTranscriptList(false)
    })

    bar.append(seg, copyBtn, exportWrap, clearBtn)
    controls.append(search, bar)

    const list = element('div', 'drawer-list')
    drawer.append(head, controls, list)
    this.wrap.append(drawer)

    this.drawer = drawer
    this.drawerList = list
    this.drawerCount = badge
    this.drawerSearch = search
    this.drawerMenu = menu
    this.drawerExportBtn = exportBtn
    this.drawerCopyBtn = copyBtn
    this.drawerModeDual = dualBtn
    this.drawerModeOnly = onlyBtn
    this.syncDrawerModeButtons()
    this.renderTranscriptList(false)
  }
  private syncDrawerModeButtons() {
    if (!this.drawerModeDual || !this.drawerModeOnly) return
    const dual = this.drawerMode === 'dual'
    this.drawerModeDual.className = dual ? 'active' : ''
    this.drawerModeDual.setAttribute('aria-pressed', String(dual))
    this.drawerModeOnly.className = dual ? '' : 'active'
    this.drawerModeOnly.setAttribute('aria-pressed', String(!dual))
  }
  private visibleTranscriptEntries(): TranscriptEntry[] {
    if (!this.transcript) return []
    return this.transcript.filter(this.drawerQuery)
  }
  private exportTranscript(format: TranscriptFormat) {
    const entries = this.visibleTranscriptEntries()
    if (!entries.length) {
      this.info(this.t('暂无可导出的字幕记录。', 'No transcript entries to export yet.'))
      return
    }
    const output = serializeTranscript(entries, format, this.drawerMode)
    const blob = new Blob([output.content], { type: output.mime })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = downloadName(output.extension)
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  private renderTranscriptList(autoScroll: boolean) {
    const list = this.drawerList
    if (!list || !this.drawerCount) return
    const total = this.transcript?.count ?? 0
    const entries = this.visibleTranscriptEntries()
    this.drawerCount.textContent =
      this.drawerQuery.trim() && entries.length !== total ? `${entries.length}/${total}` : String(total)

    const nearBottom =
      autoScroll &&
      !this.drawerQuery.trim() &&
      list.scrollHeight - list.scrollTop - list.clientHeight < 48

    list.replaceChildren()
    if (!entries.length) {
      const empty = element(
        'div',
        'drawer-empty',
        total > 0
          ? this.t('没有匹配的字幕记录。', 'No matching transcript entries.')
          : this.t(
              '开启双语字幕或声音翻译后，记录会实时显示在这里。',
              'Captured captions and voice utterances will appear here.',
            ),
      )
      list.append(empty)
      return
    }

    const frag = document.createDocumentFragment()
    for (const entry of entries) {
      const seekable = canSeekEntry(entry)
      const card = element('div', 'drawer-item' + (seekable ? ' seekable' : ''))
      card.dataset.entryId = entry.id
      const meta = element('div', 'drawer-meta')
      const timeLabel = formatDisplayTimestamp(entry)
      const triggerSeek = () => {
        if (!seekEntry(entry)) {
          this.info(this.t('原媒体播放器已不可用。', 'Original media player is no longer connected.'))
        }
      }
      if (seekable) {
        const timeBtn = button(timeLabel, triggerSeek, 'drawer-time')
        timeBtn.title = this.t('跳转到此时间', 'Jump to timestamp')
        meta.append(timeBtn)
        card.addEventListener('click', (e) => {
          if (!e.isTrusted) return
          if (e.target instanceof Element && e.target.closest('button')) return
          triggerSeek()
        })
      } else {
        meta.append(element('span', 'drawer-time', timeLabel))
      }
      meta.append(
        element('span', 'drawer-origin', entry.origin === 'voice' ? this.t('声音', 'Voice') : 'CC'),
      )
      card.append(meta)

      const showSource = this.drawerMode === 'dual' && entry.source && entry.source !== entry.translation
      if (showSource) {
        const src = element('div', 'drawer-src', entry.source)
        src.dir = 'auto'
        card.append(src)
      }
      const primaryText = entry.translation || entry.source
      if (primaryText) {
        const dst = element('div', 'drawer-dst', primaryText)
        dst.dir = 'auto'
        card.append(dst)
      }
      frag.append(card)
    }
    list.append(frag)
    if (nearBottom) list.scrollTop = list.scrollHeight
  }
  update(s: Settings, running: boolean, toggle: () => void, transcript?: TranscriptTrigger) {
    const localeChanged = this.s.locale !== s.locale
    this.s = s
    this.wrap.className = 'wrap ' + s.theme
    this.clearSlot('float')
    this.clearSlot('transcriptFloat')
    if (localeChanged && this.drawer) this.openDrawer()
    if (!s.floating) return
    const title = running ? this.t('显示原文', 'Show original') : this.t('翻译网页', 'Translate page')
    this.float = button(this.t('译', 'A文'), toggle, 'float' + (running ? ' on' : ''))
    this.float.title = title + ' · Alt+A'
    this.float.setAttribute('aria-label', title)
    this.wrap.append(this.float)
    if (transcript?.show) {
      const label = transcript.open
        ? this.t('关闭字幕记录', 'Close transcript')
        : this.t('打开字幕记录', 'Open transcript')
      this.transcriptFloat = button(
        this.t('记', 'CC'),
        transcript.toggle,
        'float-transcript' + (transcript.open ? ' on' : ''),
      )
      this.transcriptFloat.title = transcript.count > 0 ? `${label} (${transcript.count})` : label
      this.transcriptFloat.setAttribute('aria-label', this.transcriptFloat.title)
      this.transcriptFloat.setAttribute('aria-pressed', String(transcript.open))
      this.wrap.append(this.transcriptFloat)
    }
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
    if (this.group) cancel(this.group)
    this.group = ''
  }
  hideOriginal() {
    this.clearSlot('originalTip')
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
}
