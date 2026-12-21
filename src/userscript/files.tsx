import { useEffect, useRef, useState } from 'preact/hooks'
import { ArrowLeft, ArrowRight, Languages, Download, Upload } from 'lucide-preact'
import { bookDocument, type ArchiveKind } from '../documents/books'
import { decode, plainDocument } from '../documents/plain'
import { MAX_BYTES, type DocumentModel, type Mode, toBlob } from '../documents/model'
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
  const [busy, working] = useState(false)
  const token = useRef('')
  const picker = useRef<HTMLInputElement>(null)
  const row = doc?.rows[cursor]
  const count = values.filter(Boolean).length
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
  async function load(file?: File) {
    if (!file) return
    try {
      const ext = file.name.split('.').at(-1)!.toLowerCase()
      if (!types.includes(ext) || !file.size) throw new Error('invalid')
      if (file.size > MAX_BYTES) throw new Error('large')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const model = archives.includes(ext)
        ? await bookDocument(bytes, ext as ArchiveKind)
        : plainDocument(decode(bytes), ext)
      setDoc(model)
      setName(file.name)
      setValues([])
      show(0)
    } catch (err) {
      error(err)
    }
  }
  async function start() {
    if (!doc || busy) return
    const id = (token.current = newGroup()),
      next = values.slice()
    let last = 0,
      prior = -2
    working(true)
    try {
      if (!config.approved) await confirmProvider(s)
      for (let i = 0; i < doc.rows.length; i++) {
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
  async function exportFile() {
    if (!doc) return
    try {
      if (doc.rows.some((r, i) => values[i] && markerList(r.source) !== markerList(values[i])))
        throw new Error('markers')
      const result = await doc.serialize(values, mode, s.target)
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
