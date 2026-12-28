import { matchingRule, choose, shouldAutoTranslatePage, type Settings } from '../shared/settings'
import { isUserscript } from '../shared/platform'
import {
  effectiveUserscriptBinding,
  formatShortcutText,
  type CommandBindings,
} from '../shared/shortcuts'
import { webProvider } from '../shared/catalog'
import { confirmProvider, type Action, type Config, type PageState, rpc } from '../shared/messages'
import { detectPageLanguage, detectPageLanguageSync, type Lang } from '../shared/languages'
import { samplePageText } from './page-language'
import { twitter } from './twitter'
import { compact, hasWords } from '../shared/text-utils'
import { Reader } from './reader'
import { Overlay } from './overlay'
import { Captions, supportsPageCaptions } from './captions'
import { Voice, selectedMedia } from './voice'
import { captureDraft } from './input'
import { blockAt, originalText, own, segments, snapshot, validSelector } from './segments'
import { needsSense, selectionWindow, sourceSentence } from '../shared/senses'

function effective(config: Config) {
  const rule = matchingRule(config.settings.rules, location.hostname)
  const settings = {
    ...config.settings,
    target: rule?.target ?? config.settings.target,
    style: rule?.style ?? config.settings.style,
  }
  return { settings, rule, approved: config.approved, blocked: rule?.action === 'never' }
}
function selection({ settings: s, rule }: ReturnType<typeof effective>) {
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
  const useFrame = s.profiles[s.provider]?.selectionContext
  const useLocal = webProvider(s.provider) && s.enhance && needsSense(text, s.source, s.target)
  if (
    text.length <= 80 &&
    !/[⟦⟧@#\r\n]/.test(text) &&
    (useLocal || useFrame) &&
    (!rule?.exclude || validSelector(rule.exclude)) &&
    (!rule?.include || validSelector(rule.include))
  ) {
    const parent = blockAt(element)
    if (
      parent &&
      (!rule?.include || parent.closest(rule.include)) &&
      !parent.matches('main,article,section,body')
    ) {
      const node = range.startContainer
      const segment = segments(parent, s, '', rule, { manual: true }).find(
        (part) =>
          part.nodes.some((n) => n.contains(node)) ||
          (node === parent && part.nodes.some((n) => range.intersectsNode(n))),
      )
      const snapped = segment && snapshot(segment, s, rule)
      let source = snapped && originalText(snapped)
      if (source) {
        const needle = compact(text)
        let position = source.indexOf(needle)
        let length = needle.length
        // Repeated words must be tied to the actual selection, not the first match.
        if (position !== source.lastIndexOf(needle)) {
          if (
            !(node instanceof Text) ||
            node !== range.endContainer ||
            !source.includes(compact(node.data))
          )
            return { text, rect }
          source = node.data
          position = source.indexOf(text, range.startOffset)
          length = text.length
          if (position < 0 || position + length > range.endOffset) return { text, rect }
        }
        if (position >= 0) {
          const end = position + length
          return {
            text,
            rect,
            localContext: useLocal ? selectionWindow(source, position, end) : undefined,
            frame: useFrame ? sourceSentence(source, position, end) : undefined,
          }
        }
      }
    }
  }
  return { text, rect }
}

export type PageAction = (name: Action, refresh?: boolean) => Promise<PageState>
export interface PageHooks {
  externalControl?: boolean
  floatingRect?: () => DOMRect | undefined
  confirm?: (accept: () => void) => void
  changed?: (state: PageState) => void
}

export async function mountPage(hooks: PageHooks = {}) {
  if (!document.body || document.querySelector('[data-open-translate=controls]')) return
  const [config, initialCommands] = await Promise.all([
    rpc('config'),
    isUserscript ? Promise.resolve<CommandBindings>({}) : rpc('commands').catch(() => ({})),
  ])
  // The extension and the userscript may both have been injected while we waited.
  if (document.querySelector('[data-open-translate=controls]')) return
  let active = effective(config)
  let commands: CommandBindings = initialCommands
  const activeShortcut = (name: 'toggle' | 'full') =>
    formatShortcutText(
      isUserscript
        ? effectiveUserscriptBinding(active.settings.shortcuts, name, active.rule?.disableShortcuts)
        : commands[name],
    )
  const overlay = new Overlay(active.settings)
  let report = 0
  const reader = new Reader(active.settings, active.rule, (err) => {
    if (
      err === 'noText' &&
      !((pageRequested || captions.enabled || voice) && document.querySelector('video'))
    ) {
      const fullKey = activeShortcut('full')
      overlay.info(
        fullKey
          ? t(
              `未找到待译正文。请检查目标语言，或用 ${fullKey} 试试整页翻译。`,
              `No matching text. Check the target language or try ${fullKey} for the whole page.`,
            )
          : t(
              '未找到待译正文。请检查目标语言，或切换为整页翻译重试。',
              'No matching text. Check the target language or switch to full-page translation.',
            ),
      )
    } else if (err && err !== 'noText') overlay.error(err)
    if (hooks.changed && !report)
      report = window.setTimeout(() => {
        report = 0
        hooks.changed?.(state())
      }, 150)
  })
  const floatingRect = hooks.floatingRect ?? (() => overlay.floatingRect())
  const captions = new Captions(
    active.settings,
    (err) => overlay.error(err),
    floatingRect,
    () =>
      overlay.info(
        t(
          '暂未读到字幕，请打开播放器 CC。若英文已嵌入画面，可试「声音翻译 · 英语」。',
          'No captions detected yet. Enable CC, or try English audio translation for burned-in text.',
        ),
      ),
  )
  // Manual captions outlive a page restore. A manual off switch also takes
  // precedence over subsequent taps for the remainder of the document.
  let manualCaptions: boolean | undefined
  let pageRequested = false
  let voice: Voice | undefined
  const routeKey = () => location.pathname + location.search + location.hash
  let currentRoute = routeKey()
  let manualStopRoute: string | undefined
  let detectSeq = 0
  let detectRetry = 0
  const initialSample = samplePageText()
  const initialDetection = detectPageLanguageSync(document.documentElement.lang, initialSample)
  let detected: Lang | undefined = initialDetection.lang
  const t = (zh: string, en: string) => choose(active.settings, zh, en)
  function syncCaptions(restart = false) {
    const { settings: s, rule, blocked, approved } = active
    const linked = pageRequested && reader.running && s.pageCaptions && supportsPageCaptions(rule)
    const mode =
      !approved || blocked || voice || manualCaptions === false
        ? 'off'
        : manualCaptions || (s.subtitles && linked)
          ? 'manual'
          : s.subtitles
            ? 'auto'
            : linked
              ? 'page'
              : 'off'
    captions.setMode(mode, restart)
  }
  function captionsOn() {
    return captions.enabled && (!captions.linked || !!document.querySelector('video'))
  }
  function state(): PageState {
    return {
      ...reader.stats,
      host: location.hostname,
      captions: captionsOn(),
      voice: voice ? true : document.querySelector('video,audio') ? false : undefined,
      blocked: active.blocked,
      detected,
    }
  }
  function maybeAutoTranslate() {
    if (
      active.approved &&
      !active.blocked &&
      !reader.running &&
      manualStopRoute !== routeKey() &&
      shouldAutoTranslatePage(active.settings, active.rule, detected)
    ) {
      reader.start()
      syncCaptions()
      update()
    }
  }
  async function refreshLanguage(allowEmptyRetry = false) {
    clearTimeout(detectRetry)
    detectRetry = 0
    const seq = ++detectSeq
    const htmlLang = document.documentElement.lang
    const sample = samplePageText()
    if (!sample && allowEmptyRetry) {
      detectRetry = window.setTimeout(() => {
        detectRetry = 0
        void refreshLanguage(false)
      }, 150)
    }
    const next = await detectPageLanguage(htmlLang, sample)
    if (seq !== detectSeq) return
    const changed = next !== detected
    detected = next
    if (changed) update()
    maybeAutoTranslate()
  }
  function onRoute() {
    const next = routeKey()
    if (next === currentRoute) return
    currentRoute = next
    manualStopRoute = undefined
    void refreshLanguage(true)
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
      activeShortcut('toggle'),
    )
    hooks.changed?.(state())
  }
  function refreshCommands() {
    if (isUserscript) return
    void rpc('commands')
      .then((next) => {
        if (JSON.stringify(next) !== JSON.stringify(commands)) {
          commands = next
          update()
        }
      })
      .catch(() => {})
  }
  function stopVoice(error?: string) {
    voice?.stop()
    voice = undefined
    if (error) overlay.error(error)
    hooks.changed?.(state())
  }
  function listen() {
    const { settings: s, rule } = active
    if (s.source !== 'auto' && s.source !== 'en') return overlay.error('speechLanguage')
    const media = selectedMedia(rule)
    if (!media) return overlay.error('speechMedia')
    if (
      !isSecureContext ||
      (!media.captureStream && !media.mozCaptureStream) ||
      !window.AudioContext ||
      !window.Worker ||
      !window.DecompressionStream
    )
      return overlay.error('speechUnavailable')
    const src = media.currentSrc
    overlay.voicePrompt(() => {
      if (
        active.blocked ||
        !active.approved ||
        active.settings.connectionId !== s.connectionId ||
        active.settings.provider !== s.provider ||
        active.settings.target !== s.target ||
        active.settings.source !== s.source ||
        selectedMedia(active.rule) !== media ||
        media.currentSrc !== src
      )
        return overlay.error('changed')
      manualCaptions = false
      captions.setMode('off')
      voice?.stop()
      voice = new Voice(media, active.settings, active.rule, stopVoice, floatingRect, (err) =>
        overlay.error(err),
      )
      void voice.start()
      update()
    })
  }
  function apply(next: ReturnType<typeof effective>, initial = false) {
    endHover()
    const before = active
    const s = next.settings
    active = next
    const wasAuto = shouldAutoTranslatePage(before.settings, before.rule, detected)
    const isAuto = shouldAutoTranslatePage(next.settings, next.rule, detected)
    if (!initial && !wasAuto && isAuto) manualStopRoute = undefined
    const changed = (
      ['provider', 'source', 'target', 'tone', 'connectionId', 'enhance'] as (keyof Settings)[]
    ).some((key) => before.settings[key] !== s[key])
    const rescan =
      before.rule?.include !== next.rule?.include ||
      before.rule?.exclude !== next.rule?.exclude ||
      before.rule?.captionSelector !== next.rule?.captionSelector ||
      before.settings.scope !== s.scope ||
      before.settings.skipTarget !== s.skipTarget
    const style =
      (twitter && before.settings.locale !== s.locale) ||
      before.settings.style !== s.style ||
      before.settings.scale !== s.scale ||
      before.settings.accent !== s.accent ||
      before.settings.mode !== s.mode
    const resume = reader.running && rescan && !changed
    if (
      voice &&
      (next.blocked ||
        !next.approved ||
        changed ||
        rescan ||
        before.settings.mode !== s.mode ||
        before.settings.subtitles !== s.subtitles)
    )
      stopVoice()
    const resetCaptions =
      changed ||
      rescan ||
      before.settings.cache !== s.cache ||
      before.settings.captionPreload !== s.captionPreload ||
      JSON.stringify(before.settings.glossary) !== JSON.stringify(s.glossary)
    if (next.blocked || !next.approved || changed || rescan) {
      reader.stop()
      if (!resume || next.blocked || !next.approved) pageRequested = false
      if (
        next.blocked ||
        !next.approved ||
        before.settings.connectionId !== s.connectionId ||
        before.settings.provider !== s.provider
      ) {
        if (manualCaptions) manualCaptions = undefined
      }
      overlay.dismiss()
    }
    captions.settings = s
    captions.rule = next.rule
    reader.rule = next.rule
    reader.s = { ...s, scope: reader.running ? reader.s.scope : s.scope }
    if (next.approved && !next.blocked) {
      if (resume || (isAuto && (initial || !wasAuto) && manualStopRoute !== routeKey())) reader.start()
      else if (style) reader.restyle(reader.s)
    }
    if (before.settings.subtitles !== s.subtitles) manualCaptions = s.subtitles ? undefined : false
    syncCaptions(resetCaptions)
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
    if (refresh || name === 'settings' || name === 'mode') {
      const [nextConfig, nextCommands] = await Promise.all([
        rpc('config'),
        isUserscript ? Promise.resolve(commands) : rpc('commands').catch(() => commands),
      ])
      commands = nextCommands
      apply(effective(nextConfig))
    }
    if (name === 'settings' || name === 'status') {
      if (name === 'status' && routeKey() !== currentRoute) onRoute()
      return state()
    }
    if (name === 'mode') {
      overlay.info(
        active.settings.mode === 'dual'
          ? t('已切换为双语对照', 'Switched to bilingual mode')
          : t('已切换为仅译文', 'Switched to translation-only mode'),
      )
      return state()
    }
    if (name === 'voice' && voice) {
      stopVoice()
      return state()
    }
    if (name === 'screenshot') {
      overlay.screenshot()
      return state()
    }
    if (name === 'input') {
      write()
      return state()
    }
    if (name === 'selection') {
      const sel = selection(active)
      if (sel) authorized(() => void overlay.preview(sel.text, sel.rect, undefined, sel))
      else overlay.info(t('请先选择一段文字。', 'Select some text first.'))
      return state()
    }
    if (name === 'stop' || (name === 'toggle' && reader.running)) {
      endHover()
      reader.stop()
      manualStopRoute = routeKey()
      pageRequested = false
      syncCaptions()
      overlay.dismiss()
      update()
      return state()
    }
    authorized(() => {
      if (name === 'voice') listen()
      else if (name === 'captions') {
        if (voice) stopVoice()
        manualCaptions = !captionsOn()
        syncCaptions()
        overlay.info(
          captions.enabled
            ? t(
                '双语字幕已开启，请打开播放器字幕。',
                'Bilingual mode on. Enable captions in your player.',
              )
            : t('双语字幕已关闭', 'Bilingual captions off'),
        )
      } else if (name === 'retry') reader.retry()
      else if (name === 'start' || name === 'toggle' || name === 'full') {
        manualStopRoute = undefined
        pageRequested = true
        reader.start(name === 'full' ? 'full' : active.settings.scope)
        syncCaptions()
      }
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
      const sel = selection(active)
      if (sel)
        overlay.selection(sel.rect, () =>
          authorized(() => void overlay.preview(sel.text, sel.rect, undefined, sel)),
        )
    })
  })
  let hover = 0
  let hovered: Element | undefined
  function endHover() {
    clearTimeout(hover)
    hover = 0
    hovered = undefined
    overlay.hideOriginal()
  }
  document.addEventListener(
    'mousemove',
    (e) => {
      if (!e.isTrusted || !active.settings.hover || active.blocked || !active.approved) return
      const key = active.settings.hoverKey
      const target = e.composedPath()[0] ?? e.target
      if (
        !e.getModifierState(key) ||
        e.buttons ||
        e.metaKey ||
        e.getModifierState('AltGraph') ||
        Number(e.altKey) + Number(e.shiftKey) + Number(e.ctrlKey) !== 1
      ) {
        if (hovered) endHover()
        return
      }
      if (hovered === target) return
      endHover()
      if (
        !(target instanceof Element) ||
        target === overlay.host ||
        target.closest('input,textarea,select,[contenteditable=true]')
      )
        return
      hovered = target
      const { clientX: x, clientY: y } = e
      hover = window.setTimeout(() => {
        if (
          !target.isConnected ||
          !active.settings.hover ||
          key !== active.settings.hoverKey ||
          active.blocked ||
          !active.approved
        )
          return
        const original = reader.original(target)
        if (original) overlay.original(original, x, y)
        else reader.paragraph(target)
      }, 330)
    },
    { passive: true },
  )
  // Focus can stay on the floating button. Its closed root stops bubbling
  // keyboard events, so cancel the timer in the capture phase.
  document.addEventListener(
    'keyup',
    (e) => {
      if (e.key === active.settings.hoverKey || e.key === 'Escape') endHover()
    },
    true,
  )
  window.addEventListener('blur', endHover)
  window.addEventListener('scroll', endHover, { capture: true, passive: true })
  document.addEventListener('pointerdown', endHover, true)
  document.addEventListener('mouseleave', endHover)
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
  window.navigation?.addEventListener('currententrychange', onRoute)
  window.addEventListener('popstate', onRoute)
  window.addEventListener('hashchange', onRoute)
  if (!window.navigation) {
    document.addEventListener(
      'click',
      (e) => {
        if (!e.isTrusted || e.button !== 0 || e.defaultPrevented) return
        window.setTimeout(onRoute, 50)
      },
      { capture: true, passive: true },
    )
  }
  if (typeof MutationObserver === 'function') {
    const langObserver = new MutationObserver(() => {
      void refreshLanguage(false)
    })
    langObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['lang'],
    })
  }
  if (!isUserscript) {
    window.addEventListener('focus', refreshCommands)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshCommands()
    })
  }
  apply(active, true)
  if (initialDetection.needsAsync) {
    void refreshLanguage(false)
  } else if (!initialSample && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void refreshLanguage(false), { once: true })
  }
  return action
}
