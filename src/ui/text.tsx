import { isUserscript } from '../shared/platform'
import { useEffect, useRef, useState } from 'preact/hooks'
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clipboard,
  CornerDownLeft,
  History,
  Languages,
  LoaderCircle,
  RotateCw,
  Square,
  Trash2,
  X,
  Volume2,
  BookOpen,
  ScanLine,
  FileText,
  ArrowUpRight,
} from 'lucide-preact'
import { confirmProvider, cancel, newGroup } from '../shared/messages'
import { translate } from '../shared/translate'
import { releaseTranslators } from '../shared/native'
import { identify, type Lang, type Source } from '../shared/languages'
import { engine, type EngineId } from '../shared/catalog'
import type { Settings } from '../shared/settings'
import { explain } from '../shared/errors'
import {
  changePage,
  Pair,
  Processing,
  ServicePicker,
  TextActions,
  Toggle,
  useSession,
  languageName,
} from './common'

export type SegmentStatus = 'idle' | 'pending' | 'done' | 'error'

export type Segment = {
  id: number
  source: string
  delimiter: string
  translated: string
  error: string
  status: SegmentStatus
}

export type HistoryEntry = {
  id: number
  source: Source
  target: Lang
  input: string
  translation: string
  segments: Segment[]
  provider: EngineId
}

export const HISTORY_LIMIT = 20
export const AUTO_TRANSLATE_DELAY_MS = 700

export function splitSegments(text: string): Segment[] {
  // A paste with thousands of one-word lines must not create thousands of
  // requests or DOM nodes. Let the provider's normal chunker handle it.
  const lines = text.split(/(\n+)/, 201)
  const pieces = lines.length > 200 ? [text] : lines
  const segments: Segment[] = []
  let id = 0
  for (let i = 0; i < pieces.length; i += 2) {
    const source = pieces[i] ?? ''
    const delimiter = pieces[i + 1] ?? ''
    if (!source && !delimiter) continue
    const blank = !source.trim()
    segments.push({
      id: id++,
      source,
      delimiter,
      translated: blank ? source : '',
      error: '',
      status: blank ? 'done' : 'idle',
    })
  }
  return segments
}

export function joinedTranslation(segments: Segment[]): string {
  const parts: string[] = []
  let delimiter = ''
  for (const seg of segments) {
    if (!seg.translated) continue
    if (delimiter) parts.push(delimiter)
    parts.push(seg.translated)
    delimiter = seg.delimiter
  }
  return parts.join('')
}

export function isMacPlatform(nav?: Pick<Navigator, 'platform' | 'userAgent'>): boolean {
  const target = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined)
  if (!target) return false
  return /mac/i.test(`${target.platform ?? ''} ${target.userAgent ?? ''}`)
}

export function pushHistory(
  list: HistoryEntry[],
  entry: HistoryEntry,
  max = HISTORY_LIMIT,
): HistoryEntry[] {
  const filtered = list.filter(
    (item) =>
      !(
        item.input === entry.input &&
        item.source === entry.source &&
        item.target === entry.target &&
        item.translation === entry.translation
      ),
  )
  return [entry, ...filtered].slice(0, max)
}

function translationKey(
  text: string,
  settings: Pick<Settings, 'source' | 'target' | 'provider' | 'connectionId' | 'enhance' | 'tone'>,
) {
  return JSON.stringify([
    text.trim(),
    settings.source,
    settings.target,
    settings.provider,
    settings.connectionId ?? '',
    settings.enhance,
    settings.tone,
  ])
}

