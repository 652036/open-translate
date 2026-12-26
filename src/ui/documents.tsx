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
  ChevronUp,
  ChevronDown,
  RotateCcw,
  Square,
  ScanLine,
  Languages,
  X,
  ShieldCheck,
  ArrowRight,
  RefreshCw,
  Archive,
  Plus,
  Trash2,
} from 'lucide-preact'
import { confirmProvider, newGroup, cancel, rpc, translate, type Handoff } from '../shared/messages'
import { markerList } from '../shared/text'
import { explain, codeOf } from '../shared/errors'
import { accepted, fileType, parseFile, transferredFile } from '../documents'
import { type DocumentModel, type Mode, type Row, asText, htmlExport, toBlob } from '../documents/model'
import { ocrLanguages, type OCRLanguage, overlayImage } from '../documents/vision'
import {
  type BatchItem,
  ThroughputTracker,
  completedSegments,
  countChars,
  enqueueFiles,
  estimateTokens,
  formatCost,
  formatCount,
  formatEta,
  isImageExt,
  isItemPending,
  itemHasWork,
  moveQueueItem,
  parseRateInput,
  removeQueueItem,
  summarizeQueue,
  updateQueueItem,
} from '../documents/batch'
import { dataUrlToBytes, outputToBytes, pack, uniqueEntryName, type ZipEntry } from '../documents/zip'
import { download, Pair, Processing, ServicePicker, Tabs, useSession } from './common'

function display(row: Row, value: string) {
  return row.display?.(value) ?? value
}
const sample =
  '1\n00:00:01,000 --> 00:00:03,500\nHave you ever watched a city wake up?\n\n2\n00:00:04,000 --> 00:00:07,200\nThe first tram glides through quiet streets.\n\n3\n00:00:08,000 --> 00:00:10,000\nThen the baker opens the door.\n'

const emptyRows: Row[] = []
const emptyValues: string[] = []
const emptyErrors: Record<number, string> = {}
const stopBatchCodes = new Set(['key', 'permission', 'consent', 'http:401', 'http:403', 'http:456'])

function cachedImageModel(file: File, rows: Row[]): DocumentModel {
  let objectUrl: string | undefined
  return {
    rows,
    pages: 1,
    image: async () => {
      if (!objectUrl) objectUrl = URL.createObjectURL(file)
      return objectUrl
    },
    dispose: () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
        objectUrl = undefined
      }
    },
    serialize: (values, mode) => asText(rows, values, mode),
  }
}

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

