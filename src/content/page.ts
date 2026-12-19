import { matchingRule, choose, type Settings } from '../shared/settings'
import { confirmProvider, type Action, type Config, type PageState, rpc } from '../shared/messages'
import { normalizeLang } from '../shared/languages'
import { hasWords } from '../shared/text'
import { Reader } from './reader'
import { Overlay } from './overlay'
import { Captions } from './captions'
import { captureDraft } from './input'
import { own } from './segments'

function effective(config: Config) {
  const rule = matchingRule(config.settings.rules, location.hostname)
  const settings = {
    ...config.settings,
    target: rule?.target ?? config.settings.target,
    style: rule?.style ?? config.settings.style,
  }
  return { settings, rule, approved: config.approved, blocked: rule?.action === 'never' }
}
function selection() {
  const selected = getSelection()
  if (!selected?.rangeCount || selected.isCollapsed) return
  const range = selected.getRangeAt(0)
  const element =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement
  if (
    !element ||
    element.closest(
      own + ',textarea,input,[contenteditable]:not([contenteditable=false]),[translate=no]',
    )
  )
    return
  const text = selected.toString().trim()
  if (!hasWords(text) || text.length > 10000) return
  const rect = range.getBoundingClientRect()
  return { text, rect }
}

export type PageAction = (name: Action, refresh?: boolean) => Promise<PageState>
export interface PageHooks {
  externalControl?: boolean
  confirm?: (accept: () => void) => void
  changed?: (state: PageState) => void
}