export function TextPage() {
  const { s, config, t, error, save, reload } = useSession()
  const [input, setInput] = useState('')
  const [segments, setSegments] = useState<Segment[]>([])
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [detected, setDetected] = useState<Lang>()
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)

  const token = useRef('')
  const editor = useRef<HTMLTextAreaElement>(null)
  const mounted = useRef(false)
  const suppressStale = useRef(false)
  const segmentsRef = useRef<Segment[]>([])
  segmentsRef.current = segments
  const autoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastTranslatedKey = useRef('')
  // Automatic sends are tied to an edit or opt-in on the selected connection.
  // A provider change, hidden editor or history restore is not a new edit.
  const autoKey = useRef('')
  const historySeq = useRef(0)
  const startRef = useRef<() => Promise<void>>(async () => {})

  const translatedText = joinedTranslation(segments)
  const hasOutput = segments.some((seg) => seg.translated.trim() || seg.error)
  const supportsTone = Boolean(engine(s.provider).model && s.provider !== 'qwenMt')
  const mac = isMacPlatform()

  function stop() {
    clearTimeout(autoTimer.current)
    autoTimer.current = undefined
    if (token.current) cancel(token.current)
    token.current = ''
    setBusy(false)
    setSegments((prev) =>
      prev.some((seg) => seg.status === 'pending')
        ? prev.map((seg) => (seg.status === 'pending' ? { ...seg, status: 'idle' } : seg))
        : prev,
    )
  }

  function recordHistory(sourceText: string, finalSegments: Segment[]) {
    if (!finalSegments.length) return
    if (finalSegments.some((seg) => seg.status !== 'done')) return
    const translation = joinedTranslation(finalSegments)
    if (!translation.trim()) return
    const entry: HistoryEntry = {
      id: ++historySeq.current,
      source: s.source,
      target: s.target,
      input: sourceText,
      translation,
      segments: finalSegments.map((seg) => ({ ...seg })),
      provider: s.provider,
    }
    setHistory((prev) => pushHistory(prev, entry))
  }

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    stop()
    if (suppressStale.current) {
      suppressStale.current = false
      return
    }
    if (segmentsRef.current.some((seg) => seg.translated.trim() || seg.error)) {
      setStale(true)
    }
  }, [s.source, s.target, s.provider, s.connectionId, s.enhance, s.tone])
  useEffect(() => {
    return () => {
      clearTimeout(autoTimer.current)
      if (token.current) cancel(token.current)
    }
  }, [])

  useEffect(() => () => releaseTranslators(), [s.provider])
  useEffect(() => {
    let cancelled = false
    if (!input.trim()) {
      setDetected(undefined)
      return
    }
    const timer = setTimeout(() => {
      identify(input.slice(0, 1800)).then((d) => {
        if (!cancelled) setDetected(d)
      })
    }, 300)
    return () => {
      clearTimeout(timer)
      cancelled = true
    }
  }, [input])

  function edit(value: string) {
    stop()
    autoKey.current = s.autoTranslate && config.approved ? translationKey(value, s) : ''
    setInput(value)
    if (!value.trim()) {
      setSegments([])
      setStale(false)
      lastTranslatedKey.current = ''
    } else if (segmentsRef.current.some((seg) => seg.translated.trim() || seg.error)) {
      setStale(true)
    }
  }

  async function start() {
    const text = input.trim()
    if (!text || busy) return
    clearTimeout(autoTimer.current)
    autoTimer.current = undefined
    const group = (token.current = newGroup())
    autoKey.current = ''
    lastTranslatedKey.current = translationKey(text, s)
    const next = splitSegments(text)
    setBusy(true)
    setStale(false)
    setSegments(next)
    try {
      if (!config.approved) {
        await confirmProvider(s)
        await reload()
      }
      let previous: string | undefined
      for (let i = 0; i < next.length; i++) {
        if (token.current !== group) return
        const seg = next[i]
        if (!seg.source.trim()) continue
        next[i] = { ...seg, status: 'pending', error: '' }
        setSegments([...next])
        try {
          const translated = await translate(s, seg.source, group, { previous, workspace: true })
          if (token.current !== group) return
          previous = seg.source
          next[i] = { ...seg, translated, error: '', status: 'done' }
          setSegments([...next])
        } catch (e) {
          if (token.current !== group) return
          previous = seg.source
          next[i] = { ...seg, error: explain(e, s.locale), status: 'error' }
          setSegments([...next])
        }
      }
      if (token.current === group) {
        recordHistory(text, next)
      }
    } catch (e) {
      if (token.current === group) {
        lastTranslatedKey.current = ''
        const message = explain(e, s.locale)
        if (next.length) {
          next[0] = { ...next[0], error: message, status: 'error' }
          setSegments([...next])
        }
      }
    } finally {
      if (token.current === group) {
        token.current = ''
        setBusy(false)
      }
    }
  }

  startRef.current = start

  useEffect(() => {
    clearTimeout(autoTimer.current)
    autoTimer.current = undefined
    const text = input.trim()
    if (!s.autoTranslate || !config.approved || !text) return
    const key = translationKey(text, s)
    if (key !== autoKey.current || key === lastTranslatedKey.current) return
    autoTimer.current = setTimeout(() => {
      autoTimer.current = undefined
      if (
        autoKey.current !== key ||
        !editor.current ||
        editor.current.closest('[hidden]') ||
        document.hidden
      )
        return
      void startRef.current()
    }, AUTO_TRANSLATE_DELAY_MS)
    return () => {
      clearTimeout(autoTimer.current)
      autoTimer.current = undefined
    }
  }, [
    input,
    s.source,
    s.target,
    s.provider,
    s.connectionId,
    s.enhance,
    s.tone,
    s.autoTranslate,
    config.approved,
  ])

  async function retrySegment(index: number) {
    if (busy || stale) return
    const current = segmentsRef.current
    const targetSeg = current[index]
    if (!targetSeg || !targetSeg.source.trim()) return
    clearTimeout(autoTimer.current)
    autoTimer.current = undefined
    const group = (token.current = newGroup())
    const next = current.map((seg, i) =>
      i === index ? { ...seg, error: '', status: 'pending' as const } : seg,
    )
    setBusy(true)
    setSegments(next)
    try {
      if (!config.approved) {
        await confirmProvider(s)
        await reload()
      }
      if (token.current !== group) return
      const previous = next
        .slice(0, index)
        .reverse()
        .find((seg) => seg.source.trim())?.source
      const translated = await translate(s, targetSeg.source, group, { previous, workspace: true })
      if (token.current !== group) return
      const updated = next.map((seg, i) =>
        i === index ? { ...seg, translated, error: '', status: 'done' as const } : seg,
      )
      setSegments(updated)
      if (!stale) recordHistory(input.trim(), updated)
    } catch (e) {
      if (token.current !== group) return
      const message = explain(e, s.locale)
      setSegments(
        next.map((seg, i) => (i === index ? { ...seg, error: message, status: 'error' as const } : seg)),
      )
    } finally {
      if (token.current === group) {
        token.current = ''
        setBusy(false)
      }
    }
  }

  function handleSwap(nextSource: Source, nextTarget: Lang) {
    autoKey.current = ''
    // Only replace the draft when every paragraph has a current result that fits.
    if (
      !stale &&
      translatedText.trim() &&
      translatedText.length <= 30000 &&
      segments.every((seg) => seg.status === 'done' && (!seg.source.trim() || seg.translated.trim()))
    ) {
      stop()
      setInput(translatedText)
      setSegments([])
      setStale(false)
      lastTranslatedKey.current = ''
    }
    save({ source: nextSource, target: nextTarget }).catch(error)
  }

  function restoreHistory(entry: HistoryEntry) {
    stop()
    autoKey.current = ''
    const cloned = entry.segments.map((seg) => ({ ...seg }))
    setInput(entry.input)
    setSegments(cloned)
    setStale(false)
    lastTranslatedKey.current = translationKey(entry.input, {
      ...s,
      source: entry.source,
      target: entry.target,
    })
    if (entry.source !== s.source || entry.target !== s.target) {
      suppressStale.current = true
      save({ source: entry.source, target: entry.target }).catch(error)
    }
  }

  async function paste() {
    try {
      const value = await navigator.clipboard.readText()
      if (value.length > 30000) throw new Error('length')
      edit(value)
      editor.current?.focus()
    } catch (e) {
      if (e instanceof Error && e.message === 'length') error(e)
      else editor.current?.focus()
    }
  }

  function example() {
    const value =
      s.target === 'en'
        ? '语言是一扇窗，同一片风景，换个角度就能看到新的细节。'
        : 'A language is a window. The same landscape reveals new details when you look at it from another angle.'
    edit(value)
    editor.current?.focus()
  }

  const buttons = [
    {
      icon: FileText,
      title: t('文档与电子书', 'Documents & books'),
      sub: isUserscript ? 'SRT · EPUB · DOCX' : 'PDF · EPUB · DOCX',
      action: () => changePage('documents'),
    },
    {
      icon: ScanLine,
      title: t('图片文字识别', 'Image translation'),
      sub: t('本地 OCR · 8 种语言', 'Local OCR · 8 languages'),
      action: () => changePage('documents', 'image=1'),
    },
    {
      icon: BookOpen,
      title: t('个人术语库', 'Personal glossary'),
      sub: t('固定专有名词的译法', 'Consistent terminology'),
      action: () => changePage('glossary'),
    },
  ]

  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('文本翻译', 'Text translation')}</h1>
          <p>{t('输入一段文字，或粘贴剪贴板内容。', 'Type or paste text to start translating.')}</p>
        </div>
        <ServicePicker disabled={busy} />
      </div>
      <section class="card text-editor">
        <div class="text-pair">
          <Pair
            source={s.source}
            target={s.target}
            detected={detected}
            onChange={(source, target) => save({ source, target }).catch(error)}
            onSwap={handleSwap}
            disabled={busy}
          />
          <div class="text-controls">
            {supportsTone ? (
              <div class="text-control-item">
                <span class="text-control-label">{t('风格', 'Tone')}</span>
                <div class="select-wrap">
                  <select
                    class="tone-select"
                    aria-label={t('译文风格', 'Tone')}
                    value={s.tone}
                    disabled={busy}
                    onChange={(e) =>
                      save({ tone: e.currentTarget.value as Settings['tone'] }).catch(error)
                    }
                  >
                    <option value="natural">{t('自然流畅', 'Natural')}</option>
                    <option value="academic">{t('学术严谨', 'Academic')}</option>
                    <option value="concise">{t('简洁', 'Concise')}</option>
                    <option value="literal">{t('直译', 'Literal')}</option>
                  </select>
                  <ChevronDown size={14} />
                </div>
              </div>
            ) : null}
            <div class="text-control-item">
              <span class="text-control-label">{t('自动翻译', 'Auto-translate')}</span>
              <Toggle
                label={t('自动翻译', 'Auto-translate')}
                checked={s.autoTranslate}
                onChange={(autoTranslate) => {
                  autoKey.current = autoTranslate && config.approved ? translationKey(input, s) : ''
                  save({ autoTranslate }).catch(error)
                }}
              />
            </div>
          </div>
        </div>
        <div class="panes">
          <div class="pane">
            <div class="pane-label">
              <span>
                {s.source === 'auto' && detected
                  ? t('检测为', 'Detected') + ' ' + languageName(detected, s.locale)
                  : t('原文', 'Original')}
              </span>
              {input ? (
                <button
                  type="button"
                  class="icon-button"
                  title={t('清空', 'Clear')}
                  onClick={() => edit('')}
                >
                  <X size={17} />
                </button>
              ) : null}
            </div>
            <textarea
              ref={editor}
              autoFocus
              rows={7}
              spellcheck={false}
              dir="auto"
              aria-label={t('原文', 'Original')}
              placeholder={t('在这里输入或粘贴文字…', 'Type or paste text here…')}
              value={input}
              maxLength={30000}
              onInput={(e) => edit(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  void start()
                }
              }}
            />
            <div class="pane-footer">
              {input && 'speechSynthesis' in window ? (
                <button
                  type="button"
                  class="icon-button"
                  title={t('朗读原文', 'Listen to original')}
                  onClick={() => {
                    const u = new SpeechSynthesisUtterance(input)
                    u.lang = s.source === 'auto' ? (detected ?? '') : s.source
                    speechSynthesis.cancel()
                    speechSynthesis.speak(u)
                  }}
                >
                  <Volume2 size={18} />
                </button>
              ) : null}
              <button type="button" class="link" onClick={paste}>
                <Clipboard size={15} />
                {t('粘贴', 'Paste')}
              </button>
              {!input ? (
                <button type="button" class="link" onClick={example}>
                  {t('试试例句', 'Try an example')}
                  <ArrowRight size={13} />
                </button>
              ) : null}
              <small>{input.length.toLocaleString()} / 30,000</small>
            </div>
          </div>
          <div class="pane output">
            <div class="pane-label">
              <span>{t('译文', 'Translation')}</span>
              {busy ? (
                <LoaderCircle size={18} class="spin" />
              ) : stale && hasOutput ? (
                <span class="stale-bar">
                  <span class="stale-badge">{t('已过期', 'Outdated')}</span>
                  <button
                    type="button"
                    class="link"
                    disabled={!input.trim()}
                    onClick={() => void start()}
                  >
                    <RotateCw size={13} />
                    {t('重新翻译', 'Re-translate')}
                  </button>
                </span>
              ) : null}
            </div>
            <div
              class={'translation' + (hasOutput || busy ? '' : ' placeholder')}
              dir="auto"
              lang={s.target}
              aria-live="polite"
            >
              {segments.length
                ? segments.map((seg, i) => {
                    if (seg.status === 'error') {
                      return (
                        <div class="segment-error warning" key={seg.id} role="alert">
                          <span>{seg.error}</span>
                          <span class="segment-error-actions">
                            <button
                              type="button"
                              class="link"
                              disabled={busy || stale}
                              onClick={() => void retrySegment(i)}
                            >
                              <RotateCw size={13} />
                              {t('重试', 'Retry')}
                            </button>
                            <button type="button" class="link" onClick={() => changePage('services')}>
                              {t('检查设置', 'Check settings')}
                            </button>
                          </span>
                        </div>
                      )
                    }
                    if (seg.status === 'done') {
                      return (
                        <span class="segment-text" key={seg.id}>
                          {seg.translated}
                          {seg.delimiter}
                        </span>
                      )
                    }
                    if (seg.status === 'pending' && busy) {
                      return (
                        <span class="segment-pending" key={seg.id}>
                          {t('正在翻译…', 'Translating…')}
                          {seg.delimiter}
                        </span>
                      )
                    }
                    return null
                  })
                : busy
                  ? t('正在翻译…', 'Translating…')
                  : t('译文将在这里显示', 'Your translation will appear here')}
            </div>
            <div class="pane-footer">
              {translatedText.trim() && !busy ? (
                <TextActions
                  original={input}
                  result={translatedText}
                  source={s.source}
                  target={s.target}
                />
              ) : null}
            </div>
          </div>
        </div>
        <footer class="tool-footer">
          <small>
            <Processing provider={s.provider} />
          </small>
          {busy ? (
            <button type="button" class="secondary" onClick={stop}>
              <Square size={15} />
              {t('停止', 'Stop')}
            </button>
          ) : (
            <button type="button" class="primary" disabled={!input.trim()} onClick={start}>
              <Languages size={18} />
              {t('翻译', 'Translate')}
              <kbd>
                {mac ? '⌘' : 'Ctrl'} <CornerDownLeft size={11} />
              </kbd>
            </button>
          )}
        </footer>
      </section>
      {history.length > 0 ? (
        <section class="card history-panel">
          <div class="history-header">
            <button
              type="button"
              class="history-toggle"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              <History size={15} />
              <span>{t('最近翻译', 'Recent translations')}</span>
              <span class="history-count">{history.length}</span>
              {historyOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>
            <button
              type="button"
              class="link"
              onClick={() => {
                setHistory([])
                setHistoryOpen(false)
              }}
            >
              <Trash2 size={13} />
              {t('清空', 'Clear')}
            </button>
          </div>
          {historyOpen ? (
            <div class="history-list">
              {history.map((entry) => (
                <button
                  type="button"
                  class="history-item"
                  key={entry.id}
                  onClick={() => restoreHistory(entry)}
                >
                  <span class="history-langs">
                    {languageName(entry.source, s.locale)} → {languageName(entry.target, s.locale)}
                  </span>
                  <span class="history-source">{entry.input}</span>
                  <span class="history-translation">{entry.translation}</span>
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      <div class="links-grid">
        {buttons
          .filter((item) => !isUserscript || item.icon !== ScanLine)
          .map(({ icon: Icon, title, sub, action }) => (
            <button type="button" class="card tool-link" key={title} onClick={action}>
              <span class="tile">
                <Icon size={20} />
              </span>
              <div>
                <b>{title}</b>
                <small>{sub}</small>
              </div>
              <ArrowUpRight size={15} />
            </button>
          ))}
      </div>
    </>
  )
}
