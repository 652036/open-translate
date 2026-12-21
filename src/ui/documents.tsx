import { useEffect, useRef, useState } from 'preact/hooks'
import {
  FileUp,
  Check,
  Pencil,
  FileText,
  BookOpen,
  Subtitles,
  Image,
  Upload,
  LoaderCircle,
  Download,
  Printer,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Square,
  ScanLine,
  Languages,
  X,
  ShieldCheck,
  ArrowRight,
  RefreshCw,
} from 'lucide-preact'
import { rpc, type Handoff } from '../shared/messages'
import { explain, codeOf } from '../shared/errors'
import { accepted, fileType, parseFile, transferredFile } from '../documents'
import {
  type DocumentModel,
  type Mode,
  asText,
  displayRow,
  htmlExport,
  toBlob,
} from '../documents/model'
import { useDocumentWorkbench } from '../documents/workbench'
import { ocrLanguages, type OCRLanguage, overlayImage } from '../documents/vision'
import { download, Pair, Processing, ServicePicker, Tabs, useSession } from './common'
import { MarkerEditorHints, UndoBanner } from './workbench-ui'
const sample =
  '1\n00:00:01,000 --> 00:00:03,500\nHave you ever watched a city wake up?\n\n2\n00:00:04,000 --> 00:00:07,200\nThe first tram glides through quiet streets.\n\n3\n00:00:08,000 --> 00:00:10,000\nThen the baker opens the door.\n'

function Preview({
  model,
  page,
  values,
  name,
}: {
  model: DocumentModel
  page: number
  values: string[]
  name: string
}) {
  const { t, error } = useSession()
  const [image, setImage] = useState('')
  const [view, setView] = useState<'source' | 'translated'>('source')
  const [overlay, setOverlay] = useState('')
  const hasBoxes = model.rows.some((r, i) => r.box && (r.section ?? 1) === page && values[i])
  useEffect(() => {
    let active = true
    setImage('')
    setOverlay('')
    setView('source')
    model
      .image?.(page)
      .then((data) => {
        if (active) setImage(data)
      })
      .catch(() => {
        if (active) error('invalid')
      })
    return () => {
      active = false
    }
  }, [model, page])
  useEffect(() => {
    let active = true
    if (image && view === 'translated' && hasBoxes) {
      const translated = values.map((text, i) => ((model.rows[i].section ?? 1) === page ? text : ''))
      overlayImage(image, model.rows, translated, !!model.layoutPdf)
        .then((data) => {
          if (active) setOverlay(data)
        })
        .catch(error)
    }
    return () => {
      active = false
    }
  }, [view, image, values, hasBoxes])
  return (
    <div class="preview">
      {hasBoxes && (
        <div class="row">
          <Tabs
            value={view}
            label={t('图片预览', 'Image preview')}
            items={[
              ['source', t('原图', 'Original')],
              ['translated', t('译图', 'Overlay')],
            ]}
            onSelect={setView}
          />
          {view === 'translated' && overlay && (
            <a href={overlay} download={name + '-' + page + '.png'} class="link">
              <Download size={15} /> PNG
            </a>
          )}
        </div>
      )}
      {image ? (
        <img
          alt={t('原文件预览', 'File preview')}
          src={view === 'translated' && hasBoxes ? overlay || image : image}
        />
      ) : (
        <LoaderCircle size={21} class="spin" />
      )}
    </div>
  )
}

