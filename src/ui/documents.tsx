import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import {
  FileUp,
  Check,
  Pencil,
  FilePenLine,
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
  Eye,
  EyeOff,
} from 'lucide-preact'
import { confirmProvider, newGroup, cancel, rpc, translate, type Handoff } from '../shared/messages'
import { markerList } from '../shared/text'
import { explain, codeOf } from '../shared/errors'
import { accepted, fileType, parseFile, transferredFile } from '../documents'
import {
  type DocumentModel,
  type Mode,
  type Row,
  MAX_ROW_CHARS,
  MAX_TOTAL_CHARS,
  asText,
  htmlExport,
  toBlob,
} from '../documents/model'
import {
  DEFAULT_OVERLAY_STYLE,
  ocrLanguages,
  overlayImage,
  type OCRLanguage,
  type OverlayAlign,
  type OverlayBackgroundMode,
  type OverlayFontFamily,
  type OverlayPadding,
  type OverlayStyle,
} from '../documents/vision'
import { download, Pair, Processing, ServicePicker, Tabs, useSession } from './common'

function display(row: Row, value: string) {
  return row.display?.(value) ?? value
}
const sample =
  '1\n00:00:01,000 --> 00:00:03,500\nHave you ever watched a city wake up?\n\n2\n00:00:04,000 --> 00:00:07,200\nThe first tram glides through quiet streets.\n\n3\n00:00:08,000 --> 00:00:10,000\nThen the baker opens the door.\n'

const emptyRows: Row[] = []

export function transferHost(url: string) {
  try {
    const parsed = new URL(url)
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname : ''
  } catch {
    return ''
  }
}

export function pageOverlayEntries(rows: Row[], page: number) {
  const pageRows: Row[] = []
  const indices: number[] = []
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if ((r.section ?? 1) === page && r.box) {
      pageRows.push(r)
      indices.push(i)
    }
  }
  return { rows: pageRows, indices }
}

export function pageOverlaySignature(indices: number[], values: string[], muted?: ReadonlySet<number>) {
  if (!muted || muted.size === 0) return JSON.stringify(indices.map((i) => values[i] ?? ''))
  return JSON.stringify(indices.map((i) => (muted.has(i) ? null : (values[i] ?? ''))))
}

function isCustomOverlayStyle(style: OverlayStyle) {
  return (
    style.background !== DEFAULT_OVERLAY_STYLE.background ||
    style.opacity !== DEFAULT_OVERLAY_STYLE.opacity ||
    style.fontFamily !== DEFAULT_OVERLAY_STYLE.fontFamily ||
    style.fontScale !== DEFAULT_OVERLAY_STYLE.fontScale ||
    style.padding !== DEFAULT_OVERLAY_STYLE.padding ||
    style.align !== DEFAULT_OVERLAY_STYLE.align ||
    Boolean(style.backgroundColor) ||
    Boolean(style.textColor)
  )
}

