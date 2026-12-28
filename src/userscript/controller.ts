import type { PageAction } from '../content/page'
import { webProvider } from '../shared/catalog'
import { mountPage } from '../content/page'
import { useScriptBridge } from '../shared/platform'
import { choose, matchingRule, type Settings } from '../shared/settings'
import { matchUserscriptCommand } from '../shared/shortcuts'
import {
  confirmProvider,
  type Action,
  type Config,
  type PageState,
  type Protocol,
} from '../shared/messages'
import { explain } from '../shared/errors'
import { ManagerRuntime, dockKey, write } from './runtime'
import { getDock, type DockPatch } from './dock'
import type { Screen } from './quick'
import { updates } from './update'

export class Controller {
  readonly runtime = new ManagerRuntime()
  private action?: PageAction
  private applied?: Promise<PageState>
  private messageTimer = 0
  private statusTimer = 0
  page!: PageState
  screen?: Screen
  pinned = false
  query = ''
  notice?: { text: string; error: boolean }
  options = getDock()
  height = innerHeight
  private dockHeights = new Map([[innerWidth, innerHeight]])
  // Mobile browsers resize the viewport while scrolling. Keep the anchor
  // fixed for each orientation and use the live height only to avoid clipping.
  get dockCenter() {
    if (!matchMedia('(pointer: coarse)').matches) return this.height * this.options.y
    const saved = this.options.viewport
    const reference = saved?.width === innerWidth ? saved.height : this.dockHeights.get(innerWidth)
    return (reference ?? this.height) * this.options.y
  }
  temporary = false
  redraw: () => void = () => {}
  prompt?: () => void
  private lastInput?: HTMLElement
  private lastSelection?: Range
  private observeState = (page: PageState) => {
    this.page = page
    this.redraw()
  }
  constructor(
    readonly host: HTMLElement,
    readonly root: ShadowRoot,
  ) {
    useScriptBridge({
      keyFor: (id, url) => this.runtime.keyFor(id, url),
      send: (message) => this.runtime.send(message),
      navigate: (screen, query) => this.open(screen, query),
      scroll: () => this.root.querySelector('.ot-body')?.scrollTo(0, 0),
    })
    this.runtime.open = (screen) => this.open(screen)
  }
  get config() {
    return this.runtime.config
  }
  get s() {
    return this.config.settings
  }
  get visible() {
    return (
      this.s.floating &&
      !this.temporary &&
      !this.options.hidden.includes(location.hostname) &&
      !this.page.blocked
    )
  }
  t = (zh: string, en: string) => choose(this.s, zh, en)
  toast = (text: string, error = false) => {
    clearTimeout(this.messageTimer)
    this.notice = { text, error }
    this.redraw()
    this.messageTimer = window.setTimeout(
      () => {
        this.notice = undefined
        this.redraw()
      },
      error ? 4800 : 2200,
    )
  }
  error = (err: unknown) => this.toast(explain(err, this.s.locale), true)
  private rememberTarget() {
    const current = document.activeElement
    if (current === this.host) return
    this.lastInput =
      current instanceof HTMLElement &&
      current.matches('input,textarea,[contenteditable]:not([contenteditable=false])')
        ? current
        : undefined
    const selection = getSelection()
    this.lastSelection =
      selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : undefined
  }
  open = (screen: Screen, query = '') => {
    if (!this.screen) this.rememberTarget()
    this.query = query
    this.screen = screen
    if (screen !== 'allow') this.prompt = undefined
    this.redraw()
    this.root.querySelector('.ot-body')?.scrollTo(0, 0)
    if (screen === 'quick') this.poll()
  }
  close = () => {
    this.screen = undefined
    this.lastInput = undefined
    this.lastSelection = undefined
    this.pinned = false
    this.prompt = undefined
    this.query = ''
    clearTimeout(this.statusTimer)
    this.redraw()
  }
  private refreshDock() {
    const next = getDock()
    if (JSON.stringify(next) !== JSON.stringify(this.options)) {
      this.options = next
      this.redraw()
    }
  }
  updateDock = (patch: DockPatch) => {
    try {
      const current = getDock()
      const delta = typeof patch === 'function' ? patch(current) : patch
      this.options = { ...current, ...delta }
      write(dockKey, this.options)
      this.redraw()
    } catch (err) {
      this.error(err)
    }
  }
  reload = async () => this.runtime.config
  save = async (patch: Partial<Settings>, options?: Omit<Protocol['save'][0], 'patch'>) => {
    const previous = this.page
    const config = this.runtime.save({ patch, ...options })
    if (this.action && this.applied) {
      const next = await this.applied
      if (
        previous.running &&
        !next.running &&
        config.approved &&
        !next.blocked &&
        (patch.source ||
          patch.target ||
          patch.tone ||
          patch.rules ||
          (patch.enhance !== undefined && webProvider(config.settings.provider)))
      ) {
        await this.action(previous.scope === 'full' ? 'full' : 'start')
      }
    }
    return config
  }
  private poll() {
    clearTimeout(this.statusTimer)
    if (this.screen !== 'quick' || !this.action) return
    this.statusTimer = window.setTimeout(() => {
      if (this.screen !== 'quick') return
      this.action?.('status').then((page) => {
        this.observeState(page)
        this.poll()
      }, this.error)
    }, 850)
  }
  run = (action: Action, direct = false) => {
    const previous = this.lastInput
    if (this.screen && action === 'input' && previous?.isConnected)
      previous.focus({ preventScroll: true })
    const range = this.lastSelection
    if (
      this.screen &&
      (action === 'selection' || (action === 'input' && previous?.isContentEditable)) &&
      range &&
      !range.collapsed &&
      range.commonAncestorContainer.isConnected
    ) {
      const selected = getSelection()
      selected?.removeAllRanges()
      selected?.addRange(range)
    }
    if (action === 'full' && this.page.running && this.page.scope === 'full') action = 'stop'
    if (!this.pinned || action === 'input' || action === 'selection') this.close()
    else if (this.screen === 'more') this.open('quick')
    void this.execute(action, direct).catch(this.error)
  }
  private async execute(action: Action, direct: boolean) {
    if (!this.action) return
    const current = this.config
    const stop = action === 'stop' || (action === 'toggle' && this.page.running)
    if (direct && !stop && !this.page.blocked && !current.approved) {
      // Only a trusted, explicitly labelled translation control can opt in.
      await confirmProvider(current.settings)
    }
    this.observeState(await this.action(action, true))
  }
  private shortcuts = (e: KeyboardEvent) => {
    if (!e.isTrusted || e.defaultPrevented || e.isComposing || e.repeat) return
    if (e.key === 'Escape' && this.screen) {
      e.preventDefault()
      e.stopPropagation()
      this.close()
      return
    }
    const rule = matchingRule(this.s.rules, location.hostname)
    const cmd = matchUserscriptCommand(e, this.s.shortcuts, rule?.disableShortcuts)
    if (!cmd) return
    if (this.page.blocked && cmd !== 'panel') return
    if (
      e.target === this.host &&
      cmd !== 'panel' &&
      this.root.activeElement?.matches('input,textarea,select,[contenteditable=true]')
    )
      return
    e.preventDefault()
    e.stopPropagation()
    if (cmd === 'panel') {
      if (this.screen) this.close()
      else {
        this.open('quick')
        this.root.querySelector<HTMLElement>('.ot-quick button.big')?.focus({ preventScroll: true })
      }
      return
    }
    if (cmd === 'mode') {
      const nextMode = this.s.mode === 'dual' ? 'only' : 'dual'
      void this.save({ mode: nextMode }).then(
        () =>
          this.toast(
            nextMode === 'dual'
              ? this.t('已切换为双语对照', 'Switched to bilingual mode')
              : this.t('已切换为仅译文', 'Switched to translation-only mode'),
          ),
        this.error,
      )
      return
    }
    this.run(cmd)
  }
  private menus() {
    const t = this.t
    GM_registerMenuCommand(t('翻译网页 / 显示原文', 'Translate page / Restore'), () =>
      this.run('toggle'),
    )
    GM_registerMenuCommand(t('翻译面板', 'Translation panel'), () => this.open('quick'))
    GM_registerMenuCommand(t('翻译整个页面 / 显示原文', 'Translate entire page / Restore'), () =>
      this.run('full'),
    )
    GM_registerMenuCommand(t('双语字幕', 'Bilingual captions'), () => this.run('captions'))
    GM_registerMenuCommand(t('显示悬浮球', 'Show floating button'), () => {
      this.temporary = false
      this.updateDock((current) => ({
        hidden: current.hidden.filter((host) => host !== location.hostname),
      }))
      void this.save({ floating: true }).then(() => {
        if (matchingRule(this.s.rules, location.hostname)?.action === 'never') this.open('quick')
      }, this.error)
    })
    GM_registerMenuCommand(t('翻译服务与设置', 'Services and settings'), () => this.open('services'))
    GM_registerMenuCommand(t('检查脚本更新', 'Check for script updates'), () => {
      this.open('more')
      void updates.check()
      this.root.querySelector('.ot-update')?.scrollIntoView({ block: 'nearest' })
    })
  }
  private shouldCloseOnRemote(config: Config) {
    if (!this.screen) return false
    if (matchingRule(config.settings.rules, location.hostname)?.action === 'never') return true
    if (this.screen === 'allow') return true
    return !this.pinned && this.screen !== 'documents' && this.screen !== 'text'
  }
  async mount() {
    const action = await mountPage({
      externalControl: true,
      floatingRect: () => this.root.querySelector('[data-ot-ball]')?.getBoundingClientRect(),
      confirm: (accept) => {
        this.prompt = accept
        this.open('allow')
      },
      changed: this.observeState,
    })
    if (!action) return false
    this.action = action
    this.runtime.onChange = (config, remote) => {
      if (remote && this.shouldCloseOnRemote(config)) this.close()
      else this.redraw()
      this.applied = action('settings')
      this.applied.catch(this.error)
    }
    this.menus()
    updates.start(
      () => {
        if (this.screen === 'more' || this.screen === 'quick') this.redraw()
      },
      (version) =>
        this.toast(
          this.t(
            `开译 ${version} 已发布，可在「更多」中更新`,
            `Open Translate ${version} is available under More`,
          ),
        ),
    )
    document.addEventListener('keydown', this.shortcuts, true)
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!e.isTrusted) return
        if (e.target === this.host) {
          if (!this.screen) this.rememberTarget()
        } else if (this.screen && !this.pinned && this.screen !== 'documents' && this.screen !== 'text')
          this.close()
      },
      true,
    )
    window.addEventListener(
      'resize',
      () => {
        this.height = innerHeight
        if (!this.dockHeights.has(innerWidth)) {
          if (this.dockHeights.size >= 4) this.dockHeights.delete(this.dockHeights.keys().next().value!)
          this.dockHeights.set(innerWidth, innerHeight)
        }
        this.redraw()
      },
      { passive: true },
    )
    if (typeof GM_addValueChangeListener === 'function')
      GM_addValueChangeListener(dockKey, (_, __, ___, remote) => {
        if (remote) this.refreshDock()
      })
    window.addEventListener('pageshow', () => this.refreshDock())
    window.addEventListener('focus', () => this.refreshDock())
    return true
  }
}
