import { useEffect, useRef, useState } from 'preact/hooks'
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Languages,
  Download,
  Search,
  Upload,
} from 'lucide-preact'
import { bookDocument, type ArchiveKind } from '../documents/books'
import { decode, plainDocument } from '../documents/plain'
import { MAX_BYTES, type DocumentModel, type Mode, toBlob } from '../documents/model'
import { parsePageRange } from '../documents/range'
import { explain } from '../shared/errors'
import { cancel, confirmProvider, newGroup, translate } from '../shared/messages'
import { markerList } from '../shared/text'
import { engine } from '../shared/catalog'
import { Pair, Tabs, download, useSession } from '../ui/common'

const archives = ['epub', 'xlsx', 'pptx', 'docx']
const types = [...archives, 'txt', 'md', 'markdown', 'srt', 'vtt', 'ass', 'ssa', 'lrc']

export function Files() {
  const { config, s, save, error, t } = useSession()
  const [doc, setDoc] = useState<DocumentModel>()
  const [name, setName] = useState('')
  const [mode, display] = useState<Mode>('dual')
  const [values, setValues] = useState<string[]>([])
  const [cursor, show] = useState(0)
  const [jumpInput, setJumpInput] = useState('1')
  const [query, setQuery] = useState('')
  const [matchCursor, setMatchCursor] = useState(0)
  const [rangeInput, setRangeInput] = useState('')
  const [rangeError, setRangeError] = useState('')
  const [busy, working] = useState(false)
  const token = useRef('')
  const picker = useRef<HTMLInputElement>(null)
  const row = doc?.rows[cursor]
  const count = values.filter(Boolean).length
  const sections = doc?.sections ?? []
  const multiSection = sections.length > 1
  const sectionMap = new Map(sections.map((sec) => [sec.number, sec.label]))
  const currentSection = row?.section ?? 1
  const currentSectionIndices = doc
    ? doc.rows.flatMap((entry, idx) => ((entry.section ?? 1) === currentSection ? [idx] : []))
    : []
  const needle = query.trim().toLowerCase()
  const matches =
    doc && needle
      ? doc.rows.flatMap((entry, idx) => {
          const secLabel = entry.section ? (sectionMap.get(entry.section) ?? '') : ''
          const hit =
            entry.source.toLowerCase().includes(needle) ||
            (values[idx] || '').toLowerCase().includes(needle) ||
            (entry.label ?? '').toLowerCase().includes(needle) ||
            secLabel.toLowerCase().includes(needle)
          return hit ? [idx] : []
        })
      : []
  useEffect(() => {
    setJumpInput(String(cursor + 1))
  }, [cursor])
  useEffect(
    () => () => {
      if (token.current) cancel(token.current)
      token.current = ''
    },
    [],
  )
  useEffect(() => {
    if (token.current) cancel(token.current)
    token.current = ''
    working(false)
    setValues([])
  }, [s.source, s.target, s.connectionId, s.enhance, s.tone])
  function jumpToSegment(raw: string) {
    if (!doc) return
    const parsed = Number(raw.trim())
    if (Number.isInteger(parsed)) {
      const clamped = Math.max(1, Math.min(doc.rows.length, parsed))
      show(clamped - 1)
      setJumpInput(String(clamped))
      return
    }
    setJumpInput(String(cursor + 1))
  }
  function jumpToSection(secNumber: number) {
    if (!doc) return
    const idx = doc.rows.findIndex((entry) => (entry.section ?? 1) === secNumber)
    if (idx >= 0) show(idx)
  }
  function jumpToMatch(nextIndex: number) {
    if (!matches.length) return
    const wrapped = ((nextIndex % matches.length) + matches.length) % matches.length
    setMatchCursor(wrapped)
    show(matches[wrapped])
  }
  async function load(file?: File) {
    if (!file) return
    try {
      const ext = file.name.split('.').at(-1)!.toLowerCase()
      if (!types.includes(ext) || !file.size) throw new Error('invalid')
      if (file.size > MAX_BYTES) throw new Error('large')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const model = archives.includes(ext)
        ? bookDocument(bytes, ext as ArchiveKind)
        : plainDocument(decode(bytes), ext)
      setDoc(model)
      setName(file.name)
      setValues([])
      show(0)
      setJumpInput('1')
      setQuery('')
      setMatchCursor(0)
      setRangeInput('')
      setRangeError('')
    } catch (err) {
      error(err)
    }
  }
  async function start(indices?: number[]) {
    if (!doc || busy) return
    const work = indices ?? doc.rows.map((_, idx) => idx)
    if (!work.some((i) => !values[i])) return
    const id = (token.current = newGroup()),
      next = values.slice()
    let last = 0,
      prior = -2
    working(true)
    try {
      if (!config.approved) await confirmProvider(s)
      for (const i of work) {
        if (token.current !== id) return
        if (next[i]) continue
        const entry = doc.rows[i]
        const previous =
          prior === i - 1 && entry.section === doc.rows[prior].section
            ? doc.rows[prior].source
            : undefined
        const result = await translate(s, entry.source, id, { previous })
        prior = i
        if (token.current !== id) return
        next[i] = result
        if (performance.now() - last > 150) {
          setValues(next.slice())
          last = performance.now()
        }
      }
    } catch (err) {
      if (token.current === id) error(err)
    } finally {
      if (token.current === id) {
        token.current = ''
        setValues(next)
        working(false)
      }
    }
  }
  function startRange() {
    if (!doc || busy) return
    try {
      const target = multiSection
        ? parsePageRange(rangeInput, sections.length)
        : parsePageRange(rangeInput, doc.rows.length)
      const indices = multiSection
        ? doc.rows.flatMap((entry, idx) => (target.includes(entry.section ?? 1) ? [idx] : []))
        : target.map((n) => n - 1)
      setRangeError('')
      void start(indices)
    } catch (err) {
      setRangeError(explain(err, s.locale))
    }
  }
  function exportFile() {
    if (!doc) return
    try {
      if (doc.rows.some((r, i) => values[i] && markerList(r.source) !== markerList(values[i])))
        throw new Error('markers')
      const result = doc.serialize(values, mode, s.target)
      download(
        toBlob(result),
        name.replace(/\.[^.]+$/, '') +
          '.' +
          (mode === 'dual' ? 'bilingual' : s.target) +
          '.' +
          result.extension,
      )
    } catch (err) {
      error(err)
    }
  }
  return (
    <div class="ot-files">
      <div class="page-heading">
        <div>
          <h1>{t('文件翻译', 'Files')}</h1>
          <p>
            {t(
              '本机解析，点击翻译后发送文字。关闭面板前请先导出。',
              'Parsed locally. Translate to send text. Export before closing.',
            )}
          </p>
        </div>
      </div>
      <section class="card stack">
        <input
          hidden
          type="file"
          ref={picker}
          accept={types.map((e) => '.' + e).join(',')}
          onChange={(e) => {
            void load(e.currentTarget.files?.[0])
            e.currentTarget.value = ''
          }}
        />
        <button class="secondary" disabled={busy} onClick={() => picker.current?.click()}>
          <Upload size={16} />
          {t('选择文件', 'Choose file')}
        </button>
        <small>DOCX · PPTX · XLSX · EPUB · TXT · MD · SRT · VTT · ASS · SSA · LRC</small>
        <Pair
          disabled={busy || count > 0}
          source={s.source}
          target={s.target}
          onChange={(source, target) => save({ source, target }).catch(error)}
        />
        {doc && row && (
          <>
            <strong>{name}</strong>
            <div class="row">
              <div class="button-group">
                {busy ? (
                  <button
                    class="secondary"
                    onClick={() => {
                      cancel(token.current)
                      token.current = ''
                      working(false)
                    }}
                  >
                    {t('停止', 'Stop')}
                  </button>
                ) : (
                  <>
                    <button
                      class="primary"
                      disabled={count === doc.rows.length}
                      onClick={() => void start()}
                    >
                      <Languages size={16} />
                      {count ? t('继续翻译', 'Continue') : t('翻译', 'Translate')}
                    </button>
                    {multiSection && (
                      <button
                        class="secondary"
                        disabled={currentSectionIndices.every((i) => values[i])}
                        onClick={() => void start(currentSectionIndices)}
                      >
                        {t('翻译本章', 'This section')}
                      </button>
                    )}
                  </>
                )}
              </div>
              <small>
                {engine(s.provider).name} · {count}/{doc.rows.length}
              </small>
            </div>
            {(doc.rows.length > 1 || multiSection) && !busy && (
              <div class="ot-files-range">
                <input
                  type="text"
                  class="control"
                  aria-label={t('翻译范围', 'Translate range')}
                  placeholder={
                    multiSection
                      ? t('章节范围，如 1-3', 'Sections, e.g. 1-3')
                      : t('段落范围，如 1-20', 'Segments, e.g. 1-20')
                  }
                  value={rangeInput}
                  aria-invalid={rangeError ? 'true' : undefined}
                  onInput={(e) => {
                    setRangeInput(e.currentTarget.value)
                    setRangeError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && rangeInput.trim()) {
                      e.preventDefault()
                      startRange()
                    }
                  }}
                />
                <button
                  type="button"
                  class="secondary"
                  disabled={!rangeInput.trim()}
                  onClick={startRange}
                >
                  {t('翻译范围', 'Translate range')}
                </button>
                {rangeError && <small class="ot-warning">{rangeError}</small>}
              </div>
            )}
            {sections.length > 0 && (
              <select
                class="control"
                aria-label={t('选择章节', 'Select section')}
                value={String(currentSection)}
                disabled={busy}
                onChange={(e) => jumpToSection(Number(e.currentTarget.value))}
              >
                {sections.map((sec) => (
                  <option key={sec.number} value={String(sec.number)}>
                    {sec.number}. {sec.label}
                  </option>
                ))}
              </select>
            )}
            {doc.rows.length > 1 && (
              <div class="ot-files-search">
                <Search size={15} />
                <input
                  type="search"
                  class="control"
                  aria-label={t('搜索段落', 'Search segments')}
                  placeholder={t('搜索原文、译文或标签…', 'Search segments…')}
                  value={query}
                  onInput={(e) => {
                    const next = e.currentTarget.value
                    setQuery(next)
                    setMatchCursor(0)
                    const term = next.trim().toLowerCase()
                    if (!term) return
                    const first = doc.rows.findIndex((entry, idx) => {
                      const secLabel = entry.section ? (sectionMap.get(entry.section) ?? '') : ''
                      return (
                        entry.source.toLowerCase().includes(term) ||
                        (values[idx] || '').toLowerCase().includes(term) ||
                        (entry.label ?? '').toLowerCase().includes(term) ||
                        secLabel.toLowerCase().includes(term)
                      )
                    })
                    if (first >= 0) show(first)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && matches.length) {
                      e.preventDefault()
                      jumpToMatch(e.shiftKey ? matchCursor - 1 : matchCursor + 1)
                    }
                  }}
                />
                {needle && (
                  <div class="actions">
                    <small>
                      {matches.length
                        ? `${Math.min(matchCursor + 1, matches.length)}/${matches.length}`
                        : '0'}
                    </small>
                    <button
                      type="button"
                      class="icon-button"
                      title={t('上一个匹配', 'Previous match')}
                      disabled={!matches.length}
                      onClick={() => jumpToMatch(matchCursor - 1)}
                    >
                      <ChevronUp size={15} />
                    </button>
                    <button
                      type="button"
                      class="icon-button"
                      title={t('下一个匹配', 'Next match')}
                      disabled={!matches.length}
                      onClick={() => jumpToMatch(matchCursor + 1)}
                    >
                      <ChevronDown size={15} />
                    </button>
                  </div>
                )}
              </div>
            )}
            <div class="row">
              <button
                class="icon-button"
                title={t('上一段', 'Previous')}
                disabled={!cursor}
                onClick={() => show(cursor - 1)}
              >
                <ArrowLeft size={16} />
              </button>
              <form
                class="ot-files-jump"
                onSubmit={(e) => {
                  e.preventDefault()
                  jumpToSegment(jumpInput)
                }}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  class="control"
                  aria-label={t('跳转到段落', 'Jump to segment')}
                  value={jumpInput}
                  disabled={doc.rows.length <= 1}
                  onInput={(e) => setJumpInput(e.currentTarget.value)}
                  onBlur={() => jumpToSegment(jumpInput)}
                />
                <small>/ {doc.rows.length}</small>
              </form>
              <button
                class="icon-button"
                title={t('下一段', 'Next')}
                disabled={cursor === doc.rows.length - 1}
                onClick={() => show(cursor + 1)}
              >
                <ArrowRight size={16} />
              </button>
            </div>
            {row.label && <small dir="ltr">{row.label}</small>}
            <p dir="auto">{row.source}</p>
            <textarea
              dir="auto"
              class="control"
              rows={4}
              disabled={busy}
              aria-label={t('校对译文', 'Edit translation')}
              value={values[cursor] || ''}
              onInput={(e) => {
                const copy = [...values]
                copy[cursor] = e.currentTarget.value
                setValues(copy)
              }}
            />
            <Tabs
              label={t('导出模式', 'Export mode')}
              value={mode}
              items={[
                ['dual', t('双语对照', 'Bilingual')],
                ['only', t('仅译文', 'Translation only')],
              ]}
              onSelect={display}
            />
            <button class="primary" disabled={!count || busy} onClick={exportFile}>
              <Download size={16} />
              {t('导出', 'Export')}
            </button>
          </>
        )}
        {!doc && (
          <p class="ot-note">
            {t(
              'PDF 和图片 OCR 请使用浏览器扩展版。',
              'Use the browser extension for PDF and image OCR.',
            )}
          </p>
        )}
      </section>
    </div>
  )
}