export function Preview({
  model,
  page,
  values,
  name,
  renderOverlay = overlayImage,
}: {
  model: DocumentModel
  page: number
  values: string[]
  name: string
  renderOverlay?: typeof overlayImage
}) {
  const { t, error } = useSession()
  const [image, setImage] = useState('')
  const [view, setView] = useState<'source' | 'translated'>('source')
  const [overlay, setOverlay] = useState('')
  const pageEntries = useMemo(() => pageOverlayEntries(model.rows, page), [model.rows, page])
  const pageKey = pageOverlaySignature(pageEntries.indices, values)
  const pageValues = useMemo(
    () => pageEntries.indices.map((i) => values[i] ?? ''),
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
      renderOverlay(image, pageEntries.rows, pageValues, !!model.layoutPdf)
        .then((data) => {
          if (active) setOverlay(data)
        })
        .catch(error)
    }
    return () => {
      active = false
    }
  }, [view, image, pageEntries.rows, pageValues, hasBoxes, model.layoutPdf, renderOverlay])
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
  onSessionChange,
}: {
  token?: string
  images: boolean
  active: boolean
  onSessionChange?: (active: boolean) => void
}) {
  const { s, t, error, save, reload, config, toast } = useSession()
  const [queue, setQueueState] = useState<BatchItem[]>([])
  const [activeId, setActiveIdState] = useState<string>()
  const [model, setModel] = useState<DocumentModel>()
  const [transfer, receive] = useState<Handoff>()
  const [ocr, changeOCR] = useState<OCRLanguage>('eng')
  const [force, forceOCR] = useState(false)
  const [status, setStatus] = useState<'idle' | 'parse' | 'translate' | 'export'>('idle')
  const [exportKind, setExportKind] = useState<'single' | 'zip' | 'pdf'>('single')
  const [progress, setProgress] = useState(0)
  const [failure, setFailure] = useState('')
  const [page, go] = useState(1)
  const [mode, setMode] = useState<Mode>('dual')
  const [exportAs, selectExport] = useState('original')
  const [editing, setEditing] = useState<number>()
  const [draft, setDraft] = useState('')
  const [dragging, drag] = useState(false)
  const [printing, print] = useState(false)
  const [rateInput, setRateInput] = useState('')
  const [eta, setEta] = useState<{ active: number | null; queue: number | null } | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const group = useRef('')
  const parsing = useRef<AbortController | null>(null)
  const preparse = useRef<AbortController | null>(null)
  const queueRef = useRef<BatchItem[]>([])
  const activeIdRef = useRef<string | undefined>(undefined)
  const modelRef = useRef<DocumentModel | undefined>(undefined)
  const langPair = useRef<[typeof s.source, typeof s.target]>([s.source, s.target])
  const tracker = useRef(new ThroughputTracker())

  function setQueue(updater: BatchItem[] | ((prev: BatchItem[]) => BatchItem[])) {
    const next = typeof updater === 'function' ? updater(queueRef.current) : updater
    queueRef.current = next
    setQueueState(next)
  }
  function setActiveId(id: string | undefined) {
    activeIdRef.current = id
    setActiveIdState(id)
  }
  function updateActiveModel(next: DocumentModel | undefined) {
    modelRef.current = next
    setModel(next)
  }

  const activeItem = useMemo(() => queue.find((item) => item.id === activeId), [queue, activeId])
  const file = activeItem?.file
  const values = activeItem?.translations ?? emptyValues
  const errors = activeItem?.errors ?? emptyErrors
  const busy = status !== 'idle' || editing !== undefined
  const rows = model?.rows ?? activeItem?.rows ?? emptyRows
  const indexed = useMemo(() => rows.map((r, i) => ({ r, i })), [rows])
  const pages = model?.pages ?? Math.max(1, Math.ceil(rows.length / 24))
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
  const unitRate = useMemo(() => parseRateInput(rateInput), [rateInput])
  const summary = useMemo(
    () => summarizeQueue(queue, s.provider, unitRate),
    [queue, s.provider, unitRate],
  )
  const completedCount = useMemo(
    () => queue.filter((item) => completedSegments(item) > 0 && (item.rows?.length ?? 0) > 0).length,
    [queue],
  )
  const pendingQueueCount = useMemo(
    () =>
      queue.filter(
        (item) =>
          item.status === 'queued' ||
          item.status === 'ready' ||
          (item.status === 'done' && completedSegments(item) < item.segmentCount),
      ).length,
    [queue],
  )
  const anyWork = useMemo(() => queue.some(itemHasWork), [queue])
  const keepAlive = status !== 'idle' || editing !== undefined || anyWork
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
    parsing.current = null
    preparse.current?.abort()
    preparse.current = null
    if (group.current) cancel(group.current)
    group.current = ''
    setEta(null)
    setStatus('idle')
  }

  function saveEdit(i: number) {
    if (!activeItem) return
    const text = draft.trim()
    if (!text) return error('empty')
    if (markerList(rows[i].source) !== markerList(text)) return error('markers')
    const next = values.slice()
    next[i] = text
    const remaining = { ...errors }
    delete remaining[i]
    setQueue((items) =>
      updateQueueItem(items, activeItem.id, (item) => ({
        ...item,
        translations: next,
        errors: remaining,
        dirty: true,
        status:
          item.segmentCount > 0 && next.filter(Boolean).length === item.segmentCount ? 'done' : 'ready',
      })),
    )
    setEditing(undefined)
    setDraft('')
  }

  function resetActive() {
    stop()
    setEditing(undefined)
    setDraft('')
    setFailure('')
    go(1)
    if (!activeIdRef.current) return
    const targetId = activeIdRef.current
    setQueue((items) =>
      updateQueueItem(items, targetId, (item) => ({
        ...item,
        translations: item.segmentCount ? Array(item.segmentCount).fill('') : [],
        errors: {},
        error: undefined,
        dirty: false,
        status: item.rows ? 'ready' : 'queued',
      })),
    )
  }

  function resetAllTranslations() {
    stop()
    setEditing(undefined)
    setDraft('')
    setFailure('')
    go(1)
    setQueue((items) =>
      items.map((item) => ({
        ...item,
        translations: item.segmentCount ? Array(item.segmentCount).fill('') : [],
        errors: {},
        error: undefined,
        dirty: false,
        status: item.rows ? 'ready' : 'queued',
      })),
    )
  }

  function clearQueue(skipConfirm = false) {
    if (
      !skipConfirm &&
      (anyWork || editing !== undefined) &&
      !confirm(
        t(
          '清空队列会移除当前译文和校对内容，继续吗？',
          'Clearing the queue removes current translations and edits. Continue?',
        ),
      )
    )
      return
    stop()
    setEditing(undefined)
    setDraft('')
    setFailure('')
    go(1)
    setQueue([])
    setActiveId(undefined)
    updateActiveModel(undefined)
    receive(undefined)
  }

  function close() {
    const current = queueRef.current
    if (current.length <= 1) {
      clearQueue(true)
      return
    }
    if (activeIdRef.current) void removeItem(activeIdRef.current, true)
  }

  async function openItem(id: string, forceReparse = false) {
    const target = queueRef.current.find((item) => item.id === id)
    if (!target) return
    parsing.current?.abort()
    setEditing(undefined)
    setDraft('')
    setFailure('')
    go(1)
    setActiveId(id)
    updateActiveModel(undefined)

    if (!forceReparse && target.status === 'error' && !target.rows) {
      setFailure(target.error || '')
      return
    }
    if (!forceReparse && target.rows && isImageExt(target.ext)) {
      const rebuilt = cachedImageModel(target.file, target.rows)
      updateActiveModel(rebuilt)
      selectExport('original')
      return
    }

    setStatus('parse')
    setProgress(0)
    const controller = new AbortController()
    parsing.current = controller
    setQueue((items) =>
      updateQueueItem(items, id, (item) => ({ ...item, status: 'parsing', error: undefined })),
    )
    try {
      const parsed = await parseFile(
        target.file,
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
      const chars = countChars(parsed.rows)
      const tokens = estimateTokens(parsed.rows)
      setQueue((items) =>
        updateQueueItem(items, id, (item) => {
          const keepTranslations = !forceReparse && item.translations.length === parsed.rows.length
          const nextTranslations = keepTranslations
            ? item.translations
            : Array(parsed.rows.length).fill('')
          const doneNow = nextTranslations.filter(Boolean).length
          return {
            ...item,
            rows: parsed.rows,
            segmentCount: parsed.rows.length,
            charCount: chars,
            tokenCount: tokens,
            translations: nextTranslations,
            errors: keepTranslations ? item.errors : {},
            error: undefined,
            status: doneNow === parsed.rows.length ? 'done' : 'ready',
          }
        }),
      )
      updateActiveModel(parsed)
      selectExport(parsed.layoutPdf ? 'layout' : 'original')
    } catch (e) {
      if (!controller.signal.aborted) {
        const msg = explain(codeOf(e) === 'failed' ? 'invalid' : e, s.locale)
        setFailure(msg)
        setQueue((items) =>
          updateQueueItem(items, id, (item) => ({
            ...item,
            status: 'error',
            error: msg,
          })),
        )
      }
    } finally {
      if (parsing.current === controller) parsing.current = null
      if (!controller.signal.aborted) setStatus('idle')
    }
  }

  async function preparseLightweight(ids: string[]) {
    if (!ids.length) return
    const controller = new AbortController()
    preparse.current?.abort()
    preparse.current = controller
    try {
      for (const id of ids) {
        if (controller.signal.aborted) return
        if (activeIdRef.current === id) continue
        const item = queueRef.current.find((entry) => entry.id === id)
        if (!item || item.heavy || item.rows || item.status !== 'queued') continue
        try {
          const parsed = await parseFile(item.file, ocr, () => {}, controller.signal, force)
          const rowsCopy = parsed.rows
          parsed.dispose?.()
          if (controller.signal.aborted) return
          const chars = countChars(rowsCopy)
          const tokens = estimateTokens(rowsCopy)
          setQueue((items) =>
            updateQueueItem(items, id, (entry) => ({
              ...entry,
              rows: rowsCopy,
              segmentCount: rowsCopy.length,
              charCount: chars,
              tokenCount: tokens,
              translations: Array(rowsCopy.length).fill(''),
              errors: {},
              error: undefined,
              status: 'ready',
            })),
          )
        } catch (e) {
          if (controller.signal.aborted) return
          const msg = explain(codeOf(e) === 'failed' ? 'invalid' : e, s.locale)
          setQueue((items) =>
            updateQueueItem(items, id, (entry) => ({
              ...entry,
              status: 'error',
              error: msg,
            })),
          )
        }
      }
    } finally {
      if (preparse.current === controller) preparse.current = null
    }
  }

  async function addFiles(list: File[]) {
    if (!list.length) return
    const hadActive = Boolean(activeIdRef.current && queueRef.current.length)
    const nextQueue = enqueueFiles(queueRef.current, list)
    const added = nextQueue.slice(queueRef.current.length)
    setQueue(nextQueue)
    receive(undefined)
    if (!hadActive && added.length) {
      await openItem(added[0].id)
      const restLightweight = added
        .slice(1)
        .filter((item) => !item.heavy)
        .map((item) => item.id)
      void preparseLightweight(restLightweight)
    } else {
      const lightweight = added.filter((item) => !item.heavy).map((item) => item.id)
      void preparseLightweight(lightweight)
    }
  }

  async function removeItem(id: string, skipConfirm = false) {
    if (status === 'translate' || status === 'export') return
    const target = queueRef.current.find((item) => item.id === id)
    if (!target) return
    if (
      !skipConfirm &&
      (target.dirty || (editing !== undefined && id === activeIdRef.current)) &&
      !confirm(
        t('移除该文件会丢失已校对内容，继续吗？', 'Removing this file discards manual edits. Continue?'),
      )
    )
      return
    const next = removeQueueItem(queueRef.current, id)
    setQueue(next)
    if (activeIdRef.current === id) {
      if (next.length) await openItem(next[0].id)
      else {
        setActiveId(undefined)
        updateActiveModel(undefined)
        setFailure('')
      }
    }
  }

  function reorderItem(id: string, delta: -1 | 1) {
    if (busy) return
    setQueue((items) => moveQueueItem(items, id, delta))
  }

  useEffect(() => {
    onSessionChange?.(keepAlive)
  }, [keepAlive, onSessionChange])
  useEffect(() => () => onSessionChange?.(false), [onSessionChange])
  useEffect(() => {
    const [prevSource, prevTarget] = langPair.current
    langPair.current = [s.source, s.target]
    if (!queueRef.current.length || (prevSource === s.source && prevTarget === s.target)) return
    const hasWork = status === 'translate' || anyWork || editing !== undefined || Boolean(draft.trim())
    stop()
    if (!hasWork) {
      resetAllTranslations()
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
      resetAllTranslations()
  }, [s.source, s.target])
  useEffect(() => {
    if (group.current) stop()
  }, [s.provider, s.connectionId])
  useEffect(() => () => model?.dispose?.(), [model])
  useEffect(
    () => () => {
      parsing.current?.abort()
      preparse.current?.abort()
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
      const pasted = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
      if (!busy && pasted.length) {
        e.preventDefault()
        void addFiles(pasted)
      }
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [active, busy])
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
    if (source instanceof File) {
      await addFiles([source])
      return
    }
    stop()
    setStatus('parse')
    setProgress(0)
    const controller = new AbortController()
    parsing.current = controller
    try {
      const downloaded = await transferredFile(source, controller.signal)
      if (controller.signal.aborted) return
      receive(undefined)
      await addFiles([downloaded])
    } catch (e) {
      if (!controller.signal.aborted) {
        setFailure(explain(codeOf(e) === 'failed' ? 'invalid' : e, s.locale))
        setStatus('idle')
      }
    } finally {
      if (parsing.current === controller) parsing.current = null
    }
  }

  function computeRemainingChars(
    currentId: string,
    currentRows: Row[],
    currentResults: string[],
    runIds: Set<string>,
  ) {
    let activeRem = 0
    for (let i = 0; i < currentRows.length; i++) {
      if (!currentResults[i]) activeRem += currentRows[i].source.length
    }
    let queueRem = activeRem
    for (const item of queueRef.current) {
      if (item.id === currentId || !runIds.has(item.id)) continue
      if (item.rows) {
        for (let i = 0; i < item.rows.length; i++) {
          if (!item.translations[i]) queueRem += item.rows[i].source.length
        }
      }
    }
    return { activeRem, queueRem }
  }

  async function start(onlyPage = false, retryId?: string) {
    if (busy || !queueRef.current.length) return
    if (onlyPage && (!activeItem || !modelRef.current)) return
    preparse.current?.abort()
    preparse.current = null

    const runItems = onlyPage
      ? [activeItem!]
      : retryId
        ? queueRef.current.filter((item) => item.id === retryId)
        : queueRef.current.filter(
            (item) =>
              item.status === 'queued' ||
              item.status === 'ready' ||
              (item.id === activeIdRef.current &&
                item.rows &&
                completedSegments(item) < item.rows.length),
          )
    if (!runItems.length) return

    const runIds = new Set(runItems.map((item) => item.id))
    const id = (group.current = newGroup())
    tracker.current.start()
    setStatus('translate')
    setFailure('')
    setEta({ active: null, queue: null })
    let fatalStop = false
    let completedAny = false

    try {
      if (!config.approved) {
        await confirmProvider(s)
        await reload()
      }

      for (const target of runItems) {
        if (group.current !== id || fatalStop) break
        const latest = queueRef.current.find((item) => item.id === target.id)
        if (!latest) continue

        let itemRows = latest.rows
        let transientModel: DocumentModel | undefined
        if (!itemRows || (retryId === latest.id && latest.status === 'error' && !latest.rows)) {
          const controller = new AbortController()
          parsing.current = controller
          setQueue((items) =>
            updateQueueItem(items, latest.id, (item) => ({
              ...item,
              status: 'parsing',
              error: undefined,
            })),
          )
          try {
            const parsed = await parseFile(latest.file, ocr, () => {}, controller.signal, force)
            if (controller.signal.aborted || group.current !== id) {
              parsed.dispose?.()
              break
            }
            itemRows = parsed.rows
            const chars = countChars(itemRows)
            const tokens = estimateTokens(itemRows)
            const isActiveNow = activeIdRef.current === latest.id
            if (isActiveNow) {
              updateActiveModel(parsed)
              selectExport(parsed.layoutPdf ? 'layout' : 'original')
            } else {
              transientModel = parsed
            }
            setQueue((items) =>
              updateQueueItem(items, latest.id, (item) => ({
                ...item,
                rows: itemRows,
                segmentCount: itemRows!.length,
                charCount: chars,
                tokenCount: tokens,
                translations:
                  item.translations.length === itemRows!.length
                    ? item.translations
                    : Array(itemRows!.length).fill(''),
                errors: {},
                error: undefined,
                status: 'translating',
              })),
            )
          } catch (e) {
            if (controller.signal.aborted || group.current !== id) break
            const msg = explain(codeOf(e) === 'failed' ? 'invalid' : e, s.locale)
            setQueue((items) =>
              updateQueueItem(items, latest.id, (item) => ({
                ...item,
                status: 'error',
                error: msg,
              })),
            )
            if (activeIdRef.current === latest.id) setFailure(msg)
            continue
          } finally {
            if (parsing.current === controller) parsing.current = null
          }
        }

        const current = queueRef.current.find((item) => item.id === latest.id)
        if (!current || !itemRows) {
          transientModel?.dispose?.()
          continue
        }

        const results =
          current.translations.length === itemRows.length
            ? current.translations.slice()
            : Array(itemRows.length).fill('')
        const failed: Record<number, string> = { ...current.errors }
        const allEntries = itemRows.map((r, i) => ({ r, i }))
        const scopeEntries = onlyPage && current.id === activeIdRef.current ? visible : allEntries
        const work = scopeEntries.filter(({ i }) => !results[i])

        if (!work.length) {
          transientModel?.dispose?.()
          setQueue((items) =>
            updateQueueItem(items, current.id, (item) => ({
              ...item,
              status: results.every(Boolean) ? 'done' : 'ready',
              error: undefined,
            })),
          )
          continue
        }

        setQueue((items) =>
          updateQueueItem(items, current.id, (item) => ({
            ...item,
            status: 'translating',
            error: undefined,
          })),
        )

        let next = 0
        let halt = false
        let itemError = ''
        let lastRender = 0
        const refresh = () => {
          const snapshot = results.slice()
          const errorSnapshot = { ...failed }
          setQueue((items) =>
            updateQueueItem(items, current.id, (item) => ({
              ...item,
              translations: snapshot,
              errors: errorSnapshot,
            })),
          )
          const { activeRem, queueRem } = computeRemainingChars(current.id, itemRows!, snapshot, runIds)
          setEta({
            active: tracker.current.etaSeconds(activeRem),
            queue: tracker.current.etaSeconds(queueRem),
          })
        }

        try {
          const worker = async () => {
            while (next < work.length && group.current === id && !halt) {
              const { r, i } = work[next++]
              const previous =
                i > 0 && itemRows![i - 1].section === r.section ? itemRows![i - 1].source : undefined
              try {
                const translated = await translate(s, r.source, id, { previous })
                if (group.current !== id) return
                results[i] = translated
                delete failed[i]
                tracker.current.record(r.source.length)
              } catch (e) {
                if (group.current !== id) return
                const code = codeOf(e)
                const msg = explain(e, s.locale)
                failed[i] = msg
                if (!['markers', 'length', 'empty'].includes(code)) {
                  halt = true
                  itemError = msg
                  if (stopBatchCodes.has(code)) fatalStop = true
                  if (group.current === id && activeIdRef.current === current.id) setFailure(msg)
                }
              }
              if (group.current === id && Date.now() - lastRender > 130) {
                refresh()
                lastRender = Date.now()
              }
            }
          }
          await Promise.all(Array.from({ length: s.provider === 'native' ? 1 : 3 }, worker))
        } finally {
          transientModel?.dispose?.()
        }

        if (group.current !== id) {
          setQueue((items) =>
            updateQueueItem(items, current.id, (item) => ({
              ...item,
              status:
                item.segmentCount > 0 && completedSegments(item) === item.segmentCount
                  ? 'done'
                  : 'ready',
            })),
          )
          break
        }

        const snapshot = results.slice()
        const errorSnapshot = { ...failed }
        const hasErrors = halt || Object.keys(errorSnapshot).length > 0
        const allDone = !hasErrors && snapshot.length > 0 && snapshot.every(Boolean)
        if (allDone) completedAny = true
        setQueue((items) =>
          updateQueueItem(items, current.id, (item) => ({
            ...item,
            translations: snapshot,
            errors: errorSnapshot,
            error: hasErrors ? itemError || Object.values(errorSnapshot)[0] : undefined,
            status: hasErrors ? 'error' : allDone ? 'done' : 'ready',
          })),
        )
        const { activeRem, queueRem } = computeRemainingChars(current.id, itemRows, snapshot, runIds)
        setEta({
          active: tracker.current.etaSeconds(activeRem),
          queue: tracker.current.etaSeconds(queueRem),
        })
      }

      if (group.current !== id) return
      const errored = queueRef.current.filter((item) => item.status === 'error').length
      if (completedAny && errored === 0 && queueRef.current.every((item) => item.status === 'done')) {
        toast(t('翻译完成，可以导出了。', 'Translation complete. Ready to export.'))
      } else if (errored > 0 && queueRef.current.length > 1) {
        toast(
          t(
            `队列已完成，${errored} 个文件出错，可单独重试。`,
            `Queue finished with ${errored} failed file(s). Retry them individually.`,
          ),
          true,
        )
      }
    } catch (e) {
      if (group.current === id) setFailure(explain(e, s.locale))
    } finally {
      if (group.current === id) {
        group.current = ''
        setEta(null)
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
      setExportKind('pdf')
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
        if (parsing.current === controller) parsing.current = null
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
    setExportKind('single')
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
      if (parsing.current === controller) parsing.current = null
      if (!signal.aborted) setStatus('idle')
    }
  }

  async function exportZip() {
    if (busy) return
    const exportable = queueRef.current.filter(
      (item) => completedSegments(item) > 0 && (item.rows?.length ?? 0) > 0,
    )
    if (!exportable.length) return
    const controller = new AbortController()
    parsing.current = controller
    const { signal } = controller
    setExportKind('zip')
    setStatus('export')
    setProgress(0)
    try {
      const used = new Set<string>()
      const entries: ZipEntry[] = []
      const suffix = mode === 'dual' ? 'bilingual' : s.target
      for (let idx = 0; idx < exportable.length; idx++) {
        if (signal.aborted) throw new Error('cancelled')
        const item = exportable[idx]
        const itemBase = `${item.name.replace(/\.[^.]+$/, '')}.${suffix}`
        const itemRows = item.rows!
        if (isImageExt(item.ext)) {
          const hasBoxes = itemRows.some((r, i) => r.box && item.translations[i])
          if (hasBoxes) {
            let url = ''
            let revoke = false
            try {
              if (item.id === activeIdRef.current && modelRef.current?.image) {
                url = await modelRef.current.image(1, signal)
              } else {
                url = URL.createObjectURL(item.file)
                revoke = true
              }
              const pngDataUrl = await overlayImage(url, itemRows, item.translations, false)
              if (signal.aborted) throw new Error('cancelled')
              entries.push({
                name: uniqueEntryName(used, itemBase, 'png'),
                data: dataUrlToBytes(pngDataUrl),
                store: true,
              })
            } finally {
              if (revoke && url) URL.revokeObjectURL(url)
            }
          } else {
            const output = asText(itemRows, item.translations, mode)
            entries.push({
              name: uniqueEntryName(used, itemBase, output.extension),
              data: outputToBytes(output),
            })
          }
        } else {
          let transient: DocumentModel | undefined
          try {
            const itemModel =
              item.id === activeIdRef.current && modelRef.current
                ? modelRef.current
                : (transient = await parseFile(item.file, ocr, () => {}, signal, force))
            const output =
              exportAs === 'html'
                ? htmlExport(item.name, itemModel.rows, item.translations, mode, s.target)
                : exportAs === 'txt'
                  ? asText(itemModel.rows, item.translations, mode)
                  : (exportAs === 'layout' || exportAs === 'raster') && itemModel.layoutPdf
                    ? await itemModel.layoutPdf(
                        item.translations,
                        mode,
                        () => {},
                        signal,
                        exportAs === 'layout',
                      )
                    : await itemModel.serialize(item.translations, mode, s.target, signal)
            if (signal.aborted) throw new Error('cancelled')
            entries.push({
              name: uniqueEntryName(used, itemBase, output.extension),
              data: outputToBytes(output),
              store: ['pdf', 'docx', 'pptx', 'xlsx', 'epub', 'png'].includes(output.extension),
            })
          } finally {
            transient?.dispose?.()
          }
        }
        if (!signal.aborted) setProgress((idx + 1) / exportable.length)
      }
      const archive = await pack(entries, signal)
      if (!signal.aborted) {
        download(new Blob([archive], { type: 'application/zip' }), 'open-translate-batch.zip')
      }
    } catch (e) {
      if (!signal.aborted && codeOf(e) !== 'cancelled') error(e)
    } finally {
      if (parsing.current === controller) parsing.current = null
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
    if (!activeItem || busy) return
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
    void openItem(activeItem.id, true)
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

  const statusLabel = (item: BatchItem) => {
    switch (item.status) {
      case 'queued':
        return t('排队中', 'Queued')
      case 'parsing':
        return t('解析中', 'Parsing')
      case 'ready':
        return t('就绪', 'Ready')
      case 'translating':
        return t('翻译中', 'Translating')
      case 'done':
        return t('已完成', 'Done')
      case 'error':
        return t('失败', 'Error')
    }
  }

  const showWorkbench =
    queue.length > 0 && (Boolean(model) || queue.length > 1 || status === 'translate')
  const showEmptyDropzone = queue.length === 0 && status !== 'parse'

  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('文件翻译', 'File translation')}</h1>
          <p>
            {t(
              '在本机提取文字，预览后再选择翻译。支持批量队列与 ZIP 导出。',
              'Extract text locally. Review it before translating. Supports batch queues and ZIP export.',
            )}
          </p>
        </div>
        <ServicePicker disabled={busy} />
      </div>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        accept={images ? '.png,.jpg,.jpeg,.webp,.bmp' : accepted}
        onChange={(e) => {
          const picked = Array.from(e.currentTarget.files ?? [])
          if (picked.length) void addFiles(picked)
          e.currentTarget.value = ''
        }}
      />
      {showEmptyDropzone ? (
        <section class="card stack" key="dropzone-card">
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
                const dropped = Array.from(e.dataTransfer?.files ?? [])
                if (dropped.length) void addFiles(dropped)
              }}
            >
              <span class="upload-symbol">{images ? <ScanLine size={32} /> : <FileUp size={34} />}</span>
              <strong>
                {images
                  ? t('拖放或粘贴图片（支持多选）', 'Drop or paste images')
                  : t('拖放文件到这里（支持多选）', 'Drop files here')}
              </strong>
              <small>
                {t(
                  '单个文件最大 40 MB，支持批量选择与粘贴截图',
                  'Up to 40 MB per file. Multiple files and pasted screenshots work too.',
                )}
              </small>
              <span class="choose-file">
                <Upload size={16} />
                {t('选择文件', 'Choose files')}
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
      ) : null}
      {status === 'parse' && !showWorkbench ? (
        <div class="card empty" key="parse-card">
          <LoaderCircle size={28} class="spin" />
          <b>{t('正在本机解析…', 'Processing on device…')}</b>
          <p>{file?.name}</p>
          <progress value={progress || undefined} max={1} />
          <button class="secondary" onClick={close}>
            {t('取消', 'Cancel')}
          </button>
        </div>
      ) : null}
      {failure ? (
        <div role="alert" class="warning" key="failure-alert">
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
      ) : null}
      {showWorkbench ? (
        <div
          class={'doc-work' + (dragging ? ' dragging' : '')}
          key="workbench"
          onDragOver={(e) => {
            e.preventDefault()
            if (!busy) drag(true)
          }}
          onDragLeave={() => drag(false)}
          onDrop={(e) => {
            e.preventDefault()
            drag(false)
            if (busy) return
            const dropped = Array.from(e.dataTransfer?.files ?? [])
            if (dropped.length) void addFiles(dropped)
          }}
        >
          <section class="card stack">
            <div class="row">
              <div class="filename">
                <FileText size={20} />
                <b title={file?.name}>{file?.name}</b>
              </div>
              <div class="button-group">
                <button
                  type="button"
                  class="secondary"
                  disabled={busy}
                  onClick={() => picker.current?.click()}
                >
                  <Plus size={15} />
                  {t('添加文件', 'Add files')}
                </button>
                <button
                  type="button"
                  class="icon-button"
                  title={t('关闭文件', 'Close file')}
                  disabled={status === 'translate' || status === 'export'}
                  onClick={close}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            {queue.length > 1 ? (
              <div class="batch-queue" aria-label={t('批量队列', 'Batch queue')}>
                <div class="row batch-queue-head">
                  <small>
                    {t(
                      `队列 ${summary.doneFiles}/${summary.fileCount} 个文件已完成`,
                      `Queue: ${summary.doneFiles}/${summary.fileCount} files done`,
                    )}
                  </small>
                  <button
                    type="button"
                    class="link"
                    disabled={status === 'translate' || status === 'export'}
                    onClick={() => clearQueue()}
                  >
                    <Trash2 size={14} />
                    {t('清空队列', 'Clear queue')}
                  </button>
                </div>
                <ul class="batch-list">
                  {queue.map((item, idx) => {
                    const itemDone = completedSegments(item)
                    const selected = item.id === activeId
                    const pending = isItemPending(item)
                    return (
                      <li
                        key={item.id}
                        class={
                          'batch-item' +
                          (selected ? ' active' : '') +
                          (item.status === 'error' ? ' has-error' : '')
                        }
                      >
                        <button
                          type="button"
                          class="batch-select"
                          disabled={busy && !selected}
                          onClick={() => void openItem(item.id)}
                        >
                          <span class="batch-name" title={item.name}>
                            {item.name}
                          </span>
                          <span class="batch-meta">
                            <span class={'batch-badge status-' + item.status}>{statusLabel(item)}</span>
                            {item.segmentCount > 0 ? (
                              <small>
                                {itemDone}/{item.segmentCount} {t('段', 'seg')} ·{' '}
                                {formatCount(item.charCount)} {t('字', 'chars')}
                              </small>
                            ) : (
                              <small>
                                {item.status === 'error' ? item.error : t('待解析', 'Pending parse')}
                              </small>
                            )}
                          </span>
                        </button>
                        <div class="batch-actions">
                          {item.status === 'error' ? (
                            <button
                              type="button"
                              class="link"
                              disabled={busy}
                              onClick={() => void start(false, item.id)}
                            >
                              <RefreshCw size={13} />
                              {t('重试', 'Retry')}
                            </button>
                          ) : null}
                          {pending && idx > 0 ? (
                            <button
                              type="button"
                              class="icon-button"
                              title={t('上移', 'Move up')}
                              disabled={busy}
                              onClick={() => reorderItem(item.id, -1)}
                            >
                              <ChevronUp size={15} />
                            </button>
                          ) : null}
                          {pending && idx < queue.length - 1 ? (
                            <button
                              type="button"
                              class="icon-button"
                              title={t('下移', 'Move down')}
                              disabled={busy}
                              onClick={() => reorderItem(item.id, 1)}
                            >
                              <ChevronDown size={15} />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            class="icon-button"
                            title={t('移除文件', 'Remove file')}
                            disabled={status === 'translate' || status === 'export'}
                            onClick={() => void removeItem(item.id)}
                          >
                            <X size={15} />
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ) : null}
            {model?.image ? (
              <details class="ocr-panel">
                <summary>
                  {t('识别设置', 'OCR settings')} · {ocrLanguages[ocr]}
                </summary>
                {ocrControls}
                {retryButton}
              </details>
            ) : null}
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
                    {model && pages > 1 ? (
                      <button
                        class="secondary"
                        disabled={busy || visible.every(({ i }) => values[i])}
                        onClick={() => start(true)}
                      >
                        {t('翻译本页', 'This page')}
                      </button>
                    ) : null}
                    {queue.length === 1 && done === rows.length && rows.length > 0 ? (
                      <button class="secondary" disabled={busy} onClick={resetActive}>
                        <RotateCcw size={16} />
                        {t('清空译文', 'Clear translations')}
                      </button>
                    ) : (
                      <button
                        class="primary"
                        disabled={busy || pendingQueueCount === 0}
                        onClick={() => start()}
                      >
                        <Languages size={17} />
                        {queue.length > 1
                          ? summary.doneSegments > 0
                            ? t('继续队列', 'Resume queue')
                            : t('翻译队列', 'Translate queue')
                          : done
                            ? t('继续翻译', 'Resume')
                            : t('翻译全文', 'Translate all')}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            <div class="workload-bar">
              <div class="row">
                <small>
                  <Processing provider={s.provider} />
                </small>
                <small class="workload-stats">
                  {done} / {rows.length} {t('段', 'segments')} · {formatCount(summary.totalChars)}{' '}
                  {t('字符', 'chars')}
                  {summary.isLlm ? ` · ~${formatCount(summary.totalTokens)} tokens` : ''}
                  {summary.pendingParseFiles > 0
                    ? t(
                        ` (+${summary.pendingParseFiles} 待解析)`,
                        ` (+${summary.pendingParseFiles} pending)`,
                      )
                    : ''}
                </small>
              </div>
              <div class="row workload-cost">
                <span class={'meter-badge' + (summary.metered ? ' metered' : ' free')}>
                  {summary.metered ? t('计费接口', 'Metered API') : t('免费 / 本地', 'Free / Local')}
                </span>
                {summary.metered ? (
                  <label class="rate-field">
                    <span>
                      {summary.unit === 'tokens'
                        ? t('单价 ($/1M tokens)', 'Rate ($/1M tokens)')
                        : t('单价 ($/1M 字符)', 'Rate ($/1M chars)')}
                    </span>
                    <input
                      key="unit-rate-input"
                      type="number"
                      min="0"
                      step="any"
                      class="control rate-input"
                      placeholder="0.00"
                      aria-label={
                        summary.unit === 'tokens'
                          ? t('每百万 tokens 费用', 'Cost per 1M tokens')
                          : t('每百万字符费用', 'Cost per 1M characters')
                      }
                      value={rateInput}
                      onInput={(e) => setRateInput(e.currentTarget.value)}
                    />
                    {summary.estimatedCost !== null ? (
                      <strong class="cost-estimate">
                        {t('预估 ', 'Est. ')}
                        {formatCost(summary.estimatedCost)}
                      </strong>
                    ) : null}
                  </label>
                ) : null}
                {status === 'translate' && eta ? (
                  <small class="eta-readout">
                    {t('剩余 ', 'ETA ')}
                    {formatEta(eta.active, s.locale)}
                    {queue.length > 1 ? t(' · 队列 ', ' · Queue ') + formatEta(eta.queue, s.locale) : ''}
                  </small>
                ) : null}
              </div>
            </div>
            <progress
              max={Math.max(1, queue.length > 1 ? summary.totalSegments : rows.length)}
              value={queue.length > 1 ? summary.doneSegments : done}
            />
          </section>
          {model ? (
            <>
              <div class="row doc-nav">
                <Tabs
                  label={t('导出模式', 'Export mode')}
                  value={mode}
                  onSelect={(nextMode) => {
                    if (status !== 'export' && editing === undefined) setMode(nextMode)
                  }}
                  items={[
                    ['dual', t('双语对照', 'Bilingual')],
                    ['only', t('仅译文', 'Translation')],
                  ]}
                />
                <div class="actions">
                  <button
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
                    class="icon-button"
                    title={t('下一页', 'Next')}
                    disabled={page === pages || editing !== undefined}
                    onClick={() => go(page + 1)}
                  >
                    <ChevronRight size={17} />
                  </button>
                </div>
              </div>
              <div class={'card doc-view' + (model.image ? ' split-view' : '')}>
                {model.image ? <Preview model={model} page={page} values={values} name={base} /> : null}
                <div class="extracted">
                  {!visible.length ? (
                    <div class="empty">{t('本页没有可翻译文字。', 'No text on this page.')}</div>
                  ) : null}
                  {visible.map(({ r, i }) => (
                    <div class="doc-row" key={i}>
                      <div class="row">
                        <small>
                          {r.section && !model.image ? t('章节 ', 'Section ') + r.section + '  ·  ' : ''}
                          #{i + 1}
                          {r.label ? (
                            <span class="timecode" dir="ltr">
                              {r.label}
                            </span>
                          ) : null}
                        </small>
                        <div class="actions">
                          {errors[i] ? (
                            <button class="link" disabled={busy} onClick={() => start(true)}>
                              <RefreshCw size={14} />
                              {t('重试本页', 'Retry page')}
                            </button>
                          ) : null}
                          {editing !== i ? (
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
                          ) : null}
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
                          {markerList(r.source) ? (
                            <small>
                              {t(
                                '按原顺序保留所有 ⟦数字⟧ 格式标记。',
                                'Keep every ⟦number⟧ formatting marker in its original order.',
                              )}
                            </small>
                          ) : null}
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
            </>
          ) : null}
          <section class="card foot-row doc-export">
            <small>
              {status === 'export'
                ? (exportKind === 'zip'
                    ? t('正在本机打包 ZIP', 'Creating ZIP locally')
                    : t('正在本机生成 PDF', 'Creating PDF locally')) +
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
              {model ? (
                <select
                  class="control"
                  aria-label={t('导出格式', 'Export format')}
                  value={exportAs}
                  disabled={busy}
                  onChange={(e) => selectExport(e.currentTarget.value)}
                >
                  {model.layoutPdf && (
                    <option value="layout">{t('可检索 PDF', 'Searchable PDF')}</option>
                  )}
                  {model.layoutPdf && <option value="raster">{t('图像 PDF', 'Image PDF')}</option>}
                  <option value="original">{formatted ? ext.toUpperCase() : 'TXT'}</option>
                  {formatted && ext !== 'txt' && <option value="txt">TXT</option>}
                  <option value="html">HTML</option>
                  <option value="print">{t('打印 / PDF', 'Print / PDF')}</option>
                </select>
              ) : null}
              {status === 'export' ? (
                <button class="secondary" onClick={stop}>
                  <Square size={15} />
                  {t('取消', 'Cancel')}
                </button>
              ) : (
                <>
                  {queue.length > 1 ? (
                    <button
                      type="button"
                      class="secondary zip-export"
                      disabled={!completedCount || busy}
                      onClick={() => void exportZip()}
                    >
                      <Archive size={16} />
                      {t(`导出 ZIP (${completedCount})`, `Export ZIP (${completedCount})`)}
                    </button>
                  ) : null}
                  {model ? (
                    <button class="primary" disabled={!done || busy} onClick={exportFile}>
                      {exportAs === 'print' ? <Printer size={16} /> : <Download size={16} />}
                      {t('导出', 'Export')}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </section>
        </div>
      ) : null}
      {printing ? (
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
      ) : null}
    </>
  )
}
