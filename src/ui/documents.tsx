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
  Search,
  ChevronUp,
  ChevronDown,
} from 'lucide-preact'
import { confirmProvider, newGroup, cancel, rpc, translate, type Handoff } from '../shared/messages'
import { markerList } from '../shared/text'
import { explain, codeOf } from '../shared/errors'
import { accepted, fileType, parseFile, transferredFile } from '../documents'
import { type DocumentModel, type Mode, type Row, asText, htmlExport, toBlob } from '../documents/model'
import { parseAllowedRange, parsePageRange } from '../documents/range'
import { ocrLanguages, type OCRLanguage, overlayImage } from '../documents/vision'
import { download, Pair, Processing, ServicePicker, Tabs, useSession } from './common'

function display(row: Row, value: string) {
  return row.display?.(value) ?? value
}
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
  const showTabs = hasBoxes || view === 'translated'
  useEffect(() => {
    setView('source')
  }, [model])
  useEffect(() => {
    let active = true
    setImage('')
    setOverlay('')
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
    } else {
      setOverlay('')
    }
    return () => {
      active = false
    }
  }, [view, image, values, hasBoxes, model, page])
  return (
    <div class="preview">
      {showTabs && (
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
          {view === 'translated' && hasBoxes && overlay && (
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
  const [pdfRange, setPdfRange] = useState('')
  const [pdfRangeError, setPdfRangeError] = useState('')
  const [status, setStatus] = useState<'idle' | 'parse' | 'translate' | 'export'>('idle')
  const [progress, setProgress] = useState(0)
  const [failure, setFailure] = useState('')
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [values, setValues] = useState<string[]>([])
  const [page, go] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [query, setQuery] = useState('')
  const [matchCursor, setMatchCursor] = useState(0)
  const [translateRange, setTranslateRange] = useState('')
  const [translateRangeError, setTranslateRangeError] = useState('')
  const [exportScope, setExportScope] = useState<'all' | 'page' | 'range'>('all')
  const [exportRange, setExportRange] = useState('')
  const [exportRangeError, setExportRangeError] = useState('')
  const [mode, setMode] = useState<Mode>('dual')
  const [exportAs, selectExport] = useState('original')
  const [editing, setEditing] = useState<number>()
  const [draft, setDraft] = useState('')
  const [dragging, drag] = useState(false)
  const [printing, print] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const group = useRef('')
  const parsing = useRef<AbortController>(null)
  const busy = status !== 'idle' || editing !== undefined
  const rows = model?.rows ?? []
  const indexed = rows.map((r, i) => ({ r, i }))
  const pageList = model?.pageNumbers?.length
    ? model.pageNumbers
    : model?.sections?.length
      ? model.sections.map((sec) => sec.number)
      : model?.pages
        ? Array.from({ length: model.pages }, (_, idx) => idx + 1)
        : Array.from({ length: Math.max(1, Math.ceil(rows.length / 24)) }, (_, idx) => idx + 1)
  const pages = pageList.length
  const pageIndex = Math.max(0, pageList.indexOf(page))
  const sectionMap = new Map(model?.sections?.map((sec) => [sec.number, sec.label]) ?? [])
  const pageOf = (r: Row, i: number) => (model?.pages ? (r.section ?? 1) : Math.floor(i / 24) + 1)
  const visible = model?.pages
    ? indexed.filter(({ r }) => (r.section ?? 1) === page)
    : indexed.slice((page - 1) * 24, page * 24)
  const needle = query.trim().toLowerCase()
  const matches = needle
    ? indexed.filter(({ r, i }) => {
        const secLabel = r.section ? (sectionMap.get(r.section) ?? '') : ''
        return (
          display(r, r.source).toLowerCase().includes(needle) ||
          display(r, values[i] || '')
            .toLowerCase()
            .includes(needle) ||
          (r.label ?? '').toLowerCase().includes(needle) ||
          secLabel.toLowerCase().includes(needle)
        )
      })
    : []
  const activeMatch = matches.length ? matches[Math.min(matchCursor, matches.length - 1)] : undefined
  const done = values.filter(Boolean).length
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
    if (group.current) cancel(group.current)
    group.current = ''
    setStatus('idle')
  }
  function saveEdit(i: number) {
    const text = draft.trim()
    if (!text) return error('empty')
    if (markerList(rows[i].source) !== markerList(text)) return error('markers')
    const next = values.slice()
    next[i] = text
    setValues(next)
    const remaining = { ...errors }
    delete remaining[i]
    setErrors(remaining)
    setEditing(undefined)
    setDraft('')
  }
  function reset() {
    stop()
    setEditing(undefined)
    setDraft('')
    setFailure('')
    setValues([])
    setErrors({})
    const first = model?.pageNumbers?.[0] ?? model?.sections?.[0]?.number ?? 1
    go(first)
    setPageInput(String(first))
  }
  function close() {
    reset()
    fileSet(undefined)
    setModel(undefined)
    receive(undefined)
    setPdfRange('')
    setPdfRangeError('')
    setQuery('')
    setMatchCursor(0)
    setTranslateRange('')
    setTranslateRangeError('')
    setExportScope('all')
    setExportRange('')
    setExportRangeError('')
  }
  function jumpToPage(raw: string) {
    const parsed = Number(raw.trim())
    if (Number.isInteger(parsed) && pageList.includes(parsed)) {
      go(parsed)
      setPageInput(String(parsed))
      return
    }
    if (Number.isInteger(parsed) && !model?.pageNumbers) {
      const clamped = Math.max(1, Math.min(pages, parsed))
      go(clamped)
      setPageInput(String(clamped))
      return
    }
    setPageInput(String(page))
  }
  function jumpToMatch(nextIndex: number) {
    if (!matches.length) return
    const wrapped = ((nextIndex % matches.length) + matches.length) % matches.length
    setMatchCursor(wrapped)
    const hit = matches[wrapped]
    go(pageOf(hit.r, hit.i))
  }
  useEffect(() => {
    setPageInput(String(page))
  }, [page])
  useEffect(() => {
    if (!activeMatch) return
    const target = document.querySelector(`.doc-row[data-row="${activeMatch.i}"]`)
    if (target instanceof HTMLElement) target.scrollIntoView({ block: 'nearest' })
  }, [activeMatch?.i, page])
  useEffect(() => {
    if (model) reset()
  }, [s.source, s.target])
  useEffect(() => {
    if (group.current) stop()
  }, [s.provider, s.connectionId])
  useEffect(() => () => model?.dispose?.(), [model])
  useEffect(
    () => () => {
      parsing.current?.abort()
      if (group.current) cancel(group.current)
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
    reset()
    setModel(undefined)
    fileSet(undefined)
    setPdfRangeError('')
    setTranslateRange('')
    setTranslateRangeError('')
    setExportScope('all')
    setExportRange('')
    setExportRangeError('')
    setQuery('')
    setMatchCursor(0)
    setStatus('parse')
    setProgress(0)
    const controller = new AbortController()
    parsing.current = controller
    try {
      const file = source instanceof File ? source : await transferredFile(source)
      if (controller.signal.aborted) return
      fileSet(file)
      receive(undefined)
      if (fileType(file.name) === 'pdf' && pdfRange.trim()) parsePageRange(pdfRange, 500)
      const parsed = await parseFile(
        file,
        ocr,
        (p) => {
          if (!controller.signal.aborted) setProgress(p)
        },
        controller.signal,
        force,
        pdfRange,
      )
      if (controller.signal.aborted) {
        parsed.dispose?.()
        return
      }
      const firstPage = parsed.pageNumbers?.[0] ?? parsed.sections?.[0]?.number ?? 1
      setModel(parsed)
      go(firstPage)
      setPageInput(String(firstPage))
      selectExport(parsed.layoutPdf ? 'layout' : 'original')
      setValues(Array(parsed.rows.length).fill(''))
    } catch (e) {
      if (!controller.signal.aborted) {
        const message = explain(codeOf(e) === 'failed' ? 'invalid' : e, s.locale)
        if (codeOf(e) === 'pageRange') setPdfRangeError(message)
        setFailure(message)
      }
    } finally {
      if (!controller.signal.aborted) setStatus('idle')
    }
  }

  async function start(target: boolean | number[] = false) {
    if (!model || busy) return
    const id = (group.current = newGroup())
    const pool =
      target === true
        ? visible
        : Array.isArray(target)
          ? indexed.filter(({ r, i }) => target.includes(pageOf(r, i)))
          : indexed
    const work = pool.filter(({ i }) => !values[i])
    if (!work.length) {
      group.current = ''
      return
    }
    const results = values.slice()
    const failed = { ...errors }
    let next = 0,
      halt = false,
      lastRender = 0
    const refresh = () => {
      setValues(results.slice())
      setErrors({ ...failed })
    }
    setStatus('translate')
    setFailure('')
    try {
      if (!config.approved) {
        await confirmProvider(s)
        await reload()
      }
      async function worker() {
        while (next < work.length && group.current === id && !halt) {
          const { r, i } = work[next++]
          const prior = work[next - 2]
          const previous =
            prior && prior.i + 1 === i && r.section === prior.r.section ? prior.r.source : undefined
          try {
            results[i] = await translate(s, r.source, id, { previous })
            delete failed[i]
          } catch (e) {
            failed[i] = explain(e, s.locale)
            if (!['markers', 'length', 'empty'].includes(codeOf(e))) {
              halt = true
              if (group.current === id) setFailure(failed[i])
            }
          }
          if (group.current === id && Date.now() - lastRender > 130) {
            refresh()
            lastRender = Date.now()
          }
        }
      }
      await Promise.all(Array.from({ length: s.provider === 'native' ? 1 : 3 }, worker))
      if (group.current !== id) return
      refresh()
      if (!Object.keys(failed).length && results.every(Boolean))
        toast(t('翻译完成，可以导出了。', 'Translation complete. Ready to export.'))
    } catch (e) {
      if (group.current === id) setFailure(explain(e, s.locale))
    } finally {
      if (group.current === id) {
        group.current = ''
        setStatus('idle')
      }
    }
  }
  function startRange() {
    if (!model || busy) return
    try {
      const selected = parseAllowedRange(translateRange, pageList)
      setTranslateRangeError('')
      void start(selected)
    } catch (e) {
      setTranslateRangeError(explain(e, s.locale))
    }
  }
  async function exportFile() {
    if (!file || !model || busy) return
    const filename = base + '.' + (mode === 'dual' ? 'bilingual' : s.target)
    if ((exportAs === 'layout' || exportAs === 'raster') && model.layoutPdf) {
      let exportPages = pageList
      if (exportScope === 'page') exportPages = [page]
      else if (exportScope === 'range') {
        try {
          exportPages = parseAllowedRange(exportRange, pageList)
          setExportRangeError('')
        } catch (e) {
          setExportRangeError(explain(e, s.locale))
          return
        }
      }
      const controller = new AbortController()
      parsing.current = controller
      const { signal } = controller
      setStatus('export')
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
          exportPages,
        )
        if (!signal.aborted) download(toBlob(output), filename + '.pdf')
      } catch (e) {
        if (!signal.aborted) error(e)
      } finally {
        if (!signal.aborted) setStatus('idle')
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
      {(!model || ext === 'pdf') && !images && (
        <>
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
          <label class="field">
            {t('PDF 页码范围', 'PDF page range')}
            <input
              class="control"
              type="text"
              placeholder={t('全部页，例如 1-5, 8', 'All pages, e.g. 1-5, 8')}
              value={pdfRange}
              disabled={busy}
              aria-invalid={pdfRangeError ? 'true' : undefined}
              onInput={(e) => {
                setPdfRange(e.currentTarget.value)
                setPdfRangeError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && model && file) {
                  e.preventDefault()
                  retryOCR()
                }
              }}
            />
            {model?.totalPages && (
              <small>
                {t(
                  `共 ${model.totalPages} 页，已加载 ${pageList.length} 页`,
                  `${pageList.length} of ${model.totalPages} pages loaded`,
                )}
              </small>
            )}
            {pdfRangeError && <small class="field-error">{pdfRangeError}</small>}
          </label>
        </>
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
      {!model && status !== 'parse' && (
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
      {status === 'parse' && (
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
      {failure && (
        <div role="alert" class="warning">
          {failure}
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
                onChange={(source, target) => save({ source, target }).catch(error)}
                disabled={busy}
              />
              <div class="button-group">
                {status === 'translate' || status === 'export' ? (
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
                        onClick={() => start(true)}
                      >
                        {t('翻译本页', 'This page')}
                      </button>
                    )}
                    {done === rows.length ? (
                      <button class="secondary" disabled={busy} onClick={reset}>
                        <RotateCcw size={16} />
                        {t('清空译文', 'Clear translations')}
                      </button>
                    ) : (
                      <button class="primary" disabled={busy} onClick={() => start()}>
                        <Languages size={17} />
                        {done ? t('继续翻译', 'Resume') : t('翻译全文', 'Translate all')}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            <div class="row">
              <small>
                <Processing provider={s.provider} />
              </small>
              <small>
                {done} / {rows.length} {t('段', 'segments')}
              </small>
            </div>
            {pages > 1 && status === 'idle' && (
              <div class="doc-scope">
                <input
                  class="control"
                  type="text"
                  aria-label={t('翻译页码范围', 'Translate page or section range')}
                  placeholder={t('范围翻译，例如 1-3, 5', 'Translate range, e.g. 1-3, 5')}
                  value={translateRange}
                  disabled={busy}
                  aria-invalid={translateRangeError ? 'true' : undefined}
                  onInput={(e) => {
                    setTranslateRange(e.currentTarget.value)
                    setTranslateRangeError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && translateRange.trim()) {
                      e.preventDefault()
                      startRange()
                    }
                  }}
                />
                <button
                  type="button"
                  class="secondary"
                  disabled={busy || !translateRange.trim()}
                  onClick={startRange}
                >
                  {t('翻译范围', 'Translate range')}
                </button>
                {translateRangeError && <small class="field-error">{translateRangeError}</small>}
              </div>
            )}
            <progress max={rows.length} value={done} />
          </section>
          <div class="row doc-nav">
            <Tabs
              label={t('导出模式', 'Export mode')}
              value={mode}
              onSelect={(mode) => {
                if (status !== 'export' && editing === undefined) setMode(mode)
              }}
              items={[
                ['dual', t('双语对照', 'Bilingual')],
                ['only', t('仅译文', 'Translation')],
              ]}
            />
            <div class="actions">
              <button
                class="icon-button"
                disabled={pageIndex <= 0 || editing !== undefined}
                title={t('上一页', 'Previous')}
                onClick={() => go(pageList[pageIndex - 1])}
              >
                <ChevronLeft size={17} />
              </button>
              <form
                class="jump-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  jumpToPage(pageInput)
                }}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  class="control jump-input"
                  aria-label={t('跳转到页码', 'Jump to page')}
                  value={pageInput}
                  disabled={editing !== undefined || pages <= 1}
                  onInput={(e) => setPageInput(e.currentTarget.value)}
                  onBlur={() => jumpToPage(pageInput)}
                />
                <span class="page-total">
                  /{' '}
                  {model.totalPages && model.totalPages !== pages
                    ? `${pageList.at(-1)} (${pages}/${model.totalPages})`
                    : (pageList.at(-1) ?? pages)}
                </span>
              </form>
              <button
                class="icon-button"
                title={t('下一页', 'Next')}
                disabled={pageIndex >= pages - 1 || editing !== undefined}
                onClick={() => go(pageList[pageIndex + 1])}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          </div>
          <div class="doc-tools">
            {model.sections && model.sections.length > 0 && (
              <select
                class="control section-select"
                aria-label={t('选择章节', 'Select section')}
                value={String(page)}
                disabled={editing !== undefined}
                onChange={(e) => go(Number(e.currentTarget.value))}
              >
                {model.sections.map((sec) => (
                  <option key={sec.number} value={String(sec.number)}>
                    {sec.number}. {sec.label}
                  </option>
                ))}
              </select>
            )}
            <div class="search-box">
              <Search size={15} />
              <input
                type="search"
                class="control doc-search"
                aria-label={t('搜索段落', 'Search segments')}
                placeholder={t('搜索原文、译文或标签…', 'Search source, translation, or label…')}
                value={query}
                disabled={editing !== undefined}
                onInput={(e) => {
                  const next = e.currentTarget.value
                  setQuery(next)
                  setMatchCursor(0)
                  const term = next.trim().toLowerCase()
                  if (!term) return
                  const firstHit = indexed.find(({ r, i }) => {
                    const secLabel = r.section ? (sectionMap.get(r.section) ?? '') : ''
                    return (
                      display(r, r.source).toLowerCase().includes(term) ||
                      display(r, values[i] || '')
                        .toLowerCase()
                        .includes(term) ||
                      (r.label ?? '').toLowerCase().includes(term) ||
                      secLabel.toLowerCase().includes(term)
                    )
                  })
                  if (firstHit) go(pageOf(firstHit.r, firstHit.i))
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && matches.length) {
                    e.preventDefault()
                    jumpToMatch(e.shiftKey ? matchCursor - 1 : matchCursor + 1)
                  }
                }}
              />
              {needle && (
                <div class="search-nav">
                  <small>
                    {matches.length
                      ? `${Math.min(matchCursor + 1, matches.length)} / ${matches.length}`
                      : t('无匹配', '0 matches')}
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
          </div>
          <div class={'card doc-view' + (model.image ? ' split-view' : '')}>
            {model.image && <Preview model={model} page={page} values={values} name={base} />}
            <div class="extracted">
              {!visible.length && (
                <div class="empty">{t('本页没有可翻译文字。', 'No text on this page.')}</div>
              )}
              {visible.map(({ r, i }) => (
                <div class={'doc-row' + (activeMatch?.i === i ? ' match' : '')} data-row={i} key={i}>
                  <div class="row">
                    <small>
                      {r.section && !model.image
                        ? (sectionMap.get(r.section) ?? t('章节 ', 'Section ') + r.section) + '  ·  '
                        : ''}
                      #{i + 1}
                      {r.label && (
                        <span class="timecode" dir="ltr">
                          {r.label}
                        </span>
                      )}
                    </small>
                    <div class="actions">
                      {errors[i] && (
                        <button class="link" disabled={busy} onClick={() => start(true)}>
                          <RefreshCw size={14} />
                          {t('重试本页', 'Retry page')}
                        </button>
                      )}
                      {editing !== i && (
                        <button
                          class="icon-button"
                          title={t('校对译文', 'Edit translation')}
                          disabled={busy}
                          onClick={() => {
                            setEditing(i)
                            setDraft(values[i] || (markerList(r.source) ? r.source : ''))
                          }}
                        >
                          <Pencil size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                  {(mode === 'dual' || !values[i] || editing === i) && (
                    <p dir="auto">{display(r, r.source)}</p>
                  )}
                  {editing === i ? (
                    <div class="doc-edit">
                      <textarea
                        autoFocus
                        aria-label={t('校对译文', 'Edit translation')}
                        class="control"
                        dir="auto"
                        value={draft}
                        rows={Math.min(8, Math.max(2, Math.ceil(draft.length / 45)))}
                        maxLength={50000}
                        onInput={(e) => setDraft(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setEditing(undefined)
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault()
                            saveEdit(i)
                          }
                        }}
                      />
                      {markerList(r.source) && (
                        <small>
                          {t(
                            '按原顺序保留所有 ⟦数字⟧ 格式标记。',
                            'Keep every ⟦number⟧ formatting marker in its original order.',
                          )}
                        </small>
                      )}
                      <div class="button-group">
                        <button class="secondary" onClick={() => setEditing(undefined)}>
                          {t('取消', 'Cancel')}
                        </button>
                        <button class="primary" disabled={!draft.trim()} onClick={() => saveEdit(i)}>
                          <Check size={15} />
                          {t('保存校对', 'Apply edit')}
                        </button>
                      </div>
                    </div>
                  ) : values[i] ? (
                    <p dir="auto" lang={s.target} class="translated">
                      {display(r, values[i])}
                    </p>
                  ) : errors[i] ? (
                    <small class="warning">{errors[i]}</small>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
          <section class="card foot-row doc-export">
            <small>
              {status === 'export'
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
              {(exportAs === 'layout' || exportAs === 'raster') && model.layoutPdf && pages > 1 && (
                <>
                  <select
                    class="control"
                    aria-label={t('导出范围', 'Export scope')}
                    value={exportScope}
                    disabled={busy}
                    onChange={(e) => {
                      setExportScope(e.currentTarget.value as 'all' | 'page' | 'range')
                      setExportRangeError('')
                    }}
                  >
                    <option value="all">{t('全部已加载页', 'All loaded pages')}</option>
                    <option value="page">{t('仅当前页', 'Current page')}</option>
                    <option value="range">{t('指定页码范围', 'Page range')}</option>
                  </select>
                  {exportScope === 'range' && (
                    <input
                      class="control export-range"
                      type="text"
                      aria-label={t('导出页码范围', 'Export page range')}
                      placeholder={t('例如 1-3, 5', 'e.g. 1-3, 5')}
                      value={exportRange}
                      disabled={busy}
                      aria-invalid={exportRangeError ? 'true' : undefined}
                      onInput={(e) => {
                        setExportRange(e.currentTarget.value)
                        setExportRangeError('')
                      }}
                    />
                  )}
                </>
              )}
              <select
                class="control"
                aria-label={t('导出格式', 'Export format')}
                value={exportAs}
                disabled={busy}
                onChange={(e) => {
                  selectExport(e.currentTarget.value)
                  setExportRangeError('')
                }}
              >
                {model.layoutPdf && <option value="layout">{t('可检索 PDF', 'Searchable PDF')}</option>}
                {model.layoutPdf && <option value="raster">{t('图像 PDF', 'Image PDF')}</option>}
                <option value="original">{formatted ? ext.toUpperCase() : 'TXT'}</option>
                {formatted && ext !== 'txt' && <option value="txt">TXT</option>}
                <option value="html">HTML</option>
                <option value="print">{t('打印 / PDF', 'Print / PDF')}</option>
              </select>
              {status === 'export' ? (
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
            {exportRangeError && <small class="field-error">{exportRangeError}</small>}
          </section>
        </div>
      )}
      {printing && (
        <section class="print-only">
          <h1>{file?.name}</h1>
          {rows.map((r, i) => (
            <section key={i}>
              {r.label && <small dir="ltr">{r.label}</small>}
              {(mode === 'dual' || !values[i]) && <p dir="auto">{display(r, r.source)}</p>}
              {values[i] && <p dir="auto">{display(r, values[i])}</p>}
            </section>
          ))}
        </section>
      )}
    </>
  )
}
