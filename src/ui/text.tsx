import { isUserscript } from '../shared/platform'
import { useEffect, useRef, useState } from 'preact/hooks'
import {
  ArrowRight,
  Clipboard,
  CornerDownLeft,
  Languages,
  LoaderCircle,
  Square,
  X,
  Volume2,
  BookOpen,
  ScanLine,
  FileText,
  ArrowUpRight,
} from 'lucide-preact'
import { confirmProvider, cancel, newGroup, translate } from '../shared/messages'
import { releaseTranslators } from '../shared/native'
import { identify, type Lang } from '../shared/languages'
import { explain } from '../shared/errors'
import {
  changePage,
  Pair,
  Processing,
  ServicePicker,
  TextActions,
  useSession,
  languageName,
} from './common'

export function TextPage() {
  const { s, config, t, error, save, reload } = useSession()
  const [input, setInput] = useState('')
  const [result, setResult] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [detected, setDetected] = useState<Lang>()
  const token = useRef('')
  const editor = useRef<HTMLTextAreaElement>(null)
  function reset() {
    if (token.current) cancel(token.current)
    token.current = ''
    setFailure('')
    setBusy(false)
    setResult('')
  }
  useEffect(() => {
    reset()
    return () => {
      if (token.current) cancel(token.current)
    }
  }, [s.source, s.target, s.provider, s.connectionId, s.enhance, s.tone])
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
    reset()
    setInput(value)
  }
  async function start() {
    const text = input.trim()
    if (!text || busy) return
    const group = (token.current = newGroup())
    setBusy(true)
    setResult('')
    setFailure('')
    try {
      if (!config.approved) {
        await confirmProvider(s)
        await reload()
      }
      const pieces = text.split(/(\n+)/)
      const output: string[] = []
      let previous: string | undefined
      for (const piece of pieces) {
        if (token.current !== group) return
        output.push(piece.trim() ? await translate(s, piece, group, { previous }) : piece)
        if (piece.trim()) previous = piece
        if (token.current === group) setResult(output.join(''))
      }
    } catch (e) {
      if (token.current === group) setFailure(explain(e, s.locale))
    } finally {
      if (token.current === group) {
        token.current = ''
        setBusy(false)
      }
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
            disabled={busy}
          />
        </div>
        <div class="panes">
          <div class="pane">
            <div class="pane-label">
              <span>
                {s.source === 'auto' && detected
                  ? t('检测为', 'Detected') + ' ' + languageName(detected, s.locale)
                  : t('原文', 'Original')}
              </span>
              {input && (
                <button class="icon-button" title={t('清空', 'Clear')} onClick={() => edit('')}>
                  <X size={17} />
                </button>
              )}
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
              ) : (
                <button class="link" onClick={paste}>
                  <Clipboard size={15} />
                  {t('粘贴', 'Paste')}
                </button>
              )}
              {!input && (
                <button class="link" onClick={example}>
                  {t('试试例句', 'Try an example')}
                  <ArrowRight size={13} />
                </button>
              )}
              <small>{input.length.toLocaleString()} / 30,000</small>
            </div>
          </div>
          <div class="pane output">
            <div class="pane-label">
              <span>{t('译文', 'Translation')}</span>
              {busy && <LoaderCircle size={18} class="spin" />}
            </div>
            {failure ? (
              <p class="warning">
                {failure}{' '}
                <button class="link" onClick={() => changePage('services')}>
                  {t('检查设置', 'Check settings')}
                </button>
              </p>
            ) : (
              <div
                class={'translation' + (result ? '' : ' placeholder')}
                dir="auto"
                lang={s.target}
                aria-live="polite"
              >
                {result ||
                  (busy
                    ? t('正在翻译…', 'Translating…')
                    : t('译文将在这里显示', 'Your translation will appear here'))}
              </div>
            )}
            <div class="pane-footer">
              {result && !busy && (
                <TextActions original={input} result={result} source={s.source} target={s.target} />
              )}
            </div>
          </div>
        </div>
        <footer class="tool-footer">
          <small>
            <Processing provider={s.provider} />
          </small>
          {busy ? (
            <button class="secondary" onClick={reset}>
              <Square size={15} />
              {t('停止', 'Stop')}
            </button>
          ) : (
            <button class="primary" disabled={!input.trim()} onClick={start}>
              <Languages size={18} />
              {t('翻译', 'Translate')}
              <kbd>
                Ctrl <CornerDownLeft size={11} />
              </kbd>
            </button>
          )}
        </footer>
      </section>
      <div class="links-grid">
        {buttons
          .filter((item) => !isUserscript || item.icon !== ScanLine)
          .map(({ icon: Icon, title, sub, action }) => (
            <button class="card tool-link" key={title} onClick={action}>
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
