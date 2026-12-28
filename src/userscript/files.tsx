import { useEffect, useRef, useState } from 'preact/hooks'
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Download,
  FileText,
  FileUp,
  Languages,
  RotateCcw,
  Upload,
  X,
} from 'lucide-preact'
import { bookDocument, type ArchiveKind } from '../documents/books'
import { markdownDocumentAsync } from '../documents/markdown'
import { decode, plainDocumentAsync } from '../documents/plain'
import {
  asText,
  htmlExport,
  MAX_BYTES,
  toBlob,
  type DocumentModel,
  type Mode,
  type Row,
} from '../documents/model'
import { startBatchTranslation, type BatchTranslationHandle } from '../documents/runner'
import { confirmProvider } from '../shared/messages'
import { releaseTranslators } from '../shared/native'
import { markerList } from '../shared/text-utils'
import { Pair, ServicePicker, Tabs, download, useSession } from '../ui/common'

const archives = ['epub', 'xlsx', 'pptx', 'docx']
const types = [...archives, 'txt', 'md', 'markdown', 'srt', 'vtt', 'ass', 'ssa', 'lrc']
const sample =
  '1\n00:00:01,000 --> 00:00:03,500\nHave you ever watched a city wake up?\n\n2\n00:00:04,000 --> 00:00:07,200\nThe first tram glides through quiet streets.\n\n3\n00:00:08,000 --> 00:00:10,000\nThen the baker opens the door.\n'

type ExportFormat = 'original' | 'txt' | 'html'

function displayText(row: Row, value: string) {
  return row.display?.(value) ?? value
}

