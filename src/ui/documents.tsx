import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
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
  Copy,
  ZoomIn,
  ZoomOut,
  Columns2,
} from 'lucide-preact'
import { confirmProvider, newGroup, cancel, rpc, translate, type Handoff } from '../shared/messages'
import { markerList } from '../shared/text'
import { explain, codeOf } from '../shared/errors'
import { accepted, fileType, parseFile, transferredFile } from '../documents'
import {
  type DocumentModel,
  type Mode,
  type Row,
  asText,
  htmlExport,
  outputRow,
  toBlob,
} from '../documents/model'
import { ocrLanguages, type OCRLanguage, overlayImage } from '../documents/vision'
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

export function pageOverlaySignature(indices: number[], values: string[]) {
  return JSON.stringify(indices.map((i) => values[i] ?? ''))
}

export const ZOOM_STEPS = ['fit', 1, 1.5, 2] as const
export type ZoomLevel = (typeof ZOOM_STEPS)[number]
export type PreviewView = 'source' | 'translated' | 'compare'

export function stepZoom(current: ZoomLevel, delta: -1 | 1): ZoomLevel {
  const index = ZOOM_STEPS.indexOf(current)
  const next = Math.max(0, Math.min(ZOOM_STEPS.length - 1, (index < 0 ? 0 : index) + delta))
  return ZOOM_STEPS[next]
}

export function rowCopyText(row: Row, value: string): string {
  return value ? display(row, value) : display(row, row.source)
}

export function pageCopyText(
  entries: Array<{ r: Row; i: number }>,
  values: string[],
  mode: Mode,
): string {
  return entries
    .map(({ r, i }) => outputRow(display(r, r.source), values[i] ? display(r, values[i]) : '', mode))
    .join('\n\n')
}