export function Preview({
  model,
  page,
  values,
  name,
  rows = model.rows,
  muted,
  style = DEFAULT_OVERLAY_STYLE,
  onStyleChange,
  renderOverlay = overlayImage,
}: {
  model: DocumentModel
  page: number
  values: string[]
  name: string
  rows?: Row[]
  muted?: ReadonlySet<number>
  style?: OverlayStyle
  onStyleChange?: (style: OverlayStyle) => void
  renderOverlay?: typeof overlayImage
}) {
  const { t, error } = useSession()
  const [image, setImage] = useState('')
  const [view, setView] = useState<'source' | 'translated'>('source')
  const [overlay, setOverlay] = useState('')
  const pageEntries = useMemo(() => pageOverlayEntries(rows, page), [rows, page])
  const pageKey = pageOverlaySignature(pageEntries.indices, values, muted)
  const styleKey = JSON.stringify(style)
  const pageValues = useMemo(
    () => pageEntries.indices.map((i) => values[i] ?? ''),
    [pageEntries.indices, pageKey],
  )
  const pageMuted = useMemo(
    () => pageEntries.indices.map((i) => Boolean(muted?.has(i))),
    [pageEntries.indices, pageKey],
  )
  const hasBoxes = useMemo(() => pageValues.some(Boolean), [pageValues])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setImage('')
    setOverlay('')
    setView('source')
    model
      .image?.(page, signal)
      .then((data) => {
        if (!signal.aborted) setImage(data)
      })
      .catch((e) => {
        if (!signal.aborted && codeOf(e) !== 'cancelled') error('invalid')
      })
    return () => {
      controller.abort()
    }
  }, [model, page])
  useEffect(() => {
    let active = true
    if (image && view === 'translated' && hasBoxes) {
      const options =
        isCustomOverlayStyle(style) || pageMuted.some(Boolean) ? { style, muted: pageMuted } : undefined
      renderOverlay(image, pageEntries.rows, pageValues, !!model.layoutPdf, options)
        .then((data) => {
          if (active) setOverlay(data)
        })
        .catch(error)
    }
    return () => {
      active = false
    }
  }, [
    view,
    image,
    pageEntries.rows,
    pageValues,
    pageMuted,
    styleKey,
    hasBoxes,
    model.layoutPdf,
    renderOverlay,
  ])
  const updateStyle = (patch: Partial<OverlayStyle>) => {
    onStyleChange?.({ ...style, ...patch })
  }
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
      {hasBoxes && view === 'translated' && onStyleChange && (
        <div class="overlay-style-bar" role="region" aria-label={t('译图样式', 'Overlay style')}>
          <label class="overlay-style-field">
            <span>{t('背景', 'Fill')}</span>
            <select
              class="control"
              aria-label={t('背景模式', 'Background mode')}
              value={style.background}
              onChange={(e) =>
                updateStyle({ background: e.currentTarget.value as OverlayBackgroundMode })
              }
            >
              <option value="opaque">{t('实色', 'Opaque')}</option>
              <option value="translucent">{t('半透明', 'Translucent')}</option>
              <option value="halo">{t('描边', 'Text halo')}</option>
            </select>
          </label>
          {style.background !== 'opaque' && (
            <label class="overlay-style-field overlay-style-range">
              <span>
                {t('透明', 'Opacity')} {Math.round(style.opacity * 100)}%
              </span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                aria-label={t('背景不透明度', 'Background opacity')}
                value={style.opacity}
                onInput={(e) => updateStyle({ opacity: Number(e.currentTarget.value) })}
              />
            </label>
          )}
          <label class="overlay-style-field">
            <span>{t('字体', 'Font')}</span>
            <select
              class="control"
              aria-label={t('字体', 'Font family')}
              value={style.fontFamily}
              onChange={(e) => updateStyle({ fontFamily: e.currentTarget.value as OverlayFontFamily })}
            >
              <option value="sans-serif">{t('无衬线', 'Sans')}</option>
              <option value="serif">{t('衬线', 'Serif')}</option>
              <option value="monospace">{t('等宽', 'Mono')}</option>
            </select>
          </label>
          <label class="overlay-style-field">
            <span>{t('缩放', 'Scale')}</span>
            <select
              class="control"
              aria-label={t('字号缩放', 'Font scale')}
              value={String(style.fontScale)}
              onChange={(e) => updateStyle({ fontScale: Number(e.currentTarget.value) })}
            >
              <option value="0.75">75%</option>
              <option value="0.85">85%</option>
              <option value="1">100%</option>
              <option value="1.15">115%</option>
              <option value="1.3">130%</option>
            </select>
          </label>
          <label class="overlay-style-field">
            <span>{t('边距', 'Pad')}</span>
            <select
              class="control"
              aria-label={t('内边距', 'Padding')}
              value={style.padding}
              onChange={(e) => updateStyle({ padding: e.currentTarget.value as OverlayPadding })}
            >
              <option value="tight">{t('紧凑', 'Tight')}</option>
              <option value="normal">{t('标准', 'Normal')}</option>
              <option value="loose">{t('宽松', 'Loose')}</option>
            </select>
          </label>
          <label class="overlay-style-field">
            <span>{t('对齐', 'Align')}</span>
            <select
              class="control"
              aria-label={t('对齐方式', 'Alignment')}
              value={style.align}
              onChange={(e) => updateStyle({ align: e.currentTarget.value as OverlayAlign })}
            >
              <option value="auto">{t('自动', 'Auto')}</option>
              <option value="start">{t('靠边', 'Start')}</option>
              <option value="center">{t('居中', 'Center')}</option>
            </select>
          </label>
          <label
            class="overlay-style-field overlay-style-color"
            title={t('自定义底色', 'Background color')}
          >
            <span>{t('底色', 'Bg')}</span>
            <input
              type="color"
              aria-label={t('自定义底色', 'Background color')}
              value={style.backgroundColor ?? '#ffffff'}
              onInput={(e) => updateStyle({ backgroundColor: e.currentTarget.value })}
            />
          </label>
          <label class="overlay-style-field overlay-style-color" title={t('自定义字色', 'Text color')}>
            <span>{t('字色', 'Ink')}</span>
            <input
              type="color"
              aria-label={t('自定义字色', 'Text color')}
              value={style.textColor ?? '#111111'}
              onInput={(e) => updateStyle({ textColor: e.currentTarget.value })}
            />
          </label>
          {isCustomOverlayStyle(style) && (
            <button
              class="icon-button"
              title={t('重置样式', 'Reset overlay style')}
              onClick={() => onStyleChange(DEFAULT_OVERLAY_STYLE)}
            >
              <RotateCcw size={14} />
            </button>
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
  onSessionChange,
  parse = parseFile,
}: {
  token?: string
  images: boolean
  active: boolean
  onSessionChange?: (active: boolean) => void
  parse?: typeof parseFile
}) {
  const { s, t, error, save, reload, config, toast } = useSession()
  const [file, fileSet] = useState<File>()
  const [model, setModel] = useState<DocumentModel>()
  const [transfer, receive] = useState<Handoff>()
  const [ocr, changeOCR] = useState<OCRLanguage>('eng')
  const [force, forceOCR] = useState(false)
  const [status, setStatus] = useState<'idle' | 'parse' | 'translate' | 'export'>('idle')
  const [progress, setProgress] = useState(0)
  const [failure, setFailure] = useState('')
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [values, setValues] = useState<string[]>([])
  const [page, go] = useState(1)
  const [mode, setMode] = useState<Mode>('dual')
  const [exportAs, selectExport] = useState('original')
  const [editing, setEditing] = useState<number>()
  const [draft, setDraft] = useState('')
  const [sourceEdits, setSourceEdits] = useState<Record<number, string>>({})
  const [editingSource, setEditingSource] = useState<number>()
  const [sourceDraft, setSourceDraft] = useState('')
  const [stale, setStale] = useState<Set<number>>(() => new Set())
  const [muted, setMuted] = useState<Set<number>>(() => new Set())
  const [overlayStyle, setOverlayStyle] = useState<OverlayStyle>(DEFAULT_OVERLAY_STYLE)
  const [dragging, drag] = useState(false)
  const [printing, print] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const group = useRef('')
  const parsing = useRef<AbortController>(null)
  const langPair = useRef<[typeof s.source, typeof s.target]>([s.source, s.target])
  const busy = status !== 'idle' || editing !== undefined || editingSource !== undefined
  const rows = useMemo(() => {
    const baseRows = model?.rows ?? emptyRows
    if (!Object.keys(sourceEdits).length) return baseRows
    return baseRows.map((r, i) =>
      Object.hasOwn(sourceEdits, i) ? { ...r, source: sourceEdits[i], lines: undefined } : r,
    )
  }, [model, sourceEdits])
  const indexed = useMemo(() => rows.map((r, i) => ({ r, i })), [rows])
  const pages = model?.pages ?? Math.ceil(rows.length / 24)
  const byPage = useMemo(() => {
    if (!model?.pages) return undefined
    const map = new Map<number, typeof indexed>()
    for (const entry of indexed) {
      const section = entry.r.section ?? 1
      let list = map.get(section)
      if (!list) {
        list = []
        map.set(section, list)
      }
      list.push(entry)
    }
    return map
  }, [indexed, model?.pages])
  const visible = useMemo(
    () => (byPage ? (byPage.get(page) ?? []) : indexed.slice((page - 1) * 24, page * 24)),
    [byPage, indexed, page],
  )
  const activeCount = rows.length - muted.size
  const done = useMemo(
    () => rows.reduce((n, _, i) => n + (!muted.has(i) && values[i] ? 1 : 0), 0),
    [rows, values, muted],
  )
  const remaining = useMemo(
    () => rows.reduce((n, _, i) => n + (!muted.has(i) && (!values[i] || stale.has(i)) ? 1 : 0), 0),
    [rows, values, muted, stale],
  )
  const keepAlive =
    status !== 'idle' ||
    editing !== undefined ||
    editingSource !== undefined ||
    done > 0 ||
    Object.keys(sourceEdits).length > 0 ||
    muted.size > 0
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
    const remainingErrors = { ...errors }
    delete remainingErrors[i]
    setErrors(remainingErrors)
    if (stale.has(i)) {
      const nextStale = new Set(stale)
      nextStale.delete(i)
      setStale(nextStale)
    }
    setEditing(undefined)
    setDraft('')
  }
  function saveSourceEdit(i: number) {
    const text = sourceDraft.trim()
    if (!text) return error('empty')
    if (text.length > MAX_ROW_CHARS) return error('large')
    const totalChars = rows.reduce(
      (sum, row, idx) => sum + (idx === i ? text.length : row.source.length),
      0,
    )
    if (totalChars > MAX_TOTAL_CHARS) return error('large')
    if (text !== rows[i].source) {
      setSourceEdits((prev) => ({ ...prev, [i]: text }))
      if (values[i]) {
        setStale((prev) => {
          const next = new Set(prev)
          next.add(i)
          return next
        })
      }
      if (errors[i]) {
        const remainingErrors = { ...errors }
        delete remainingErrors[i]
        setErrors(remainingErrors)
      }
    }
    setEditingSource(undefined)
    setSourceDraft('')
  }
  function toggleMute(i: number) {
    if (busy) return
    setMuted((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  }
  function previousSource(i: number) {
    const section = rows[i]?.section
    for (let j = i - 1; j >= 0; j--) {
      if (rows[j].section !== section) break
      if (!muted.has(j)) return rows[j].source
    }
    return undefined
  }
  function reset(clearDocumentEdits = false) {
    stop()
    setEditing(undefined)
    setDraft('')
    setEditingSource(undefined)
    setSourceDraft('')
    setFailure('')
    setValues([])
    setErrors({})
    setStale(new Set())
    if (clearDocumentEdits) {
      setSourceEdits({})
      setMuted(new Set())
      setOverlayStyle(DEFAULT_OVERLAY_STYLE)
    }
    go(1)
  }
  function close() {
    reset(true)
    fileSet(undefined)
    setModel(undefined)
    receive(undefined)
  }
  useEffect(() => {
    onSessionChange?.(keepAlive)
  }, [keepAlive, onSessionChange])
  useEffect(() => () => onSessionChange?.(false), [onSessionChange])
  useEffect(() => {
    const [prevSource, prevTarget] = langPair.current
    langPair.current = [s.source, s.target]
    if (!model || (prevSource === s.source && prevTarget === s.target)) return
    const hasWork =
      status === 'translate' ||
      done > 0 ||
      editing !== undefined ||
      editingSource !== undefined ||
      Boolean(draft.trim()) ||
      Boolean(sourceDraft.trim())
    stop()
    if (!hasWork) {
      reset()
      return
    }
    if (
      confirm(
        t(
          '翻译语言已更改，是否清空当前译文和校对内容？',
          'Translation languages changed. Clear current translations and edits?',
        ),
      )
    )
      reset()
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
    let frame1 = 0
    let frame2 = 0
    const cleanup = () => print(false)
    window.addEventListener('afterprint', cleanup, { once: true })
    frame1 = window.requestAnimationFrame(() => {
      frame2 = window.requestAnimationFrame(() => {
        window.print()
      })
    })
    return () => {
      window.cancelAnimationFrame(frame1)
      window.cancelAnimationFrame(frame2)
      window.removeEventListener('afterprint', cleanup)
    }
  }, [printing])
  async function load(source: File | Handoff) {
    reset(true)
    setModel(undefined)
    fileSet(undefined)
    setStatus('parse')
    setProgress(0)
    const controller = new AbortController()
    parsing.current = controller
    try {
      const file = source instanceof File ? source : await transferredFile(source, controller.signal)
      if (controller.signal.aborted) return
      fileSet(file)
      receive(undefined)
      const parsed = await parse(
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
      setValues(Array(parsed.rows.length).fill(''))
    } catch (e) {
      if (!controller.signal.aborted)
        setFailure(explain(codeOf(e) === 'failed' ? 'invalid' : e, s.locale))
    } finally {
      if (!controller.signal.aborted) setStatus('idle')
    }
  }

  async function translateRow(i: number) {
    if (!model || busy || muted.has(i)) return
    const row = rows[i]
    if (!row) return
    const id = (group.current = newGroup())
    setStatus('translate')
    setFailure('')
    try {
      if (!config.approved) {
        await confirmProvider(s)
        await reload()
      }
      const result = await translate(s, row.source, id, { previous: previousSource(i) })
      if (group.current !== id) return
      setValues((prev) => {
        const next = prev.slice()
        next[i] = result
        return next
      })
      setErrors((prev) => {
        if (!prev[i]) return prev
        const next = { ...prev }
        delete next[i]
        return next
      })
      setStale((prev) => {
        if (!prev.has(i)) return prev
        const next = new Set(prev)
        next.delete(i)
        return next
      })
    } catch (e) {
      if (group.current === id) {
        const message = explain(e, s.locale)
        setErrors((prev) => ({ ...prev, [i]: message }))
        if (!['markers', 'length', 'empty'].includes(codeOf(e))) setFailure(message)
      }
    } finally {
      if (group.current === id) {
        group.current = ''
        setStatus('idle')
      }
    }
  }

  async function start(onlyPage = false) {
    if (!model || busy) return
    const id = (group.current = newGroup())
    const work = (onlyPage ? visible : indexed).filter(
      ({ i }) => !muted.has(i) && (!values[i] || stale.has(i)),
    )
    const results = values.slice()
    const failed = { ...errors }
    const nextStale = new Set(stale)
    let next = 0,
      halt = false,
      lastRender = 0
    const refresh = () => {
      setValues(results.slice())
      setErrors({ ...failed })
      setStale(new Set(nextStale))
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
          const previous = previousSource(i)
          try {
            results[i] = await translate(s, r.source, id, { previous })
            delete failed[i]
            nextStale.delete(i)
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
      if (
        !Object.keys(failed).length &&
        rows.every((_, i) => muted.has(i) || Boolean(results[i])) &&
        activeCount > 0
      )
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
  async function exportFile() {
    if (!file || !model || busy) return
    const filename = base + '.' + (mode === 'dual' ? 'bilingual' : s.target)
    if ((exportAs === 'layout' || exportAs === 'raster') && model.layoutPdf) {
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
          { rows, style: overlayStyle, muted },
        )
        if (!signal.aborted) download(toBlob(output), filename + '.pdf')
      } catch (e) {
        if (!signal.aborted && codeOf(e) !== 'cancelled') error(e)
      } finally {
        if (!signal.aborted) setStatus('idle')
      }
      return
    }
    if (exportAs === 'print') {
      print(true)
      return
    }
    const controller = new AbortController()
    parsing.current = controller
    const { signal } = controller
    setStatus('export')
    setProgress(0)
    try {
      const output =
        exportAs === 'html'
          ? htmlExport(file.name, rows, values, mode, s.target, muted)
          : exportAs === 'txt'
            ? asText(rows, values, mode, muted)
            : await model.serialize(values, mode, s.target, signal, { rows, muted })
      if (!signal.aborted) download(toBlob(output), filename + '.' + output.extension)
    } catch (e) {
      if (!signal.aborted) error(e)
    } finally {
      if (!signal.aborted) setStatus('idle')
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
      {!model && status !== 'parse' && (
        <section class="card stack">
          {transfer?.url ? (
            <section class="callout">
              <ShieldCheck size={21} />
              <div>
                <b>
                  {t('在线文件', 'Remote file')}
                  {(() => {
                    const host = transferHost(transfer.url)
                    return host ? ' · ' + host : ''
                  })()}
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
                        disabled={
                          busy || visible.every(({ i }) => muted.has(i) || (values[i] && !stale.has(i)))
                        }
                        onClick={() => start(true)}
                      >
                        {t('翻译本页', 'This page')}
                      </button>
                    )}
                    {remaining === 0 && done > 0 ? (
                      <button class="secondary" disabled={busy} onClick={() => reset()}>
                        <RotateCcw size={16} />
                        {t('清空译文', 'Clear translations')}
                      </button>
                    ) : (
                      <button class="primary" disabled={busy || remaining === 0} onClick={() => start()}>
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
                {done} / {activeCount} {t('段', 'segments')}
                {muted.size > 0 && ` · ${muted.size} ${t('已忽略', 'muted')}`}
              </small>
            </div>
            <progress max={Math.max(1, activeCount)} value={done} />
          </section>
          <div class="row doc-nav">
            <Tabs
              label={t('导出模式', 'Export mode')}
              value={mode}
              onSelect={(mode) => {
                if (status !== 'export' && editing === undefined && editingSource === undefined)
                  setMode(mode)
              }}
              items={[
                ['dual', t('双语对照', 'Bilingual')],
                ['only', t('仅译文', 'Translation')],
              ]}
            />
            <div class="actions">
              <button
                class="icon-button"
                disabled={page === 1 || editing !== undefined || editingSource !== undefined}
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
                disabled={page === pages || editing !== undefined || editingSource !== undefined}
                onClick={() => go(page + 1)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          </div>
          <div class={'card doc-view' + (model.image ? ' split-view' : '')}>
            {model.image && (
              <Preview
                model={model}
                page={page}
                values={values}
                name={base}
                rows={rows}
                muted={muted}
                style={overlayStyle}
                onStyleChange={setOverlayStyle}
              />
            )}
            <div class="extracted">
              {!visible.length && (
                <div class="empty">{t('本页没有可翻译文字。', 'No text on this page.')}</div>
              )}
              {visible.map(({ r, i }) => {
                const isMuted = muted.has(i)
                const isStale = stale.has(i)
                const canTranslateRow =
                  !isMuted &&
                  editing !== i &&
                  editingSource !== i &&
                  (isStale || (Object.hasOwn(sourceEdits, i) && !values[i]))
                return (
                  <div class={'doc-row' + (isMuted ? ' muted' : '')} key={i}>
                    <div class="row">
                      <small>
                        {r.section && !model.image ? t('章节 ', 'Section ') + r.section + '  ·  ' : ''}#
                        {i + 1}
                        {r.label && (
                          <span class="timecode" dir="ltr">
                            {r.label}
                          </span>
                        )}
                        {isMuted ? (
                          <span class="row-badge muted">{t('已忽略', 'Muted')}</span>
                        ) : isStale ? (
                          <span class="row-badge stale">{t('原文已改', 'Stale')}</span>
                        ) : null}
                      </small>
                      <div class="actions">
                        {errors[i] && !isMuted && (
                          <button class="link" disabled={busy} onClick={() => start(true)}>
                            <RefreshCw size={14} />
                            {t('重试本页', 'Retry page')}
                          </button>
                        )}
                        {canTranslateRow && (
                          <button class="link" disabled={busy} onClick={() => translateRow(i)}>
                            <Languages size={14} />
                            {values[i] ? t('重译此段', 'Re-translate') : t('翻译此段', 'Translate row')}
                          </button>
                        )}
                        {r.box && (
                          <button
                            class="icon-button"
                            title={
                              isMuted ? t('恢复此段', 'Restore segment') : t('忽略此段', 'Mute segment')
                            }
                            aria-pressed={isMuted}
                            disabled={busy}
                            onClick={() => toggleMute(i)}
                          >
                            {isMuted ? <Eye size={15} /> : <EyeOff size={15} />}
                          </button>
                        )}
                        {model.image && editingSource !== i && editing !== i && (
                          <button
                            class="icon-button"
                            title={t('编辑原文', 'Edit source')}
                            disabled={busy || isMuted}
                            onClick={() => {
                              setEditingSource(i)
                              setSourceDraft(r.source)
                            }}
                          >
                            <FilePenLine size={15} />
                          </button>
                        )}
                        {editing !== i && editingSource !== i && (
                          <button
                            class="icon-button"
                            title={t('校对译文', 'Edit translation')}
                            disabled={busy || isMuted}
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
                    {editingSource === i ? (
                      <div class="doc-edit">
                        <textarea
                          autoFocus
                          aria-label={t('编辑原文', 'Edit source')}
                          class="control"
                          dir="auto"
                          value={sourceDraft}
                          rows={Math.min(8, Math.max(2, Math.ceil(sourceDraft.length / 45)))}
                          maxLength={MAX_ROW_CHARS}
                          onInput={(e) => setSourceDraft(e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setEditingSource(undefined)
                              setSourceDraft('')
                            }
                            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                              e.preventDefault()
                              saveSourceEdit(i)
                            }
                          }}
                        />
                        <div class="button-group">
                          <button
                            class="secondary"
                            onClick={() => {
                              setEditingSource(undefined)
                              setSourceDraft('')
                            }}
                          >
                            {t('取消', 'Cancel')}
                          </button>
                          <button
                            class="primary"
                            disabled={!sourceDraft.trim()}
                            onClick={() => saveSourceEdit(i)}
                          >
                            <Check size={15} />
                            {t('保存原文', 'Apply source')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      (mode === 'dual' || !values[i] || editing === i) && (
                        <p dir="auto">{display(r, r.source)}</p>
                      )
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
                      <p dir="auto" lang={s.target} class={'translated' + (isStale ? ' stale' : '')}>
                        {display(r, values[i])}
                      </p>
                    ) : errors[i] ? (
                      <small class="warning">{errors[i]}</small>
                    ) : null}
                  </div>
                )
              })}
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
                    : done < activeCount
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
          </section>
        </div>
      )}
      {printing && (
        <section class="print-only">
          <h1>{file?.name}</h1>
          {rows.map((r, i) =>
            muted.has(i) ? null : (
              <section key={i}>
                {r.label && <small dir="ltr">{r.label}</small>}
                {(mode === 'dual' || !values[i]) && <p dir="auto">{display(r, r.source)}</p>}
                {values[i] && <p dir="auto">{display(r, values[i])}</p>}
              </section>
            ),
          )}
        </section>
      )}
    </>
  )
}
