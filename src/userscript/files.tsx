import { useEffect, useRef, useState } from 'preact/hooks'
import { ArrowLeft, ArrowRight, Languages, Download, Upload } from 'lucide-preact'
import { assDocument } from '../documents/ass'
import { bookDocument, type ArchiveKind } from '../documents/books'
import { markdownDocument } from '../documents/markdown'
import { decode, plainDocument } from '../documents/plain'
import { MAX_BYTES, type DocumentModel, type Mode, toBlob } from '../documents/model'
import { cancel, confirmProvider, newGroup, translate } from '../shared/messages'
import { releaseTranslators } from '../shared/native'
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
  const [busy, working] = useState(false)
  const token = useRef('')
  const fileTask = useRef<AbortController | undefined>(undefined)
  const picker = useRef<HTMLInputElement>(null)
  const row = doc?.rows[cursor]
  const count = values.filter(Boolean).length
  function cancelWork() {
    fileTask.current?.abort()
    fileTask.current = undefined
    if (token.current) cancel(token.current)
    token.current = ''
  }
  useEffect(() => cancelWork, [])
  useEffect(() => () => releaseTranslators(), [s.provider])
  useEffect(() => {
    cancelWork()
    working(false)
    setValues([])
  }, [s.source, s.target, s.provider, s.connectionId, s.enhance, s.tone])

  // A closed panel or a cancelled import must not update a later document
  // or finish an export in the background.
  async function withFileTask(task: (signal: AbortSignal) => Promise<void>) {
    if (busy || fileTask.current || token.current) return
    const controller = new AbortController()
    fileTask.current = controller
    working(true)
    try {
      await task(controller.signal)
    } catch (err) {
      if (!controller.signal.aborted) error(err)
    } finally {
      if (fileTask.current === controller) {
        fileTask.current = undefined
        working(false)
      }
    }
  }

  async function load(file?: File) {
    if (!file) return
    await withFileTask(async (signal) => {
      const dot = file.name.lastIndexOf('.')
      const ext = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase()
      if (!types.includes(ext) || !file.size) throw new Error('invalid')
      if (file.size > MAX_BYTES) throw new Error('large')
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (signal.aborted) return
      const model = archives.includes(ext)
        ? await bookDocument(bytes, ext as ArchiveKind, signal)
        : ext === 'md' || ext === 'markdown'
          ? markdownDocument(decode(bytes), ext)
          : ext === 'ass' || ext === 'ssa'
            ? assDocument(decode(bytes), ext)
            : plainDocument(decode(bytes), ext)
      if (signal.aborted) return
      setDoc(model)
      setName(file.name)
      setValues([])
      show(0)
    })
  }
  async function start() {
    if (!doc || busy || token.current || fileTask.current) return
    const id = (token.current = newGroup()),
      next = values.slice()
    let last = 0
    working(true)
    try {
      if (!config.approved) await confirmProvider(s)
      for (let i = 0; i < doc.rows.length; i++) {
        if (token.current !== id) return
        if (next[i]) continue
        const entry = doc.rows[i]
        const previous =
          i > 0 && doc.rows[i - 1].section === entry.section ? doc.rows[i - 1].source : undefined
        const result = await translate(s, entry.source, id, { previous })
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
  async function exportFile() {
    if (!doc) return
    await withFileTask(async (signal) => {
      if (doc.rows.some((r, i) => values[i] && markerList(r.source) !== markerList(values[i])))
        throw new Error('markers')
      const result = await doc.serialize(values, mode, s.target, signal)
      if (signal.aborted) return
      download(
        toBlob(result),
        name.replace(/\.[^.]+$/, '') +
          '.' +
          (mode === 'dual' ? 'bilingual' : s.target) +
          '.' +
          result.extension,
      )
    })
  }
  const stop = (
    <button
      class="secondary"
      onClick={() => {
        cancelWork()
        working(false)
      }}
    >
      {t('停止', 'Stop')}
    </button>
  )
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
        {!doc && busy && stop}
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
              {busy ? (
                stop
              ) : (
                <button class="primary" disabled={count === doc.rows.length} onClick={start}>
                  <Languages size={16} />
                  {count ? t('继续翻译', 'Continue') : t('翻译', 'Translate')}
                </button>
              )}
              <small>
                {engine(s.provider).name} · {count}/{doc.rows.length}
              </small>
            </div>
            <div class="row">
              <button
                class="icon-button"
                title={t('上一段', 'Previous')}
                disabled={!cursor}
                onClick={() => show(cursor - 1)}
              >
                <ArrowLeft size={16} />
              </button>
              <small>{row.label || cursor + 1 + ' / ' + doc.rows.length}</small>
              <button
                class="icon-button"
                title={t('下一段', 'Next')}
                disabled={cursor === doc.rows.length - 1}
                onClick={() => show(cursor + 1)}
              >
                <ArrowRight size={16} />
              </button>
            </div>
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