export function dataUrlToBlob(url: string): Blob {
  const [header, body = ''] = url.split(',', 2)
  const mime = /^data:([^;,]+)/i.exec(header)?.[1] || 'image/png'
  const binary = atob(body)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export function Preview({
  model,
  page,
  values,
  name,
  renderOverlay = overlayImage,
  activeRow = null,
  hoveredRow = null,
  scrollSignal = null,
  onSelectRow,
  onHoverRow,
  widePreview = false,
  onToggleWide,
}: {
  model: DocumentModel
  page: number
  values: string[]
  name: string
  renderOverlay?: typeof overlayImage
  activeRow?: number | null
  hoveredRow?: number | null
  scrollSignal?: { index: number; seq: number } | null
  onSelectRow?: (index: number) => void
  onHoverRow?: (index: number | null) => void
  widePreview?: boolean
  onToggleWide?: () => void
}) {
  const { t, error, toast } = useSession()
  const [image, setImage] = useState('')
  const [view, setView] = useState<PreviewView>('source')
  const [overlay, setOverlay] = useState('')
  const [zoom, setZoom] = useState<ZoomLevel>('fit')
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null)
  const sourcePaneRef = useRef<HTMLDivElement>(null)
  const overlayPaneRef = useRef<HTMLDivElement>(null)
  const syncingScroll = useRef<'source' | 'overlay' | null>(null)
  const boxRefs = useRef<Map<number, HTMLButtonElement>>(new Map())
  const pageEntries = useMemo(() => pageOverlayEntries(model.rows, page), [model.rows, page])
  const pageKey = pageOverlaySignature(pageEntries.indices, values)
  const pageValues = useMemo(
    () => pageEntries.indices.map((i) => values[i] ?? ''),
    [pageEntries.indices, pageKey],
  )
  const hasBoxes = useMemo(() => pageValues.some(Boolean), [pageValues])
  const effectiveView: PreviewView = hasBoxes ? view : 'source'
  const needsOverlay = effectiveView === 'translated' || effectiveView === 'compare'

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setImage('')
    setOverlay('')
    setView('source')
    setNaturalSize(null)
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
    if (!hasBoxes && view !== 'source') setView('source')
  }, [hasBoxes, view])

  useEffect(() => {
    let active = true
    if (image && needsOverlay && hasBoxes) {
      renderOverlay(image, pageEntries.rows, pageValues, !!model.layoutPdf)
        .then((data) => {
          if (active) setOverlay(data)
        })
        .catch(error)
    }
    return () => {
      active = false
    }
  }, [needsOverlay, image, pageEntries.rows, pageValues, hasBoxes, model.layoutPdf, renderOverlay])

  useEffect(() => {
    if (!scrollSignal) return
    const target = boxRefs.current.get(scrollSignal.index)
    target?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }, [scrollSignal])

  const canvasStyle = useMemo(() => {
    if (zoom === 'fit') return { width: '100%' }
    if (naturalSize && naturalSize.width > 0) {
      return { width: Math.round(naturalSize.width * zoom) + 'px' }
    }
    return { width: Math.round(zoom * 100) + '%' }
  }, [zoom, naturalSize])

  function syncCompareScroll(from: 'source' | 'overlay') {
    if (syncingScroll.current && syncingScroll.current !== from) return
    const src = from === 'source' ? sourcePaneRef.current : overlayPaneRef.current
    const dst = from === 'source' ? overlayPaneRef.current : sourcePaneRef.current
    if (!src || !dst) return
    syncingScroll.current = from
    dst.scrollLeft = src.scrollLeft
    dst.scrollTop = src.scrollTop
    window.requestAnimationFrame(() => {
      if (syncingScroll.current === from) syncingScroll.current = null
    })
  }

  async function copyOverlayPng() {
    if (!overlay) return
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
      toast(
        t(
          '当前浏览器不支持复制图片，请使用 PNG 下载。',
          'Image copy is unavailable here. Download the PNG instead.',
        ),
        true,
      )
      return
    }
    try {
      const blob = dataUrlToBlob(overlay)
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
      toast(t('译图已复制', 'Overlay image copied'))
    } catch {
      toast(
        t(
          '复制图片失败，请检查剪贴板权限或使用 PNG 下载。',
          'Failed to copy image. Check clipboard permissions or download PNG.',
        ),
        true,
      )
    }
  }

  function renderCanvas(src: string, alt: string, trackRefs: boolean) {
    return (
      <div class="preview-canvas" style={canvasStyle} data-zoom={String(zoom)}>
        <img
          alt={alt}
          src={src}
          onLoad={(e) => {
            const img = e.currentTarget
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setNaturalSize((cur) =>
                cur && cur.width === img.naturalWidth && cur.height === img.naturalHeight
                  ? cur
                  : { width: img.naturalWidth, height: img.naturalHeight },
              )
            }
          }}
        />
        {pageEntries.rows.length > 0 && (
          <div class="preview-boxes" aria-label={t('文本区域标注', 'Text region boxes')}>
            {pageEntries.rows.map((row, idx) => {
              const rowIndex = pageEntries.indices[idx]
              const box = row.box!
              const isActive = activeRow === rowIndex
              const isHovered = hoveredRow === rowIndex
              return (
                <button
                  key={rowIndex}
                  type="button"
                  ref={
                    trackRefs
                      ? (el) => {
                          if (el) boxRefs.current.set(rowIndex, el)
                          else boxRefs.current.delete(rowIndex)
                        }
                      : undefined
                  }
                  class={
                    'preview-box' + (isActive ? ' is-active' : '') + (isHovered ? ' is-hovered' : '')
                  }
                  data-row-index={rowIndex}
                  aria-pressed={isActive}
                  aria-label={t(`定位段落 #${rowIndex + 1}`, `Jump to segment #${rowIndex + 1}`)}
                  title={`#${rowIndex + 1}`}
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`,
                  }}
                  onMouseEnter={() => onHoverRow?.(rowIndex)}
                  onMouseLeave={() => onHoverRow?.(null)}
                  onFocus={() => onHoverRow?.(rowIndex)}
                  onBlur={() => onHoverRow?.(null)}
                  onClick={() => onSelectRow?.(rowIndex)}
                />
              )
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <div class="preview">
      <div class="preview-toolbar">
        {hasBoxes && (
          <Tabs
            value={effectiveView}
            label={t('图片预览', 'Image preview')}
            items={[
              ['source', t('原图', 'Original')],
              ['translated', t('译图', 'Overlay')],
              ['compare', t('对比', 'Compare')],
            ]}
            onSelect={setView}
          />
        )}
        <div class="preview-controls">
          <div class="zoom-controls" role="group" aria-label={t('缩放预览', 'Preview zoom')}>
            <button
              type="button"
              class="icon-button"
              disabled={zoom === 'fit'}
              title={t('缩小', 'Zoom out')}
              aria-label={t('缩小', 'Zoom out')}
              onClick={() => setZoom((z) => stepZoom(z, -1))}
            >
              <ZoomOut size={15} />
            </button>
            {ZOOM_STEPS.map((level) => (
              <button
                key={String(level)}
                type="button"
                class="zoom-pill"
                aria-pressed={zoom === level}
                onClick={() => setZoom(level)}
              >
                {level === 'fit' ? t('适应', 'Fit') : Math.round(level * 100) + '%'}
              </button>
            ))}
            <button
              type="button"
              class="icon-button"
              disabled={zoom === 2}
              title={t('放大', 'Zoom in')}
              aria-label={t('放大', 'Zoom in')}
              onClick={() => setZoom((z) => stepZoom(z, 1))}
            >
              <ZoomIn size={15} />
            </button>
          </div>
          {onToggleWide && (
            <button
              type="button"
              class="icon-button"
              aria-pressed={widePreview}
              title={
                widePreview
                  ? t('恢复等宽分栏', 'Reset equal split')
                  : t('加宽预览栏', 'Widen preview pane')
              }
              aria-label={
                widePreview
                  ? t('恢复等宽分栏', 'Reset equal split')
                  : t('加宽预览栏', 'Widen preview pane')
              }
              onClick={onToggleWide}
            >
              <Columns2 size={15} />
            </button>
          )}
          {needsOverlay && overlay && (
            <div class="preview-export-actions">
              <button
                type="button"
                class="link"
                title={t('复制译图 PNG', 'Copy overlay PNG')}
                onClick={() => void copyOverlayPng()}
              >
                <Copy size={14} /> {t('复制 PNG', 'Copy PNG')}
              </button>
              <a href={overlay} download={name + '-' + page + '.png'} class="link">
                <Download size={15} /> PNG
              </a>
            </div>
          )}
        </div>
      </div>
      {image ? (
        effectiveView === 'compare' ? (
          <div class="preview-compare">
            <div class="preview-compare-col">
              <div class="preview-caption">{t('原图', 'Original')}</div>
              <div
                ref={sourcePaneRef}
                class="preview-viewport"
                data-compare-pane="source"
                onScroll={() => syncCompareScroll('source')}
              >
                {renderCanvas(image, t('原文件预览', 'Original preview'), true)}
              </div>
            </div>
            <div class="preview-compare-col">
              <div class="preview-caption">{t('译图', 'Overlay')}</div>
              <div
                ref={overlayPaneRef}
                class="preview-viewport"
                data-compare-pane="overlay"
                onScroll={() => syncCompareScroll('overlay')}
              >
                {renderCanvas(overlay || image, t('译文叠加预览', 'Translated overlay preview'), false)}
              </div>
            </div>
          </div>
        ) : (
          <div class="preview-viewport">
            {renderCanvas(
              effectiveView === 'translated' ? overlay || image : image,
              effectiveView === 'translated'
                ? t('译文叠加预览', 'Translated overlay preview')
                : t('原文件预览', 'File preview'),
              true,
            )}
          </div>
        )
      ) : (
        <div class="preview-loading">
          <LoaderCircle size={21} class="spin" />
        </div>
      )}
    </div>
  )
}

export function Documents({
  token,
  images,
  active,
  onSessionChange,
}: {
  token?: string
  images: boolean
  active: boolean
  onSessionChange?: (active: boolean) => void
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
  const [dragging, drag] = useState(false)
  const [printing, print] = useState(false)
  const [activeRow, setActiveRow] = useState<number | null>(null)
  const [hoveredRow, setHoveredRow] = useState<number | null>(null)
  const [previewScrollSignal, setPreviewScrollSignal] = useState<{ index: number; seq: number } | null>(
    null,
  )
  const [splitRatio, setSplitRatio] = useState(50)
  const picker = useRef<HTMLInputElement>(null)
  const group = useRef('')
  const parsing = useRef<AbortController>(null)
  const langPair = useRef<[typeof s.source, typeof s.target]>([s.source, s.target])
  const splitViewRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const scrollSeq = useRef(0)
  const busy = status !== 'idle' || editing !== undefined
  const rows = model?.rows ?? emptyRows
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
  const done = useMemo(() => values.filter(Boolean).length, [values])
  const keepAlive = status !== 'idle' || editing !== undefined || done > 0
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
    setActiveRow(null)
    setHoveredRow(null)
    setPreviewScrollSignal(null)
    go(1)
  }
  useEffect(() => {
    setActiveRow(null)
    setHoveredRow(null)
    setPreviewScrollSignal(null)
  }, [page, model])
  async function copyText(text: string, successMessage: string) {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      toast(successMessage)
    } catch {
      toast(t('复制失败，请手动选中复制。', 'Copy failed. Select the text to copy manually.'), true)
    }
  }
  function selectRowFromPreview(index: number) {
    setActiveRow(index)
    rowRefs.current.get(index)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
  }
  function selectRowFromList(index: number) {
    setActiveRow(index)
    scrollSeq.current += 1
    setPreviewScrollSignal({ index, seq: scrollSeq.current })
  }
  function clampSplit(value: number) {
    return Math.max(35, Math.min(75, Math.round(value)))
  }
  function startSplitDrag(e: PointerEvent) {
    const container = splitViewRef.current
    if (!container) return
    e.preventDefault()
    const rect = container.getBoundingClientRect()
    if (rect.width <= 0) return
    const update = (clientX: number) => {
      const pct = ((clientX - rect.left) / rect.width) * 100
      setSplitRatio(clampSplit(pct))
    }
    const onMove = (ev: PointerEvent) => update(ev.clientX)
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  function close() {
    reset()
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
    const hasWork = status === 'translate' || done > 0 || editing !== undefined || Boolean(draft.trim())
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
    reset()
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
      setValues(Array(parsed.rows.length).fill(''))
    } catch (e) {
      if (!controller.signal.aborted)
        setFailure(explain(codeOf(e) === 'failed' ? 'invalid' : e, s.locale))
    } finally {
      if (!controller.signal.aborted) setStatus('idle')
    }
  }

  async function start(onlyPage = false) {
    if (!model || busy) return
    const id = (group.current = newGroup())
    const work = (onlyPage ? visible : indexed).filter(({ i }) => !values[i])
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
          const previous = i > 0 && rows[i - 1].section === r.section ? rows[i - 1].source : undefined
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
          ? htmlExport(file.name, rows, values, mode, s.target)
          : exportAs === 'txt'
            ? asText(rows, values, mode)
            : await model.serialize(values, mode, s.target, signal)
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
                type="button"
                class="secondary copy-page-btn"
                disabled={!visible.length}
                title={t('复制本页内容', 'Copy current page')}
                onClick={() =>
                  void copyText(
                    pageCopyText(visible, values, mode),
                    t('本页内容已复制', 'Page text copied'),
                  )
                }
              >
                <Copy size={14} />
                {t('复制本页', 'Copy page')}
              </button>
              <button
                type="button"
                class="icon-button"
                disabled={page === 1 || editing !== undefined}
                title={t('上一页', 'Previous')}
                onClick={() => go(page - 1)}
              >
                <ChevronLeft size={17} />
              </button>
              <span>
                {page} / {pages}
              </span>
              <button
                type="button"
                class="icon-button"
                title={t('下一页', 'Next')}
                disabled={page === pages || editing !== undefined}
                onClick={() => go(page + 1)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          </div>
          <div
            ref={splitViewRef}
            class={'card doc-view' + (model.image ? ' split-view' : '')}
            style={model.image ? { '--split': splitRatio + '%' } : undefined}
          >
            {model.image && (
              <>
                <Preview
                  model={model}
                  page={page}
                  values={values}
                  name={base}
                  activeRow={activeRow}
                  hoveredRow={hoveredRow}
                  scrollSignal={previewScrollSignal}
                  onSelectRow={selectRowFromPreview}
                  onHoverRow={setHoveredRow}
                  widePreview={splitRatio > 50}
                  onToggleWide={() => setSplitRatio((r) => (r > 50 ? 50 : 66))}
                />
                <div
                  class="split-handle"
                  role="separator"
                  tabIndex={0}
                  aria-orientation="vertical"
                  aria-label={t('调整预览栏宽度', 'Resize preview pane')}
                  aria-valuemin={35}
                  aria-valuemax={75}
                  aria-valuenow={splitRatio}
                  title={t('拖动或按方向键调整预览宽度', 'Drag or use arrow keys to resize preview')}
                  onPointerDown={startSplitDrag}
                  onDblClick={() => setSplitRatio(50)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft') {
                      e.preventDefault()
                      setSplitRatio((r) => clampSplit(r - 5))
                    } else if (e.key === 'ArrowRight') {
                      e.preventDefault()
                      setSplitRatio((r) => clampSplit(r + 5))
                    } else if (e.key === 'Home') {
                      e.preventDefault()
                      setSplitRatio(35)
                    } else if (e.key === 'End') {
                      e.preventDefault()
                      setSplitRatio(75)
                    } else if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setSplitRatio((r) => (r > 50 ? 50 : 66))
                    }
                  }}
                />
              </>
            )}
            <div class="extracted">
              {!visible.length && (
                <div class="empty">{t('本页没有可翻译文字。', 'No text on this page.')}</div>
              )}
              {visible.map(({ r, i }) => (
                <div
                  class={
                    'doc-row' +
                    (activeRow === i ? ' is-active' : '') +
                    (hoveredRow === i ? ' is-hovered' : '')
                  }
                  key={i}
                  data-row-index={i}
                  ref={(el) => {
                    if (el) rowRefs.current.set(i, el)
                    else rowRefs.current.delete(i)
                  }}
                  onMouseEnter={() => setHoveredRow(i)}
                  onMouseLeave={() => setHoveredRow((cur) => (cur === i ? null : cur))}
                  onClick={(e) => {
                    const target = e.target as HTMLElement | null
                    if (target?.closest?.('button, textarea, a, input')) return
                    selectRowFromList(i)
                  }}
                >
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
                      {errors[i] && (
                        <button
                          type="button"
                          class="link"
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation()
                            void start(true)
                          }}
                        >
                          <RefreshCw size={14} />
                          {t('重试本页', 'Retry page')}
                        </button>
                      )}
                      {editing !== i && (
                        <>
                          <button
                            type="button"
                            class="icon-button"
                            title={
                              values[i] ? t('复制译文', 'Copy translation') : t('复制原文', 'Copy text')
                            }
                            aria-label={
                              values[i] ? t('复制译文', 'Copy translation') : t('复制原文', 'Copy text')
                            }
                            onClick={(e) => {
                              e.stopPropagation()
                              void copyText(
                                rowCopyText(r, values[i] ?? ''),
                                values[i]
                                  ? t('译文已复制', 'Translation copied')
                                  : t('原文已复制', 'Text copied'),
                              )
                            }}
                          >
                            <Copy size={15} />
                          </button>
                          <button
                            type="button"
                            class="icon-button"
                            title={t('校对译文', 'Edit translation')}
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation()
                              setEditing(i)
                              setDraft(values[i] || (markerList(r.source) ? r.source : ''))
                            }}
                          >
                            <Pencil size={15} />
                          </button>
                        </>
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
