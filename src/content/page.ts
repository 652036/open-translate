import { matchingRule, choose, type Settings } from '../shared/settings'
import { engine, webProvider, type EngineId } from '../shared/catalog'
import { confirmProvider, type Action, type Config, type PageState, rpc } from '../shared/messages'
import { explain } from '../shared/errors'
import { normalizeLang } from '../shared/languages'
import { twitter } from './twitter'
import { compact, hasWords } from '../shared/text'
import { Reader, type Task } from './reader'
import { Overlay, segmentRect } from './overlay'
import { Captions, supportsPageCaptions } from './captions'
import { Voice, selectedMedia } from './voice'
import { captureDraft } from './input'
import { blockAt, own, segments, snapshot, validSelector } from './segments'
import { needsSense, selectionWindow, sourceSentence } from '../shared/senses'

const quickFreeEngines: EngineId[] = ['google', 'bing', 'mymemory', 'native']

function effective(config: Config) {
  const rule = matchingRule(config.settings.rules, location.hostname)
  const settings = {
    ...config.settings,
    target: rule?.target ?? config.settings.target,
    style: rule?.style ?? config.settings.style,
  }
  const approvedEngines = config.approvedEngines ?? (config.approved ? [settings.provider] : [])
  return {
    settings,
    rule,
    approved: config.approved,
    configured: config.configured,
    approvedEngines: [...approvedEngines],
    blocked: rule?.action === 'never',
  }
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
      let source = segment && snapshot(segment, s, rule)?.text
      if (source) {
        let position = source.indexOf(text)
        // Repeated words must be tied to the actual selection, not the first match.
        if (position !== source.lastIndexOf(text)) {
          if (
            !(node instanceof Text) ||
            node !== range.endContainer ||
            !source.includes(compact(node.data))
          )
            return { text, rect }
          source = node.data
          position = source.indexOf(text, range.startOffset)
          if (position + text.length > range.endOffset) return { text, rect }
        }
        if (position >= 0) {
          const end = position + text.length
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
  const config = await rpc('config')
  // The extension and the userscript may both have been injected while we waited.
  if (document.querySelector('[data-open-translate=controls]')) return
  let active = effective(config)
  const overlay = new Overlay(active.settings)
  let report = 0
  const reader = new Reader(
    active.settings,
    active.rule,
    (err) => {
      if (
        err === 'noText' &&
        !((pageRequested || captions.enabled || voice) && document.querySelector('video'))
      )
        overlay.info(
          t(
            '未找到待译正文。请检查目标语言，或用 Alt+W 试试整页翻译。',
            'No matching text. Check the target language or try Alt+W for the whole page.',
          ),
        )
      else if (err && err !== 'noText') overlay.error(err)
      if (hooks.changed && !report)
        report = window.setTimeout(() => {
          report = 0
          hooks.changed?.(state())
        }, 150)
    },
    (task) => {
      const errorText = explain(task.failure ?? 'failed', active.settings.locale)
      return overlay.failureBadge(
        task.item,
        errorText,
        () => {
          void retrySingle(task, task.provider)
        },
        () => {
          if (active.settings.paragraphBar && !active.blocked) openBar(task)
        },
      )
    },
  )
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
    if (next.blocked || !next.approved || !s.paragraphBar || changed || rescan) closeBar()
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
      if (resume || (next.rule?.action === 'auto' && (initial || before.rule?.action !== 'auto')))
        reader.start()
      else if (style) reader.restyle(reader.s)
    }
    if (before.settings.subtitles !== s.subtitles) manualCaptions = s.subtitles ? undefined : false
    syncCaptions(resetCaptions)
    update()
  }
  function authorized(run: () => void, providerId?: EngineId) {
    if (active.blocked) {
      overlay.error('blocked')
      return
    }
    const targetProvider = providerId ?? active.settings.provider
    const isPrimary = targetProvider === active.settings.provider
    if (
      targetProvider === 'native' ||
      (isPrimary && active.approved) ||
      active.approvedEngines.includes(targetProvider)
    ) {
      run()
      return
    }
    const confirm =
      isPrimary && hooks.confirm
        ? hooks.confirm
        : (accept: () => void) => overlay.consent(accept, targetProvider)
    const requested = active.settings
    confirm(async () => {
      try {
        await confirmProvider(requested, isPrimary ? undefined : targetProvider)
        if (
          active.blocked ||
          requested.provider !== active.settings.provider ||
          requested.connectionId !== active.settings.connectionId
        )
          throw new Error('changed')
        if (isPrimary) active.approved = true
        if (!active.approvedEngines.includes(targetProvider)) active.approvedEngines.push(targetProvider)
        run()
      } catch (err) {
        overlay.error(err)
      }
    })
  }
  function availableEngines(): EngineId[] {
    const list: EngineId[] = []
    const add = (id: EngineId) => {
      if (!list.includes(id)) list.push(id)
    }
    add(active.settings.provider)
    for (const id of active.configured) add(id)
    for (const id of quickFreeEngines) {
      if (engine(id).free) add(id)
    }
    return list
  }
  function retrySingle(task: Task, override?: EngineId) {
    const targetProvider = override ?? active.settings.provider
    authorized(() => {
      void reader.retryBlock(task, targetProvider)
    }, targetProvider)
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
      closeBar()
      reader.stop()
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
  let barTask: Task | undefined
  let barShowTimer = 0
  let barHideTimer = 0
  let barRepositionFrame = 0
  let barHovered = false
  let barReturnFocus: HTMLElement | undefined
  function closeBar() {
    clearTimeout(barShowTimer)
    clearTimeout(barHideTimer)
    barShowTimer = 0
    barHideTimer = 0
    if (barRepositionFrame) cancelAnimationFrame(barRepositionFrame)
    barRepositionFrame = 0
    barTask = undefined
    barHovered = false
    overlay.hideActionBar()
  }
  function scheduleCloseBar() {
    clearTimeout(barShowTimer)
    barShowTimer = 0
    if (barHideTimer) return
    barHideTimer = window.setTimeout(() => {
      barHideTimer = 0
      if (!barHovered && !overlay.hasActionBarFocus()) closeBar()
    }, 220)
  }
  function openBar(task: Task) {
    clearTimeout(barShowTimer)
    clearTimeout(barHideTimer)
    barShowTimer = 0
    barHideTimer = 0
    if (
      !active.settings.paragraphBar ||
      active.blocked ||
      task.removed ||
      (task.state !== 'done' && task.state !== 'failed')
    )
      return
    const rect = segmentRect(task.item, task.rendered?.host)
    const texts = reader.blockText(task)
    if (!rect || !texts) return
    barTask = task
    const failed = task.state === 'failed'
    overlay.showActionBar({
      rect,
      original: texts.original,
      translation: texts.translation,
      source: active.settings.source,
      target: active.settings.target,
      hidden: task.hidden,
      failed,
      errorText: failed ? explain(task.failure ?? 'failed', active.settings.locale) : undefined,
      currentEngine: task.provider ?? active.settings.provider,
      engines: availableEngines(),
      onRetry: () => {
        closeBar()
        retrySingle(task, task.provider)
      },
      onToggle:
        task.state === 'done' && task.result
          ? () => {
              const shown = reader.toggleBlock(task)
              const nextRect = segmentRect(task.item, task.rendered?.host)
              if (nextRect) overlay.repositionActionBar(nextRect)
              return shown
            }
          : undefined,
      onSwitchEngine: (id) => {
        closeBar()
        retrySingle(task, id)
      },
      onPointerEnter: () => {
        barHovered = true
        clearTimeout(barHideTimer)
        barHideTimer = 0
      },
      onPointerLeave: () => {
        barHovered = false
        scheduleCloseBar()
      },
      onFocusIn: () => {
        clearTimeout(barHideTimer)
        barHideTimer = 0
      },
      onFocusOut: () => {
        window.setTimeout(() => {
          if (!barHovered && !overlay.hasActionBarFocus()) closeBar()
        }, 0)
      },
    })
  }
  function repositionBar() {
    barRepositionFrame = 0
    if (!barTask || !overlay.hasActionBar()) return
    if (barTask.removed || !barTask.item.parent.isConnected) {
      closeBar()
      return
    }
    const rect = segmentRect(barTask.item, barTask.rendered?.host)
    if (rect) overlay.repositionActionBar(rect)
    else closeBar()
  }
  function scheduleRepositionBar() {
    if (barTask && overlay.hasActionBar() && !barRepositionFrame)
      barRepositionFrame = requestAnimationFrame(repositionBar)
  }
  document.addEventListener(
    'mousemove',
    (e) => {
      if (!e.isTrusted || !active.settings.paragraphBar || active.blocked || e.buttons) return
      if (active.settings.hover && e.getModifierState(active.settings.hoverKey)) return
      const target = e.composedPath()[0] ?? e.target
      if (target === overlay.host) {
        clearTimeout(barHideTimer)
        barHideTimer = 0
        return
      }
      if (!(target instanceof Element)) {
        if (barTask) scheduleCloseBar()
        return
      }
      const task = reader.taskAt(target)
      if (task && (task.state === 'done' || task.state === 'failed')) {
        clearTimeout(barHideTimer)
        barHideTimer = 0
        if (task !== barTask || !overlay.hasActionBar()) {
          clearTimeout(barShowTimer)
          barShowTimer = window.setTimeout(() => {
            barShowTimer = 0
            if (target.isConnected && !task.removed) openBar(task)
          }, 150)
        }
      } else if (barTask) {
        scheduleCloseBar()
      }
    },
    { passive: true },
  )
  document.addEventListener(
    'focusin',
    (e) => {
      if (!active.settings.paragraphBar || active.blocked) return
      const target = e.composedPath()[0] ?? e.target
      if (target === overlay.host) return
      if (target instanceof Element) {
        const task = reader.taskAt(target)
        if (task && (task.state === 'done' || task.state === 'failed')) {
          barReturnFocus = target instanceof HTMLElement ? target : undefined
          openBar(task)
          return
        }
      }
      if (barTask && !overlay.hasActionBarFocus()) closeBar()
    },
    true,
  )
  document.addEventListener(
    'keydown',
    (e) => {
      if (
        e.isTrusted &&
        e.altKey &&
        e.key === 'Enter' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        barTask &&
        overlay.hasActionBar()
      ) {
        e.preventDefault()
        overlay.focusActionBar()
      } else if (e.key === 'Escape' && barTask) {
        const back = overlay.hasActionBarFocus() ? barReturnFocus : undefined
        closeBar()
        if (back?.isConnected) back.focus()
      }
    },
    true,
  )
  window.addEventListener('scroll', scheduleRepositionBar, { capture: true, passive: true })
  window.addEventListener('resize', scheduleRepositionBar, { passive: true })
  window.addEventListener('popstate', closeBar)
  window.addEventListener('hashchange', closeBar)
  document.addEventListener('mouseleave', () => {
    if (barTask) scheduleCloseBar()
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
  apply(active, true)
  return action
}