export async function mountPage(hooks: PageHooks = {}) {
  if (!document.body || document.querySelector('[data-open-translate=controls]')) return
  const config = await rpc('config')
  // The extension and the userscript may both have been injected while we waited.
  if (document.querySelector('[data-open-translate=controls]')) return
  let active = effective(config)
  const overlay = new Overlay(active.settings)
  let report = 0
  const reader = new Reader(active.settings, active.rule, (err) => {
    if (err === 'noText')
      overlay.info(
        t(
          '未找到待译正文。请检查目标语言，或用 Alt+W 试试整页翻译。',
          'No matching text. Check the target language or try Alt+W for the whole page.',
        ),
      )
    else if (err) overlay.error(err)
    if (hooks.changed && !report)
      report = window.setTimeout(() => {
        report = 0
        hooks.changed?.(state())
      }, 150)
  })
  const captions = new Captions(active.settings, (err) => overlay.error(err))
  const t = (zh: string, en: string) => choose(active.settings, zh, en)
  function state(): PageState {
    return {
      ...reader.stats,
      host: location.hostname,
      captions: captions.enabled,
      blocked: active.blocked,
      detected: normalizeLang(document.documentElement.lang),
    }
  }
  function update() {
    overlay.update(
      {
        ...active.settings,
        floating: !hooks.externalControl && active.settings.floating && !active.blocked,
      },
      reader.running,
      () => {
        void action('toggle')
      },
    )
    hooks.changed?.(state())
  }
  function apply(next: ReturnType<typeof effective>, initial = false) {
    const before = active
    const s = next.settings
    active = next
    const changed = (
      ['provider', 'source', 'target', 'tone', 'connectionId', 'enhance'] as (keyof Settings)[]
    ).some((key) => before.settings[key] !== s[key])
    const rescan =
      before.rule?.include !== next.rule?.include ||
      before.rule?.exclude !== next.rule?.exclude ||
      before.settings.scope !== s.scope ||
      before.settings.skipTarget !== s.skipTarget
    const style =
      before.settings.style !== s.style ||
      before.settings.scale !== s.scale ||
      before.settings.accent !== s.accent ||
      before.settings.mode !== s.mode
    const resume = reader.running && rescan && !changed
    if (next.blocked || !next.approved || changed || rescan) {
      reader.stop()
      if (next.blocked || changed || !next.approved) captions.toggle(false)
      overlay.dismiss()
    }
    captions.settings = s
    captions.rule = next.rule
    reader.rule = next.rule
    reader.s = { ...s, scope: reader.running ? reader.s.scope : s.scope }
    if (next.approved && !next.blocked) {
      if (resume || (next.rule?.action === 'auto' && (initial || before.rule?.action !== 'auto')))
        reader.start()
      else if (style) reader.restyle(reader.s)
      if (initial || before.settings.subtitles !== s.subtitles) captions.toggle(s.subtitles)
    }
    update()
  }
  function authorized(run: () => void) {
    if (active.blocked) {
      overlay.error('blocked')
      return
    }
    if (active.approved) {
      run()
      return
    }
    const confirm = hooks.confirm ?? ((accept: () => void) => overlay.consent(accept))
    const requested = active.settings
    confirm(async () => {
      try {
        await confirmProvider(requested)
        if (
          active.blocked ||
          requested.provider !== active.settings.provider ||
          requested.connectionId !== active.settings.connectionId
        )
          throw new Error('changed')
        active.approved = true
        run()
      } catch (err) {
        overlay.error(err)
      }
    })
  }
  function write(automatic = false) {
    const draft = captureDraft(automatic)
    if (!draft) {
      if (!automatic)
        overlay.info(
          t('请在普通文本框中输入文字后重试。', 'Focus a non-sensitive text field containing text.'),
        )
      return
    }
    authorized(() => void overlay.preview(draft.text, draft.rect, draft))
  }
  async function action(name: Action, refresh = false) {
    if (refresh || name === 'settings') apply(effective(await rpc('config')))
    if (name === 'settings' || name === 'status') return state()
    if (name === 'screenshot') {
      overlay.screenshot()
      return state()
    }
    if (name === 'input') {
      write()
      return state()
    }
    if (name === 'selection') {
      const sel = selection()
      if (sel) authorized(() => void overlay.preview(sel.text, sel.rect))
      else overlay.info(t('请先选择一段文字。', 'Select some text first.'))
      return state()
    }
    if (name === 'stop' || (name === 'toggle' && reader.running)) {
      reader.stop()
      overlay.dismiss()
      update()
      return state()
    }
    authorized(() => {
      if (name === 'captions') {
        captions.toggle(!captions.enabled)
        overlay.info(
          captions.enabled
            ? t(
                '双语字幕已开启，请打开播放器字幕。',
                'Bilingual mode on. Enable captions in your player.',
              )
            : t('双语字幕已关闭', 'Bilingual captions off'),
        )
      } else if (name === 'retry') reader.retry()
      else if (name === 'start' || name === 'toggle' || name === 'full')
        reader.start(name === 'full' ? 'full' : active.settings.scope)
      update()
    })
    return state()
  }
  document.addEventListener('mouseup', (e) => {
    if (
      !e.isTrusted ||
      active.blocked ||
      !active.settings.selection ||
      e.button !== 0 ||
      e.target === overlay.host
    )
      return
    requestAnimationFrame(() => {
      const sel = selection()
      if (sel)
        overlay.selection(sel.rect, () => authorized(() => void overlay.preview(sel.text, sel.rect)))
    })
  })
  let hover = 0
  let hovered: Element | undefined
  document.addEventListener(
    'mousemove',
    (e) => {
      if (!e.isTrusted || !active.settings.hover || active.blocked || !active.approved) return
      const target = e.composedPath()[0] ?? e.target
      if (e.altKey && hovered === target) return
      clearTimeout(hover)
      hovered = undefined
      if (e.altKey && target instanceof Element && target !== overlay.host) {
        hovered = target
        hover = window.setTimeout(() => reader.paragraph(target), 330)
      }
    },
    { passive: true },
  )
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Alt') {
      clearTimeout(hover)
      hovered = undefined
    }
  })
  let spaces = 0,
    lastTime = 0
  document.addEventListener('keyup', (e) => {
    if (
      !e.isTrusted ||
      !active.settings.tripleSpace ||
      active.blocked ||
      e.isComposing ||
      !active.approved
    )
      return
    if (e.key !== ' ' || e.ctrlKey || e.altKey || e.metaKey) {
      spaces = 0
      return
    }
    if (e.timeStamp - lastTime > 480) spaces = 0
    lastTime = e.timeStamp
    if (++spaces === 3) {
      spaces = 0
      write(true)
    }
  })
  apply(active, true)
  return action
}