export function Documents({
  token,
  images,
  active,
}: {
  token?: string
  images: boolean
  active: boolean
}) {
  const { s, t, error, save, reload, config, toast } = useSession()
  const [file, fileSet] = useState<File>()
  const [model, setModel] = useState<DocumentModel>()
  const [transfer, receive] = useState<Handoff>()
  const [ocr, changeOCR] = useState<OCRLanguage>('eng')
  const [force, forceOCR] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'parse' | 'export'>('idle')
  const [progress, setProgress] = useState(0)
  const [mode, setMode] = useState<Mode>('dual')
  const [exportAs, selectExport] = useState('original')
  const [dragging, drag] = useState(false)
  const [printing, print] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const parsing = useRef<AbortController>(null)
  const wb = useDocumentWorkbench({
    model,
    s,
    approved: config.approved,
    pageSize: 24,
    externalBusy: phase !== 'idle',
    reload,
    onSavePair: (source, target) => void save({ source, target }).catch(error),
    onComplete: () => toast(t('翻译完成，可以导出了。', 'Translation complete. Ready to export.')),
    onError: error,
  })
  const { rows, visible, pages, page, go, values, errors, done, busy } = wb
  const ext = file ? fileType(file.name) : ''
  const base = file?.name.replace(/\.[^.]+$/, '') ?? 'document'
  const formatted = [
    'docx',
    'pptx',
    'xlsx',
    'epub',
    'vtt',
    'srt',
    'ass',
    'ssa',
    'lrc',
    'md',
    'markdown',
    'txt',
  ].includes(ext)

  function stop() {
    parsing.current?.abort()
    wb.stop()
    setPhase('idle')
  }
  function close() {
    if (!wb.confirmClose()) return
    parsing.current?.abort()
    setPhase('idle')
    fileSet(undefined)
    setModel(undefined)
    receive(undefined)
  }
  useEffect(() => () => model?.dispose?.(), [model])
  useEffect(
    () => () => {
      parsing.current?.abort()
    },
    [],
  )
  useEffect(() => {
    if (!token) return
    rpc('consume', token)
      .then((item) => {
        if (!item) throw new Error('invalid')
        if (item.data) void load(item)
        else receive(item)
        history.replaceState(null, '', '#documents')
      })
      .catch(error)
  }, [token])
  useEffect(() => {
    if (!active) return
    const paste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'))
      if (!busy && !model && item) {
        e.preventDefault()
        void load(item)
      }
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [active, busy, model])
  useEffect(() => {
    if (!printing) return
    const before = window.setTimeout(() => {
      window.print()
      print(false)
    }, 100)
    return () => clearTimeout(before)
  }, [printing])
  async function load(source: File | Handoff) {
    parsing.current?.abort()
    wb.stop()
    wb.setFailure('')
    setModel(undefined)
    fileSet(undefined)
    setPhase('parse')
    setProgress(0)
    const controller = new AbortController()
    parsing.current = controller
    try {
      const file = source instanceof File ? source : await transferredFile(source)
      if (controller.signal.aborted) return
      fileSet(file)
      receive(undefined)
      const parsed = await parseFile(
        file,
        ocr,
        (p) => {
          if (!controller.signal.aborted) setProgress(p)
        },
        controller.signal,
        force,
      )
      if (controller.signal.aborted) {
        parsed.dispose?.()
        return
      }
      setModel(parsed)
      selectExport(parsed.layoutPdf ? 'layout' : 'original')
    } catch (e) {
      if (!controller.signal.aborted)
        wb.setFailure(explain(codeOf(e) === 'failed' ? 'invalid' : e, s.locale))
    } finally {
      if (!controller.signal.aborted) setPhase('idle')
    }
  }

  async function exportFile() {
    if (!file || !model || busy) return
    if (!wb.validateExport()) return
    const filename = base + '.' + (mode === 'dual' ? 'bilingual' : s.target)
    if ((exportAs === 'layout' || exportAs === 'raster') && model.layoutPdf) {
      const controller = new AbortController()
      parsing.current = controller
      const { signal } = controller
      setPhase('export')
      setProgress(0)
      try {
        const output = await model.layoutPdf(
          values,
          mode,
          (p) => {
            if (!signal.aborted) setProgress(p)
          },
          signal,
          exportAs === 'layout',
        )
        if (!signal.aborted) download(toBlob(output), filename + '.pdf')
      } catch (e) {
        if (!signal.aborted) error(e)
      } finally {
        if (!signal.aborted) setPhase('idle')
      }
      return
    }
    try {
      if (exportAs === 'print') {
        print(true)
        return
      }
      const output =
        exportAs === 'html'
          ? htmlExport(file.name, rows, values, mode, s.target)
          : exportAs === 'txt'
            ? asText(rows, values, mode)
            : model.serialize(values, mode, s.target)
      download(toBlob(output), filename + '.' + output.extension)
    } catch (e) {
      error(e)
    }
  }
  const ocrControls = (
    <div class="form-grid">
      <label class="field">
        {t('图片与扫描件的识别语言', 'OCR language')}
        <select
          class="control"
          value={ocr}
          onChange={(e) => changeOCR(e.currentTarget.value as OCRLanguage)}
        >
          {Object.entries(ocrLanguages).map(([key, lang]) => (
            <option value={key} key={key}>
              {lang}
            </option>
          ))}
        </select>
      </label>
      {(!model || ext === 'pdf') && (
        <label class="field">
          {t('PDF 文字提取', 'PDF text extraction')}
          <select
            class="control"
            value={force ? 'force' : 'auto'}
            onChange={(e) => forceOCR(e.currentTarget.value === 'force')}
          >
            <option value="auto">
              {t('优先文字层，空白页使用 OCR', 'Prefer text, OCR empty pages')}
            </option>
            <option value="force">{t('所有页面使用 OCR', 'OCR every page')}</option>
          </select>
        </label>
      )}
    </div>
  )
  const retryOCR = () => {
    if (!file || busy) return
    if (
      done &&
      !confirm(
        t(
          '重新识别会清空当前译文和校对内容，继续吗？',
          'Running OCR again clears translations and manual edits. Continue?',
        ),
      )
    )
      return
    void load(file)
  }
  const retryButton = (
    <button class="secondary" disabled={busy} onClick={retryOCR}>
      <RefreshCw size={15} />
      {t('重新识别', 'Run OCR again')}
    </button>
  )
  const formats = [
    [FileText, t('办公文档', 'Documents'), 'PDF · DOCX · PPTX · XLSX'],
    [BookOpen, t('电子书与文本', 'E-books & text'), 'EPUB · TXT · Markdown'],
    [Subtitles, t('字幕与歌词', 'Captions & lyrics'), 'SRT · VTT · ASS · LRC'],
    [Image, t('图片', 'Images'), 'PNG · JPG · WebP · BMP'],
  ] as const
  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('文件翻译', 'File translation')}</h1>
          <p>
            {t(
              '在本机提取文字，预览后再选择翻译。',
              'Extract text locally. Review it before translating.',
            )}
          </p>
        </div>
        <ServicePicker disabled={busy} />
      </div>
      <input
        ref={picker}
        type="file"
        hidden
        accept={images ? '.png,.jpg,.jpeg,.webp,.bmp' : accepted}
        onChange={(e) => {
          const item = e.currentTarget.files?.[0]
          if (item) void load(item)
          e.currentTarget.value = ''
        }}
      />
      {!model && phase !== 'parse' && (
        <section class="card stack">
          {transfer?.url ? (
            <section class="callout">
              <ShieldCheck size={21} />
              <div>
                <b>
                  {t('在线文件', 'Remote file')} · {new URL(transfer.url).hostname}
                </b>
                <p>
                  {t(
                    '允许访问原文件地址后，将在本机解析。需要登录或不允许跨域时，请先把文件保存到本机。',
                    'Allow access to load the original for local processing. For protected files, save a local copy first.',
                  )}
                </p>
                <div class="button-group">
                  <button class="primary" onClick={() => load(transfer)}>
                    {t('读取文件', 'Load file')}
                  </button>
                  <button class="secondary" onClick={() => receive(undefined)}>
                    {t('取消', 'Cancel')}
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <button
              class={'dropzone' + (dragging ? ' dragging' : '')}
              onClick={() => picker.current?.click()}
              onDragOver={(e) => {
                e.preventDefault()
                drag(true)
              }}
              onDragLeave={() => drag(false)}
              onDrop={(e) => {
                e.preventDefault()
                drag(false)
                const item = e.dataTransfer?.files[0]
                if (item) void load(item)
              }}
            >
              <span class="upload-symbol">{images ? <ScanLine size={32} /> : <FileUp size={34} />}</span>
              <strong>
                {images
                  ? t('拖放或粘贴图片', 'Drop or paste an image')
                  : t('拖放文件到这里', 'Drop a file here')}
              </strong>
              <small>
                {t(
                  '单个文件最大 40 MB，也可粘贴截图',
                  'Up to 40 MB per file. Pasting screenshots works too.',
                )}
              </small>
              <span class="choose-file">
                <Upload size={16} />
                {t('选择文件', 'Choose file')}
              </span>
            </button>
          )}
          {ocrControls}
          <div class="formats">
            {formats.map(([Icon, title, hint]) => (
              <div key={hint}>
                <Icon size={19} />
                <div>
                  {title}
                  <small>{hint}</small>
                </div>
              </div>
            ))}
          </div>
          <div class="foot-row">
            <small>
              {t(
                '文件在本机解析。仅翻译时会处理文字。',
                'Parsing is local. Translation runs only when requested.',
              )}
            </small>
            <button class="link" onClick={() => load(new File([sample], 'morning.srt'))}>
              {t('打开字幕示例', 'Try a subtitle sample')}
              <ArrowRight size={14} />
            </button>
          </div>
        </section>
      )}
      {phase === 'parse' && (
        <div class="card empty">
          <LoaderCircle size={28} class="spin" />
          <b>{t('正在本机解析…', 'Processing on device…')}</b>
          <p>{file?.name}</p>
          <progress value={progress || undefined} max={1} />
          <button class="secondary" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
        </div>
      )}
      {wb.failure && (
        <div role="alert" class="warning">
          {wb.failure}
          {!model && file && ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext) && (
            <div class="button-group">
              {retryButton}
              <button class="link" onClick={close}>
                {t('移除文件', 'Remove file')}
              </button>
            </div>
          )}
        </div>
      )}
      {model && (
        <div class="doc-work">
          <section class="card stack">
            <div class="row">
              <div class="filename">
                <FileText size={20} />
                <b title={file?.name}>{file?.name}</b>
              </div>
              <button class="icon-button" title={t('关闭文件', 'Close file')} onClick={close}>
                <X size={18} />
              </button>
            </div>
            {model.image && (
              <details class="ocr-panel">
                <summary>
                  {t('识别设置', 'OCR settings')} · {ocrLanguages[ocr]}
                </summary>
                {ocrControls}
                {retryButton}
              </details>
            )}
            <div class="row doc-run">
              <Pair
                source={s.source}
                target={s.target}
                onChange={(source, target) => wb.changePair(source, target)}
                disabled={busy}
              />
              <div class="button-group">
                {wb.translating || phase === 'export' ? (
                  <button class="secondary" onClick={stop}>
                    <Square size={15} />
                    {t('停止', 'Stop')}
                  </button>
                ) : (
                  <>
                    {pages > 1 && (
                      <button
                        class="secondary"
                        disabled={busy || visible.every(({ i }) => values[i])}
                        onClick={() => wb.start(true)}
                      >
                        {t('翻译本页', 'This page')}
                      </button>
                    )}
                    {wb.failedCount > 0 && (
                      <button class="secondary" disabled={busy} onClick={() => wb.retryFailed()}>
                        <RefreshCw size={15} />
                        {t('重试失败项', 'Retry failed')} ({wb.failedCount})
                      </button>
                    )}
                    {done > 0 && (
                      <button class="secondary" disabled={busy} onClick={() => wb.clearAll()}>
                        <RotateCcw size={16} />
                        {t('清空译文', 'Clear translations')}
                      </button>
                    )}
                    {done < rows.length && (
                      <button class="primary" disabled={busy} onClick={() => wb.start()}>
                        <Languages size={17} />
                        {done ? t('继续翻译', 'Resume') : t('翻译全文', 'Translate all')}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            <UndoBanner snapshot={wb.undoSnapshot} onUndo={wb.undo} onDismiss={wb.dismissUndo} />
            <div class="row">
              <small>
                <Processing provider={s.provider} />
              </small>
              <small>
                {done} / {rows.length} {t('段', 'segments')}
              </small>
            </div>
            <progress max={rows.length} value={done} />
          </section>
          <div class="row doc-nav">
            <Tabs
              label={t('导出模式', 'Export mode')}
              value={mode}
              onSelect={(mode) => {
                if (phase !== 'export' && wb.editing === undefined) setMode(mode)
              }}
              items={[
                ['dual', t('双语对照', 'Bilingual')],
                ['only', t('仅译文', 'Translation')],
              ]}
            />
            <div class="actions">
              <button
                class="icon-button"
                disabled={page === 1 || wb.editing !== undefined}
                title={t('上一页', 'Previous')}
                onClick={() => go(page - 1)}
              >
                <ChevronLeft size={17} />
              </button>
              <span>
                {page} / {pages}
              </span>
              <button
                class="icon-button"
                title={t('下一页', 'Next')}
                disabled={page === pages || wb.editing !== undefined}
                onClick={() => go(page + 1)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          </div>
          <div class={'card doc-view' + (model.image ? ' split-view' : '')}>
            {model.image && <Preview model={model} page={page} values={values} name={base} />}
            <div class="extracted">
              {!visible.length && (
                <div class="empty">{t('本页没有可翻译文字。', 'No text on this page.')}</div>
              )}
              {visible.map(({ r, i }) => (
                <div class="doc-row" key={i}>
                  <div class="row">
                    <small>
                      {r.section && !model.image ? t('章节 ', 'Section ') + r.section + '  ·  ' : ''}#
                      {i + 1}
                      {r.label && (
                        <span class="timecode" dir="ltr">
                          {r.label}
                        </span>
                      )}
                    </small>
                    <div class="actions">
                      {wb.editing !== i && (
                        <>
                          <button
                            class="icon-button"
                            title={
                              errors[i] && !values[i]
                                ? t('重试此段', 'Retry segment')
                                : t('重译此段', 'Re-translate segment')
                            }
                            aria-label={
                              errors[i] && !values[i]
                                ? t('重试此段', 'Retry segment')
                                : t('重译此段', 'Re-translate segment')
                            }
                            disabled={busy}
                            onClick={() => wb.retranslateRow(i)}
                          >
                            <RefreshCw size={14} />
                          </button>
                          <button
                            class="icon-button"
                            title={t('清空此段译文', 'Clear segment')}
                            aria-label={t('清空此段译文', 'Clear segment')}
                            disabled={busy || (!values[i] && !errors[i])}
                            onClick={() => wb.clearRow(i)}
                          >
                            <RotateCcw size={14} />
                          </button>
                          <button
                            class="icon-button"
                            title={t('校对译文', 'Edit translation')}
                            aria-label={t('校对译文', 'Edit translation')}
                            disabled={busy}
                            onClick={() => wb.beginEdit(i)}
                          >
                            <Pencil size={15} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {(mode === 'dual' || !values[i] || wb.editing === i) && (
                    <p dir="auto">{displayRow(r, r.source)}</p>
                  )}
                  {wb.editing === i ? (
                    <div class="doc-edit">
                      <textarea
                        autoFocus
                        aria-label={t('校对译文', 'Edit translation')}
                        class="control"
                        dir="auto"
                        value={wb.draft}
                        rows={Math.min(8, Math.max(2, Math.ceil(wb.draft.length / 45)))}
                        maxLength={50000}
                        onInput={(e) => wb.setDraft(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') wb.cancelEdit()
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault()
                            wb.saveEdit(i)
                          }
                        }}
                      />
                      <MarkerEditorHints row={r} draft={wb.draft} />
                      <div class="button-group">
                        <button class="secondary" onClick={wb.cancelEdit}>
                          {t('取消', 'Cancel')}
                        </button>
                        <button
                          class="primary"
                          disabled={!wb.draft.trim()}
                          onClick={() => wb.saveEdit(i)}
                        >
                          <Check size={15} />
                          {t('保存校对', 'Apply edit')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {values[i] && (
                        <p dir="auto" lang={s.target} class="translated">
                          {displayRow(r, values[i])}
                        </p>
                      )}
                      {errors[i] && <small class="warning">{errors[i]}</small>}
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
          <section class="card foot-row doc-export">
            <small>
              {phase === 'export'
                ? t('正在本机生成 PDF', 'Creating PDF locally') +
                  ' · ' +
                  Math.round(progress * 100) +
                  '%'
                : exportAs === 'layout'
                  ? t(
                      '保留版面并添加可检索文字。未译处保留原文，请复核识别结果。',
                      'Includes searchable text. Check OCR results and untranslated regions.',
                    )
                  : exportAs === 'raster'
                    ? t(
                        '仅保留页面图像，未译处保留原文。',
                        'Image only. Untranslated regions stay intact.',
                      )
                    : done < rows.length
                      ? t(
                          '未翻译的部分将保留原文。',
                          'Untranslated text stays in the original language.',
                        )
                      : t(
                          '导出会生成新文件，原文件保持不变。',
                          'Export creates a new file and keeps your original.',
                        )}
            </small>
            <div class="button-group">
              <select
                class="control"
                aria-label={t('导出格式', 'Export format')}
                value={exportAs}
                disabled={busy}
                onChange={(e) => selectExport(e.currentTarget.value)}
              >
                {model.layoutPdf && <option value="layout">{t('可检索 PDF', 'Searchable PDF')}</option>}
                {model.layoutPdf && <option value="raster">{t('图像 PDF', 'Image PDF')}</option>}
                <option value="original">{formatted ? ext.toUpperCase() : 'TXT'}</option>
                {formatted && ext !== 'txt' && <option value="txt">TXT</option>}
                <option value="html">HTML</option>
                <option value="print">{t('打印 / PDF', 'Print / PDF')}</option>
              </select>
              {phase === 'export' ? (
                <button class="secondary" onClick={stop}>
                  <Square size={15} />
                  {t('取消', 'Cancel')}
                </button>
              ) : (
                <button class="primary" disabled={!done || busy} onClick={exportFile}>
                  {exportAs === 'print' ? <Printer size={16} /> : <Download size={16} />}
                  {t('导出', 'Export')}
                </button>
              )}
            </div>
          </section>
        </div>
      )}
      {printing && (
        <section class="print-only">
          <h1>{file?.name}</h1>
          {rows.map((r, i) => (
            <section key={i}>
              {r.label && <small dir="ltr">{r.label}</small>}
              {(mode === 'dual' || !values[i]) && <p dir="auto">{displayRow(r, r.source)}</p>}
              {values[i] && <p dir="auto">{displayRow(r, values[i])}</p>}
            </section>
          ))}
        </section>
      )}
    </>
  )
}