export function Files() {
  const { config, s, save, toast, error, t } = useSession()
  const [doc, setDoc] = useState<DocumentModel>()
  const [name, setName] = useState('')
  const [mode, display] = useState<Mode>('dual')
  const [exportAs, setExportAs] = useState<ExportFormat>('original')
  const [values, setValues] = useState<string[]>([])
  const [cursor, show] = useState(0)
  const [busy, working] = useState(false)
  const [dragging, setDragging] = useState(false)
  const runner = useRef<BatchTranslationHandle | null>(null)
  const fileTask = useRef<AbortController | undefined>(undefined)
  const picker = useRef<HTMLInputElement>(null)
  const configKey = useRef([s.source, s.target, s.provider, s.connectionId, s.enhance, s.tone])
  const row = doc?.rows[cursor]
  const count = values.filter(Boolean).length
  const dot = name.lastIndexOf('.')
  const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase()

  function cancelWork(flush = false) {
    fileTask.current?.abort()
    fileTask.current = undefined
    runner.current?.stop({ flush })
    runner.current = null
  }
  function clearTranslations() {
    cancelWork(false)
    working(false)
    setValues([])
  }
  function closeFile() {
    cancelWork(false)
    working(false)
    doc?.dispose?.()
    setDoc(undefined)
    setName('')
    setValues([])
    show(0)
    setExportAs('original')
  }
  useEffect(() => () => cancelWork(false), [])
  useEffect(() => () => releaseTranslators(), [s.provider])
  useEffect(() => {
    const prev = configKey.current
    const next = [s.source, s.target, s.provider, s.connectionId, s.enhance, s.tone]
    configKey.current = next
    if (prev.every((value, i) => value === next[i])) return
    cancelWork(false)
    working(false)
    if (!doc || count === 0) {
      setValues([])
      return
    }
    const languageChanged = prev[0] !== s.source || prev[1] !== s.target
    const message = languageChanged
      ? t(
          '翻译语言已更改，是否清空当前译文和校对内容？',
          'Translation languages changed. Clear current translations and edits?',
        )
      : t(
          '翻译服务或设置已更改，是否清空当前译文和校对内容？',
          'Translation service or settings changed. Clear current translations and edits?',
        )
    if (confirm(message)) setValues([])
  }, [s.source, s.target, s.provider, s.connectionId, s.enhance, s.tone])

  // A closed panel or a cancelled import must not update a later document
  // or finish an export in the background.
  async function withFileTask(task: (signal: AbortSignal) => Promise<void>) {
    if (busy || fileTask.current || runner.current) return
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
      const fileDot = file.name.lastIndexOf('.')
      const fileExt = fileDot < 0 ? '' : file.name.slice(fileDot + 1).toLowerCase()
      if (!types.includes(fileExt) || !file.size) throw new Error('invalid')
      if (file.size > MAX_BYTES) throw new Error('large')
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (signal.aborted) return
      const model = archives.includes(fileExt)
        ? await bookDocument(bytes, fileExt as ArchiveKind, signal)
        : fileExt === 'md' || fileExt === 'markdown'
          ? await markdownDocumentAsync(decode(bytes), fileExt, signal)
          : await plainDocumentAsync(decode(bytes), fileExt, signal)
      if (signal.aborted) return
      setDoc(model)
      setName(file.name)
      setValues([])
      show(0)
      setExportAs('original')
    })
  }
  async function start() {
    if (!doc || busy || runner.current || fileTask.current) return
    working(true)
    const handle = startBatchTranslation({
      settings: s,
      rows: doc.rows,
      initialValues: values,
      concurrency: 1,
      throttleMs: 150,
      nonFatalErrors: [],
      prepare: config.approved
        ? undefined
        : async () => {
            await confirmProvider(s)
          },
      onCommit: (snapshot) => {
        setValues(snapshot.values)
      },
      onFatal: (err) => {
        error(err)
      },
    })
    runner.current = handle
    try {
      await handle.promise
    } finally {
      if (runner.current === handle) {
        runner.current = null
        working(false)
      }
    }
  }
  async function copyText(text: string, successMessage: string) {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      toast(successMessage)
    } catch {
      toast(t('复制失败，请手动选中复制。', 'Copy failed. Select the text to copy manually.'), true)
    }
  }
  async function exportFile() {
    if (!doc) return
    await withFileTask(async (signal) => {
      if (
        exportAs === 'original' &&
        doc.rows.some((r, i) => values[i] && markerList(r.source) !== markerList(values[i]))
      )
        throw new Error('markers')
      const result =
        exportAs === 'html'
          ? htmlExport(name, doc.rows, values, mode, s.target)
          : exportAs === 'txt'
            ? asText(doc.rows, values, mode)
            : await doc.serialize(values, mode, s.target, signal)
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
      type="button"
      class="secondary"
      onClick={() => {
        cancelWork(true)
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
        <ServicePicker disabled={busy} />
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
        {!doc ? (
          <>
            <button
              type="button"
              class={'dropzone' + (dragging ? ' dragging' : '')}
              disabled={busy}
              onClick={() => picker.current?.click()}
              onDragEnter={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (!busy) setDragging(true)
              }}
              onDragOver={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (!busy) setDragging(true)
              }}
              onDragLeave={(e) => {
                e.stopPropagation()
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
              }}
              onDrop={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setDragging(false)
                if (busy) return
                const item = e.dataTransfer?.files?.[0]
                if (item) void load(item)
              }}
            >
              <span class="upload-symbol">
                <FileUp size={28} />
              </span>
              <strong>{t('拖放文件到这里', 'Drop a file here')}</strong>
              <small>DOCX · PPTX · XLSX · EPUB · TXT · MD · SRT · VTT · ASS · SSA · LRC</small>
              <span class="choose-file">
                <Upload size={16} />
                {t('选择文件', 'Choose file')}
              </span>
            </button>
            {busy ? stop : null}
            <Pair
              disabled={busy}
              source={s.source}
              target={s.target}
              onChange={(source, target) => save({ source, target }).catch(error)}
            />
            <div class="foot-row ot-files-foot">
              <p class="ot-note">
                {t(
                  'PDF 和图片 OCR 请使用浏览器扩展版。',
                  'Use the browser extension for PDF and image OCR.',
                )}
              </p>
              <button
                type="button"
                class="link"
                disabled={busy}
                onClick={() =>
                  void load(new File([sample], 'morning.srt', { type: 'application/x-subrip' }))
                }
              >
                {t('打开字幕示例', 'Try a subtitle sample')}
                <ArrowRight size={14} />
              </button>
            </div>
          </>
        ) : row ? (
          <>
            <div class="row ot-files-header">
              <div class="filename">
                <FileText size={18} />
                <strong title={name}>{name}</strong>
              </div>
              <button
                type="button"
                class="icon-button"
                title={t('关闭文件', 'Close file')}
                aria-label={t('关闭文件', 'Close file')}
                onClick={closeFile}
              >
                <X size={18} />
              </button>
            </div>
            <Pair
              disabled={busy}
              source={s.source}
              target={s.target}
              onChange={(source, target) => save({ source, target }).catch(error)}
            />
            <div class="row ot-files-run">
              <div class="button-group">
                {busy ? (
                  stop
                ) : (
                  <button
                    type="button"
                    class="primary"
                    disabled={count === doc.rows.length}
                    onClick={start}
                  >
                    <Languages size={16} />
                    {count ? t('继续翻译', 'Continue') : t('翻译', 'Translate')}
                  </button>
                )}
                {count > 0 ? (
                  <button type="button" class="secondary" disabled={busy} onClick={clearTranslations}>
                    <RotateCcw size={15} />
                    {t('清空译文', 'Clear translations')}
                  </button>
                ) : null}
              </div>
            </div>
            <div class="row ot-files-progress">
              <progress max={doc.rows.length} value={count} />
              <small>
                {count}/{doc.rows.length}
              </small>
            </div>
            <div class="row ot-files-segment">
              <div class="actions">
                <button
                  type="button"
                  class="icon-button"
                  title={t('上一段', 'Previous')}
                  aria-label={t('上一段', 'Previous')}
                  disabled={!cursor}
                  onClick={() => show(cursor - 1)}
                >
                  <ArrowLeft size={16} />
                </button>
                <small>{row.label || cursor + 1 + ' / ' + doc.rows.length}</small>
                <button
                  type="button"
                  class="icon-button"
                  title={t('下一段', 'Next')}
                  aria-label={t('下一段', 'Next')}
                  disabled={cursor === doc.rows.length - 1}
                  onClick={() => show(cursor + 1)}
                >
                  <ArrowRight size={16} />
                </button>
              </div>
              <div class="actions">
                <button
                  type="button"
                  class="secondary ot-copy-btn"
                  title={values[cursor] ? t('复制译文', 'Copy translation') : t('复制原文', 'Copy text')}
                  onClick={() =>
                    void copyText(
                      values[cursor] ? displayText(row, values[cursor]) : displayText(row, row.source),
                      values[cursor]
                        ? t('译文已复制', 'Translation copied')
                        : t('原文已复制', 'Text copied'),
                    )
                  }
                >
                  <Copy size={14} />
                  {t('复制本段', 'Copy')}
                </button>
                <button
                  type="button"
                  class="secondary ot-copy-btn"
                  title={t('复制全文', 'Copy document')}
                  onClick={() =>
                    void copyText(
                      asText(doc.rows, values, mode).content as string,
                      t('全文已复制', 'Document copied'),
                    )
                  }
                >
                  <Copy size={14} />
                  {t('复制全文', 'Copy all')}
                </button>
              </div>
            </div>
            <p dir="auto">{displayText(row, row.source)}</p>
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
            <div class="row ot-files-export">
              <Tabs
                label={t('导出模式', 'Export mode')}
                value={mode}
                items={[
                  ['dual', t('双语对照', 'Bilingual')],
                  ['only', t('仅译文', 'Translation only')],
                ]}
                onSelect={display}
              />
              <div class="button-group">
                <select
                  class="control"
                  aria-label={t('导出格式', 'Export format')}
                  value={exportAs}
                  disabled={busy}
                  onChange={(e) => setExportAs(e.currentTarget.value as ExportFormat)}
                >
                  <option value="original">{ext ? ext.toUpperCase() : 'TXT'}</option>
                  {ext !== 'txt' ? <option value="txt">TXT</option> : null}
                  <option value="html">HTML</option>
                </select>
                <button type="button" class="primary" disabled={!count || busy} onClick={exportFile}>
                  <Download size={16} />
                  {t('导出', 'Export')}
                </button>
              </div>
            </div>
          </>
        ) : null}
      </section>
    </div>
  )
}
