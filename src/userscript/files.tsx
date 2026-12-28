import { useEffect, useRef, useState } from 'preact/hooks'
import { ArrowLeft, ArrowRight, Languages, Download, Upload } from 'lucide-preact'
import { bookDocument, type ArchiveKind } from '../documents/books'
import { markdownDocumentAsync } from '../documents/markdown'
import { decode, plainDocumentAsync } from '../documents/plain'
import {
  DEFAULT_BILINGUAL_OPTIONS,
  MAX_BYTES,
  type AssSecondaryScale,
  type BilingualExportOptions,
  type BilingualOrder,
  type DocumentModel,
  type EpubStylePreset,
  type LrcLayout,
  type Mode,
  toBlob,
} from '../documents/model'
import { startBatchTranslation, type BatchTranslationHandle } from '../documents/runner'
import { confirmProvider } from '../shared/messages'
import { releaseTranslators } from '../shared/native'
import { markerList } from '../shared/text-utils'
import { engine } from '../shared/catalog'
import { Pair, Tabs, download, useSession } from '../ui/common'

const archives = ['epub', 'xlsx', 'pptx', 'docx']
const types = [...archives, 'txt', 'md', 'markdown', 'srt', 'vtt', 'ass', 'ssa', 'lrc']

export function Files() {
  const { config, s, save, error, t } = useSession()
  const [doc, setDoc] = useState<DocumentModel>()
  const [name, setName] = useState('')
  const [mode, display] = useState<Mode>('dual')
  const [bilingual, setBilingual] = useState<Required<BilingualExportOptions>>(DEFAULT_BILINGUAL_OPTIONS)
  const [values, setValues] = useState<string[]>([])
  const [cursor, show] = useState(0)
  const [busy, working] = useState(false)
  const runner = useRef<BatchTranslationHandle | null>(null)
  const fileTask = useRef<AbortController | undefined>(undefined)
  const picker = useRef<HTMLInputElement>(null)
  const row = doc?.rows[cursor]
  const count = values.filter(Boolean).length
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  function cancelWork(flush = false) {
    fileTask.current?.abort()
    fileTask.current = undefined
    runner.current?.stop({ flush })
    runner.current = null
  }
  useEffect(() => () => cancelWork(false), [])
  useEffect(() => () => releaseTranslators(), [s.provider])
  useEffect(() => {
    cancelWork(false)
    working(false)
    setValues([])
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
      const dot = file.name.lastIndexOf('.')
      const ext = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase()
      if (!types.includes(ext) || !file.size) throw new Error('invalid')
      if (file.size > MAX_BYTES) throw new Error('large')
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (signal.aborted) return
      const model = archives.includes(ext)
        ? await bookDocument(bytes, ext as ArchiveKind, signal)
        : ext === 'md' || ext === 'markdown'
          ? await markdownDocumentAsync(decode(bytes), ext, signal)
          : await plainDocumentAsync(decode(bytes), ext, signal)
      if (signal.aborted) return
      setDoc(model)
      setName(file.name)
      setValues([])
      setBilingual(DEFAULT_BILINGUAL_OPTIONS)
      show(0)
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
  async function exportFile() {
    if (!doc) return
    await withFileTask(async (signal) => {
      if (doc.rows.some((r, i) => values[i] && markerList(r.source) !== markerList(values[i])))
        throw new Error('markers')
      const result = await doc.serialize(values, mode, s.target, signal, {
        bilingual: mode === 'dual' ? bilingual : undefined,
      })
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
            {mode === 'dual' && ['epub', 'srt', 'vtt', 'ass', 'ssa', 'lrc'].includes(ext) ? (
              <div class="ot-bilingual-presets" key="ot-bilingual-presets">
                <select
                  key="ot-bilingual-order"
                  class="control"
                  aria-label={t('双语顺序', 'Track order')}
                  value={bilingual.order}
                  disabled={busy}
                  onChange={(e) =>
                    setBilingual((prev) => ({
                      ...prev,
                      order: e.currentTarget.value as BilingualOrder,
                    }))
                  }
                >
                  <option value="source-first">{t('原文在前', 'Source first')}</option>
                  <option value="translation-first">{t('译文在前', 'Translation first')}</option>
                </select>
                {ext === 'epub' ? (
                  <select
                    key="ot-epub-style"
                    class="control"
                    aria-label={t('EPUB 译文样式', 'EPUB style preset')}
                    value={bilingual.epubStyle}
                    disabled={busy}
                    onChange={(e) =>
                      setBilingual((prev) => ({
                        ...prev,
                        epubStyle: e.currentTarget.value as EpubStylePreset,
                      }))
                    }
                  >
                    <option value="none">{t('样式：默认', 'Style: Default')}</option>
                    <option value="subtle">{t('样式：柔和', 'Style: Subtle')}</option>
                    <option value="accent">{t('样式：强调', 'Style: Accent')}</option>
                  </select>
                ) : null}
                {ext === 'lrc' ? (
                  <select
                    key="ot-lrc-layout"
                    class="control"
                    aria-label={t('LRC 歌词格式', 'LRC layout')}
                    value={bilingual.lrcLayout}
                    disabled={busy}
                    onChange={(e) =>
                      setBilingual((prev) => ({
                        ...prev,
                        lrcLayout: e.currentTarget.value as LrcLayout,
                      }))
                    }
                  >
                    <option value="inline">{t('单行（/）', 'Inline (/)')}</option>
                    <option value="dual-line">{t('双行同时间戳', 'Dual-line timestamps')}</option>
                  </select>
                ) : null}
                {ext === 'ass' || ext === 'ssa' ? (
                  <select
                    key="ot-ass-scale"
                    class="control"
                    aria-label={t('次轨字号缩放', 'Secondary scale')}
                    value={String(bilingual.assSecondaryScale)}
                    disabled={busy}
                    onChange={(e) =>
                      setBilingual((prev) => ({
                        ...prev,
                        assSecondaryScale: Number(e.currentTarget.value) as AssSecondaryScale,
                      }))
                    }
                  >
                    <option value="100">{t('次轨 100%', 'Secondary 100%')}</option>
                    <option value="85">{t('次轨 85%', 'Secondary 85%')}</option>
                    <option value="75">{t('次轨 75%', 'Secondary 75%')}</option>
                  </select>
                ) : null}
              </div>
            ) : null}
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
