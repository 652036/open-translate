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
  Copy,
  ZoomIn,
  ZoomOut,
  Columns2,
  Eye,
  EyeOff,
} from 'lucide-preact'
import { confirmProvider, rpc, type Handoff } from '../shared/messages'
import { releaseTranslators } from '../shared/native'
import { markerList } from '../shared/text-utils'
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
  outputRow,
  toBlob,
} from '../documents/model'
import { startBatchTranslation, type BatchTranslationHandle } from '../documents/runner'
import {
  canvasToBlob,
  createOverlayCache,
  DEFAULT_OVERLAY_STYLE,
  ocrLanguages,
  overlayBlob,
  overlayImage,
  renderOverlayToCanvas,
  type OCRLanguage,
  type OverlayAlign,
  type OverlayBackgroundMode,
  type OverlayFontFamily,
  type OverlayOptions,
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

const OVERLAY_INPUT_DEBOUNCE_MS = 80
const OVERLAY_TRANSLATE_THROTTLE_MS = 260
const OVERLAY_VALUE_BURST_MS = 60

function revokeBlobUrl(url: string) {
  if (
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url)
  }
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
  translating = false,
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
  rows?: Row[]
  muted?: ReadonlySet<number>
  style?: OverlayStyle
  onStyleChange?: (style: OverlayStyle) => void
  renderOverlay?: typeof overlayImage
  translating?: boolean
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
  const [overlayReady, setOverlayReady] = useState(false)
  const [exporting, setExporting] = useState<null | 'copy' | 'download'>(null)
  const [zoom, setZoom] = useState<ZoomLevel>('fit')
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null)
  const sourcePaneRef = useRef<HTMLDivElement>(null)
  const overlayPaneRef = useRef<HTMLDivElement>(null)
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null)
  const overlayCacheRef = useRef(createOverlayCache())
  const overlayBlobUrlRef = useRef('')
  const overlayRenderAbortRef = useRef<AbortController | null>(null)
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const overlayDirtyRef = useRef(false)
  const exportAbortRef = useRef<AbortController | null>(null)
  const continuousStyleKeyRef = useRef('')
  const lastContinuousRenderRef = useRef(0)
  const lastValueRenderRef = useRef(0)
  const syncingScroll = useRef<'source' | 'overlay' | null>(null)
  const boxRefs = useRef<Map<number, HTMLButtonElement>>(new Map())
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
  const effectiveView: PreviewView = hasBoxes ? view : 'source'
  const needsOverlay = effectiveView === 'translated' || effectiveView === 'compare'
  const useLiveCanvas = renderOverlay === overlayImage
  const pageValuesKey = JSON.stringify(pageValues)
  const pageMutedKey = JSON.stringify(pageMuted)
  const prevImageRef = useRef(image)
  const prevInputsRef = useRef({
    styleKey,
    pageValuesKey,
    pageMutedKey,
    effectiveView,
    translating,
  })

  function replaceOverlayUrl(next: string) {
    if (overlayBlobUrlRef.current && overlayBlobUrlRef.current !== next) {
      revokeBlobUrl(overlayBlobUrlRef.current)
    }
    overlayBlobUrlRef.current = next.startsWith('blob:') ? next : ''
    setOverlay(next)
  }

  function clearOverlayState() {
    if (overlayTimerRef.current !== null) {
      clearTimeout(overlayTimerRef.current)
      overlayTimerRef.current = null
    }
    overlayRenderAbortRef.current?.abort()
    overlayRenderAbortRef.current = null
    overlayDirtyRef.current = false
    replaceOverlayUrl('')
    setOverlayReady(false)
    if (overlayCanvasRef.current) overlayCanvasRef.current.width = 0
  }

  function buildOverlayOptions(signal?: AbortSignal): OverlayOptions {
    const custom = isCustomOverlayStyle(style) || pageMuted.some(Boolean)
    if (custom) return signal ? { style, muted: pageMuted, signal } : { style, muted: pageMuted }
    return signal ? { signal } : {}
  }

  useEffect(() => {
    return () => {
      if (overlayTimerRef.current !== null) clearTimeout(overlayTimerRef.current)
      overlayRenderAbortRef.current?.abort()
      exportAbortRef.current?.abort()
      overlayCacheRef.current.clear()
      if (overlayBlobUrlRef.current) {
        revokeBlobUrl(overlayBlobUrlRef.current)
        overlayBlobUrlRef.current = ''
      }
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    exportAbortRef.current?.abort()
    exportAbortRef.current = null
    setExporting(null)
    overlayCacheRef.current.clear()
    clearOverlayState()
    setImage('')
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
    if (prevImageRef.current !== image) {
      prevImageRef.current = image
      overlayCacheRef.current.clear()
      clearOverlayState()
    }
  }, [image])

  useEffect(() => {
    if (!hasBoxes) {
      clearOverlayState()
      if (view !== 'source') setView('source')
    }
  }, [hasBoxes, view])

  useEffect(() => {
    const prev = prevInputsRef.current
    const styleChanged = prev.styleKey !== styleKey
    const valuesChanged = prev.pageValuesKey !== pageValuesKey
    const mutedChanged = prev.pageMutedKey !== pageMutedKey
    const viewChanged = prev.effectiveView !== effectiveView
    const finishedTranslating = prev.translating && !translating
    prevInputsRef.current = { styleKey, pageValuesKey, pageMutedKey, effectiveView, translating }
    const isContinuousStyle = styleChanged && continuousStyleKeyRef.current === styleKey

    if (overlayTimerRef.current !== null) {
      clearTimeout(overlayTimerRef.current)
      overlayTimerRef.current = null
    }
    if (!image || !needsOverlay || !hasBoxes) {
      overlayRenderAbortRef.current?.abort()
      overlayRenderAbortRef.current = null
      return
    }
    if (
      finishedTranslating &&
      !valuesChanged &&
      !mutedChanged &&
      !styleChanged &&
      !viewChanged &&
      !overlayDirtyRef.current
    ) {
      return
    }

    overlayDirtyRef.current = true
    const now = Date.now()
    let delay = 0
    if (!viewChanged && !finishedTranslating && !mutedChanged) {
      if (isContinuousStyle) {
        const since = now - lastContinuousRenderRef.current
        if (since < OVERLAY_INPUT_DEBOUNCE_MS) {
          delay = OVERLAY_INPUT_DEBOUNCE_MS
        }
      } else if (
        valuesChanged &&
        (translating || now - lastValueRenderRef.current < OVERLAY_VALUE_BURST_MS)
      ) {
        const windowMs = translating ? OVERLAY_TRANSLATE_THROTTLE_MS : OVERLAY_VALUE_BURST_MS
        const since = now - lastValueRenderRef.current
        if (since < windowMs) {
          delay = Math.max(0, windowMs - since)
        }
      }
    }

    const scheduleRender = () => {
      overlayTimerRef.current = null
      const controller = new AbortController()
      overlayRenderAbortRef.current?.abort()
      overlayRenderAbortRef.current = controller
      const { signal } = controller
      const options = buildOverlayOptions(signal)
      if (isContinuousStyle) lastContinuousRenderRef.current = Date.now()
      if (valuesChanged || translating) lastValueRenderRef.current = Date.now()

      const task = useLiveCanvas
        ? (async () => {
            const canvas = overlayCanvasRef.current
            if (!canvas) return
            await renderOverlayToCanvas(
              canvas,
              image,
              pageEntries.rows,
              pageValues,
              !!model.layoutPdf,
              options,
              overlayCacheRef.current,
            )
            if (!signal.aborted) {
              overlayDirtyRef.current = false
              setOverlayReady(true)
            }
          })()
        : renderOverlay(image, pageEntries.rows, pageValues, !!model.layoutPdf, options).then((data) => {
            if (signal.aborted) {
              revokeBlobUrl(data)
              return
            }
            overlayDirtyRef.current = false
            replaceOverlayUrl(data)
          })

      task.catch((reason) => {
        if (!signal.aborted && codeOf(reason) !== 'cancelled') error(reason)
      })
    }

    overlayTimerRef.current = setTimeout(scheduleRender, delay)
    return () => {
      if (overlayTimerRef.current !== null) {
        clearTimeout(overlayTimerRef.current)
        overlayTimerRef.current = null
      }
      overlayRenderAbortRef.current?.abort()
    }
  }, [
    needsOverlay,
    effectiveView,
    image,
    pageEntries.rows,
    pageKey,
    pageValues,
    pageMuted,
    styleKey,
    hasBoxes,
    model.layoutPdf,
    renderOverlay,
    useLiveCanvas,
    translating,
  ])
  const updateStyle = (patch: Partial<OverlayStyle>, continuous = false) => {
    const next = { ...style, ...patch }
    continuousStyleKeyRef.current = continuous ? JSON.stringify(next) : ''
    onStyleChange?.(next)
  }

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

  async function exportOverlayBlob(signal: AbortSignal): Promise<Blob> {
    if (!image) throw new Error('invalid')
    if (useLiveCanvas) {
      const canvas = overlayCanvasRef.current
      if (!overlayDirtyRef.current && overlayReady && canvas && canvas.width > 0 && canvas.height > 0) {
        return canvasToBlob(canvas, 'image/png', signal)
      }
      return overlayBlob(
        image,
        pageEntries.rows,
        pageValues,
        !!model.layoutPdf,
        buildOverlayOptions(signal),
        overlayCacheRef.current,
      )
    }
    let url = overlay
    let temporary = false
    if (overlayDirtyRef.current || !url) {
      url = await renderOverlay(
        image,
        pageEntries.rows,
        pageValues,
        !!model.layoutPdf,
        buildOverlayOptions(signal),
      )
      temporary = true
    }
    try {
      if (signal.aborted) throw new Error('cancelled')
      if (url.startsWith('data:')) return dataUrlToBlob(url)
      const response = await fetch(url, { signal })
      return await response.blob()
    } finally {
      if (temporary) revokeBlobUrl(url)
    }
  }

  async function copyOverlayPng() {
    if (!image || !hasBoxes || exporting) return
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
    const controller = new AbortController()
    exportAbortRef.current?.abort()
    exportAbortRef.current = controller
    setExporting('copy')
    try {
      const blob = await exportOverlayBlob(controller.signal)
      if (controller.signal.aborted) return
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
      if (!controller.signal.aborted) toast(t('译图已复制', 'Overlay image copied'))
    } catch (reason) {
      if (!controller.signal.aborted && codeOf(reason) !== 'cancelled') {
        toast(
          t(
            '复制图片失败，请检查剪贴板权限或使用 PNG 下载。',
            'Failed to copy image. Check clipboard permissions or download PNG.',
          ),
          true,
        )
      }
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null
        setExporting(null)
      }
    }
  }

  async function downloadOverlayPng() {
    if (!image || !hasBoxes || exporting) return
    const controller = new AbortController()
    exportAbortRef.current?.abort()
    exportAbortRef.current = controller
    setExporting('download')
    try {
      const blob = await exportOverlayBlob(controller.signal)
      if (!controller.signal.aborted) download(blob, name + '-' + page + '.png')
    } catch (reason) {
      if (!controller.signal.aborted && codeOf(reason) !== 'cancelled') error(reason)
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null
        setExporting(null)
      }
    }
  }

  function renderCanvas(src: string, alt: string, trackRefs: boolean, showLiveOverlay = false) {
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
        {showLiveOverlay && useLiveCanvas && (
          <canvas
            ref={overlayCanvasRef}
            class={'preview-overlay-canvas' + (overlayReady ? ' is-ready' : '')}
            aria-hidden="true"
          />
        )}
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
          {needsOverlay && hasBoxes && (
            <div class="preview-export-actions">
              <button
                type="button"
                class="link"
                disabled={exporting !== null || !image}
                aria-busy={exporting === 'copy' ? 'true' : undefined}
                title={t('复制译图 PNG', 'Copy overlay PNG')}
                onClick={() => void copyOverlayPng()}
              >
                {exporting === 'copy' ? <LoaderCircle size={14} class="spin" /> : <Copy size={14} />}{' '}
                {t('复制 PNG', 'Copy PNG')}
              </button>
              <a
                href="#download-png"
                class="link"
                aria-disabled={exporting !== null || !image ? 'true' : undefined}
                aria-busy={exporting === 'download' ? 'true' : undefined}
                title={t('下载译图 PNG', 'Download overlay PNG')}
                onClick={(e) => {
                  e.preventDefault()
                  void downloadOverlayPng()
                }}
              >
                {exporting === 'download' ? (
                  <LoaderCircle size={15} class="spin" />
                ) : (
                  <Download size={15} />
                )}{' '}
                PNG
              </a>
            </div>
          )}
        </div>
      </div>
      {hasBoxes && needsOverlay && onStyleChange && (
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
                onInput={(e) => updateStyle({ opacity: Number(e.currentTarget.value) }, true)}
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
              onInput={(e) => updateStyle({ backgroundColor: e.currentTarget.value }, true)}
            />
          </label>
          <label class="overlay-style-field overlay-style-color" title={t('自定义字色', 'Text color')}>
            <span>{t('字色', 'Ink')}</span>
            <input
              type="color"
              aria-label={t('自定义字色', 'Text color')}
              value={style.textColor ?? '#111111'}
              onInput={(e) => updateStyle({ textColor: e.currentTarget.value }, true)}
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
                {renderCanvas(
                  useLiveCanvas ? image : overlay || image,
                  t('译文叠加预览', 'Translated overlay preview'),
                  false,
                  true,
                )}
              </div>
            </div>
          </div>
        ) : (
          <div class="preview-viewport">
            {renderCanvas(
              effectiveView === 'translated' ? (useLiveCanvas ? image : overlay || image) : image,
              effectiveView === 'translated'
                ? t('译文叠加预览', 'Translated overlay preview')
                : t('原文件预览', 'File preview'),
              true,
              effectiveView === 'translated',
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
  const [activeRow, setActiveRow] = useState<number | null>(null)
  const [hoveredRow, setHoveredRow] = useState<number | null>(null)
  const [previewScrollSignal, setPreviewScrollSignal] = useState<{ index: number; seq: number } | null>(
    null,
  )
  const [splitRatio, setSplitRatio] = useState(50)
  const picker = useRef<HTMLInputElement>(null)
  const runner = useRef<BatchTranslationHandle | null>(null)
  const parsing = useRef<AbortController>(null)
  const langPair = useRef<[typeof s.source, typeof s.target]>([s.source, s.target])
  const splitViewRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const scrollSeq = useRef(0)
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

  function stop(flush = false) {
    parsing.current?.abort()
    runner.current?.stop({ flush })
    runner.current = null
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
    stop(false)
    setEditing(undefined)
    setDraft('')
    setEditingSource(undefined)
    setSourceDraft('')
    setFailure('')
    setValues([])
    setErrors({})
    setActiveRow(null)
    setHoveredRow(null)
    setPreviewScrollSignal(null)
    setStale(new Set())
    if (clearDocumentEdits) {
      setSourceEdits({})
      setMuted(new Set())
      setOverlayStyle(DEFAULT_OVERLAY_STYLE)
    }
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
  function resizeSplit(clientX: number) {
    const rect = splitViewRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    setSplitRatio(clampSplit(((clientX - rect.left) / rect.width) * 100))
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
    stop(false)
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
    if (runner.current) stop(false)
  }, [s.provider, s.connectionId])
  useEffect(() => () => model?.dispose?.(), [model])
  useEffect(
    () => () => {
      parsing.current?.abort()
      runner.current?.stop({ flush: false })
      runner.current = null
    },
    [],
  )
  useEffect(() => () => releaseTranslators(), [s.provider])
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

  async function start(onlyPage = false, single?: number) {
    if (!model || busy) return
    const indices = (onlyPage ? visible : indexed)
      .filter(
        ({ i }) =>
          (single === undefined || single === i) && !muted.has(i) && (!values[i] || stale.has(i)),
      )
      .map(({ i }) => i)
    if (!indices.length) return
    // Retain the last result while edits are pending. A stopped or failed
    // retranslation must not erase a user's reviewed output.
    const initialValues = values.slice()
    for (const i of indices) initialValues[i] = ''
    setStatus('translate')
    setFailure('')
    const handle = startBatchTranslation({
      settings: s,
      rows,
      indices,
      previousSource,
      initialValues,
      initialErrors: errors,
      concurrency: s.provider === 'native' ? 1 : 3,
      throttleMs: 130,
      prepare: config.approved
        ? undefined
        : async () => {
            await confirmProvider(s)
            await reload()
          },
      onCommit: (snapshot) => {
        const next = snapshot.values.slice()
        const remainingStale = new Set(stale)
        for (const i of indices) {
          if (next[i]) remainingStale.delete(i)
          else next[i] = values[i] ?? ''
        }
        setValues(next)
        setStale(remainingStale)
        setErrors(snapshot.errors)
      },
      onFatal: (e) => {
        setFailure(explain(e, s.locale))
      },
    })
    runner.current = handle
    try {
      const result = await handle.promise
      if (runner.current !== handle) return
      if (
        !result.stopped &&
        !result.halted &&
        !Object.keys(result.errors).some((key) => !muted.has(Number(key))) &&
        activeCount > 0 &&
        rows.every((_, i) => muted.has(i) || Boolean(result.values[i]))
      )
        toast(t('翻译完成，可以导出了。', 'Translation complete. Ready to export.'))
    } finally {
      if (runner.current === handle) {
        runner.current = null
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
                  <button class="secondary" onClick={() => stop(true)}>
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
                type="button"
                class="secondary copy-page-btn"
                disabled={!visible.length}
                title={t('复制本页内容', 'Copy current page')}
                onClick={() =>
                  void copyText(
                    pageCopyText(
                      visible.filter(({ i }) => !muted.has(i)),
                      values,
                      mode,
                    ),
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
                type="button"
                class="icon-button"
                title={t('下一页', 'Next')}
                disabled={page === pages || editing !== undefined || editingSource !== undefined}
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
                  rows={rows}
                  muted={muted}
                  style={overlayStyle}
                  onStyleChange={setOverlayStyle}
                  translating={status === 'translate'}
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
                  onPointerDown={(e) => {
                    if (e.button !== 0 || !e.isPrimary) return
                    e.currentTarget.setPointerCapture(e.pointerId)
                  }}
                  onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) resizeSplit(e.clientX)
                  }}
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
              {visible.map(({ r, i }) => {
                const isMuted = muted.has(i)
                const isStale = stale.has(i)
                const canTranslateRow =
                  !isMuted &&
                  editing !== i &&
                  editingSource !== i &&
                  (isStale || (Object.hasOwn(sourceEdits, i) && !values[i]))
                return (
                  <div
                    class={
                      'doc-row' +
                      (isMuted ? ' muted' : '') +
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
                        {isMuted ? (
                          <span class="row-badge muted">{t('已忽略', 'Muted')}</span>
                        ) : isStale ? (
                          <span class="row-badge stale">{t('原文已改', 'Stale')}</span>
                        ) : null}
                      </small>
                      <div class="actions">
                        {!isMuted && editing !== i && editingSource !== i && (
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
                        )}
                        {errors[i] && !isMuted && (
                          <button class="link" disabled={busy} onClick={() => start(true)}>
                            <RefreshCw size={14} />
                            {t('重试本页', 'Retry page')}
                          </button>
                        )}
                        {canTranslateRow && (
                          <button class="link" disabled={busy} onClick={() => start(false, i)}>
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
                <button class="secondary" onClick={() => stop(false)}>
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
