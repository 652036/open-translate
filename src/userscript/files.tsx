import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Download,
  Languages,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-preact'
import { bookDocument, type ArchiveKind } from '../documents/books'
import { markdownDocument } from '../documents/markdown'
import { decode, plainDocument } from '../documents/plain'
import { MAX_BYTES, type DocumentModel, type Mode, toBlob } from '../documents/model'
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
  isItemPending,
  itemHasWork,
  moveQueueItem,
  parseRateInput,
  removeQueueItem,
  summarizeQueue,
  updateQueueItem,
} from '../documents/batch'
import { outputToBytes, pack, uniqueEntryName, type ZipEntry } from '../documents/zip'
import { cancel, confirmProvider, newGroup, translate } from '../shared/messages'
import { explain, codeOf } from '../shared/errors'
import { markerList } from '../shared/text'
import { engine } from '../shared/catalog'
import { Pair, Tabs, download, useSession } from '../ui/common'

const archives = ['epub', 'xlsx', 'pptx', 'docx']
const types = [...archives, 'txt', 'md', 'markdown', 'srt', 'vtt', 'ass', 'ssa', 'lrc']
const stopBatchCodes = new Set(['key', 'permission', 'consent', 'http:401', 'http:403', 'http:456'])
const emptyValues: string[] = []

async function parseUserscriptFile(file: File, signal: AbortSignal): Promise<DocumentModel> {
  const dot = file.name.lastIndexOf('.')
  const ext = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase()
  if (!types.includes(ext) || !file.size) throw new Error('invalid')
  if (file.size > MAX_BYTES) throw new Error('large')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (signal.aborted) throw new Error('cancelled')
  return archives.includes(ext)
    ? await bookDocument(bytes, ext as ArchiveKind, signal)
    : ext === 'md' || ext === 'markdown'
      ? markdownDocument(decode(bytes), ext)
      : plainDocument(decode(bytes), ext)
}

export function Files() {
  const { config, s, save, error, toast, t } = useSession()
  const [queue, setQueueState] = useState<BatchItem[]>([])
  const [activeId, setActiveIdState] = useState<string>()
  const [doc, setDoc] = useState<DocumentModel>()
  const [mode, display] = useState<Mode>('dual')
  const [cursor, show] = useState(0)
  const [busy, working] = useState(false)
  const [rateInput, setRateInput] = useState('')
  const [eta, setEta] = useState<{ active: number | null; queue: number | null } | null>(null)
  const token = useRef('')
  const fileTask = useRef<AbortController | undefined>(undefined)
  const picker = useRef<HTMLInputElement>(null)
  const queueRef = useRef<BatchItem[]>([])
  const activeIdRef = useRef<string | undefined>(undefined)
  const docRef = useRef<DocumentModel | undefined>(undefined)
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
  function setActiveDoc(next: DocumentModel | undefined) {
    docRef.current = next
    setDoc(next)
  }

  const activeItem = useMemo(() => queue.find((item) => item.id === activeId), [queue, activeId])
  const values = activeItem?.translations ?? emptyValues
  const row = doc?.rows[cursor]
  const count = useMemo(() => values.filter(Boolean).length, [values])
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

  function cancelWork() {
    fileTask.current?.abort()
    fileTask.current = undefined
    if (token.current) cancel(token.current)
    token.current = ''
    setEta(null)
  }
  useEffect(() => () => doc?.dispose?.(), [doc])
  useEffect(() => cancelWork, [])
  useEffect(() => {
    cancelWork()
    working(false)
    setQueue((items) =>
      items.map((item) => ({
        ...item,
        translations: item.segmentCount ? Array(item.segmentCount).fill('') : [],
        errors: {},
        error: undefined,
        dirty: false,
        status: item.rows ? 'ready' : item.status === 'error' ? 'error' : 'queued',
      })),
    )
  }, [s.source, s.target, s.connectionId, s.enhance, s.tone])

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

  async function activateItem(id: string, signal: AbortSignal) {
    const target = queueRef.current.find((item) => item.id === id)
    if (!target) return
    setActiveId(id)
    setActiveDoc(undefined)
    show(0)
    if (target.status === 'error' && !target.rows) return
    setQueue((items) =>
      updateQueueItem(items, id, (item) => ({ ...item, status: 'parsing', error: undefined })),
    )
    try {
      const model = await parseUserscriptFile(target.file, signal)
      if (signal.aborted) {
        model.dispose?.()
        return
      }
      const chars = countChars(model.rows)
      const tokens = estimateTokens(model.rows)
      setQueue((items) =>
        updateQueueItem(items, id, (item) => {
          const keep = item.translations.length === model.rows.length
          const nextValues = keep ? item.translations : Array(model.rows.length).fill('')
          const doneNow = nextValues.filter(Boolean).length
          return {
            ...item,
            rows: model.rows,
            segmentCount: model.rows.length,
            charCount: chars,
            tokenCount: tokens,
            translations: nextValues,
            errors: keep ? item.errors : {},
            error: undefined,
            status: doneNow === model.rows.length ? 'done' : 'ready',
          }
        }),
      )
      setActiveDoc(model)
      show(0)
    } catch (err) {
      if (signal.aborted) return
      const msg = explain(codeOf(err) === 'failed' ? 'invalid' : err, s.locale)
      setQueue((items) =>
        updateQueueItem(items, id, (item) => ({ ...item, status: 'error', error: msg })),
      )
      if (queueRef.current.length === 1) throw err
    }
  }

  async function addFiles(list: File[]) {
    if (!list.length) return
    await withFileTask(async (signal) => {
      const hadActive = Boolean(activeIdRef.current && queueRef.current.length)
      const nextQueue = enqueueFiles(queueRef.current, list)
      const added = nextQueue.slice(queueRef.current.length)
      setQueue(nextQueue)
      const firstId = !hadActive && added.length ? added[0].id : undefined
      if (firstId) await activateItem(firstId, signal)
      for (const item of added) {
        if (signal.aborted) return
        if (item.id === firstId) continue
        try {
          const parsed = await parseUserscriptFile(item.file, signal)
          const rowsCopy = parsed.rows
          parsed.dispose?.()
          if (signal.aborted) return
          const chars = countChars(rowsCopy)
          const tokens = estimateTokens(rowsCopy)
          setQueue((items) =>
            updateQueueItem(items, item.id, (entry) => ({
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
        } catch (err) {
          if (signal.aborted) return
          const msg = explain(codeOf(err) === 'failed' ? 'invalid' : err, s.locale)
          setQueue((items) =>
            updateQueueItem(items, item.id, (entry) => ({
              ...entry,
              status: 'error',
              error: msg,
            })),
          )
        }
      }
    })
  }

  async function selectItem(id: string) {
    if (busy || id === activeIdRef.current) return
    await withFileTask(async (signal) => {
      await activateItem(id, signal)
    })
  }

  async function removeItem(id: string) {
    if (busy) return
    const target = queueRef.current.find((item) => item.id === id)
    if (!target) return
    if (
      target.dirty &&
      !confirm(
        t('移除该文件会丢失已校对内容，继续吗？', 'Removing this file discards manual edits. Continue?'),
      )
    )
      return
    const next = removeQueueItem(queueRef.current, id)
    setQueue(next)
    if (activeIdRef.current === id) {
      if (next.length) {
        await withFileTask(async (signal) => {
          await activateItem(next[0].id, signal)
        })
      } else {
        setActiveId(undefined)
        setActiveDoc(undefined)
        show(0)
      }
    }
  }

  function clearQueue() {
    if (busy) return
    if (
      anyWork &&
      !confirm(
        t(
          '清空队列会移除当前译文和校对内容，继续吗？',
          'Clearing the queue removes current translations and edits. Continue?',
        ),
      )
    )
      return
    cancelWork()
    setQueue([])
    setActiveId(undefined)
    setActiveDoc(undefined)
    show(0)
  }

  function reorderItem(id: string, delta: -1 | 1) {
    if (busy) return
    setQueue((items) => moveQueueItem(items, id, delta))
  }

  async function start(retryId?: string) {
    if (!queueRef.current.length || busy || token.current || fileTask.current) return
    const runItems = retryId
      ? queueRef.current.filter((item) => item.id === retryId)
      : queueRef.current.filter(
          (item) =>
            item.status === 'queued' ||
            item.status === 'ready' ||
            (item.id === activeIdRef.current && item.rows && completedSegments(item) < item.rows.length),
        )
    if (!runItems.length) return

    const runIds = new Set(runItems.map((item) => item.id))
    const id = (token.current = newGroup())
    tracker.current.start()
    working(true)
    setEta({ active: null, queue: null })
    let fatalStop = false

    const updateEta = (currentId: string, currentRows: { source: string }[], nextValues: string[]) => {
      let activeRem = 0
      for (let i = 0; i < currentRows.length; i++) {
        if (!nextValues[i]) activeRem += currentRows[i].source.length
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
      setEta({
        active: tracker.current.etaSeconds(activeRem),
        queue: tracker.current.etaSeconds(queueRem),
      })
    }

    try {
      if (!config.approved) await confirmProvider(s)
      for (const target of runItems) {
        if (token.current !== id || fatalStop) break
        const latest = queueRef.current.find((item) => item.id === target.id)
        if (!latest) continue

        let itemRows = latest.rows
        if (!itemRows) {
          const controller = new AbortController()
          fileTask.current = controller
          setQueue((items) =>
            updateQueueItem(items, latest.id, (item) => ({
              ...item,
              status: 'parsing',
              error: undefined,
            })),
          )
          try {
            const parsed = await parseUserscriptFile(latest.file, controller.signal)
            itemRows = parsed.rows
            const isActiveNow = activeIdRef.current === latest.id
            if (isActiveNow) setActiveDoc(parsed)
            else parsed.dispose?.()
            const chars = countChars(itemRows)
            const tokens = estimateTokens(itemRows)
            setQueue((items) =>
              updateQueueItem(items, latest.id, (item) => ({
                ...item,
                rows: itemRows,
                segmentCount: itemRows!.length,
                charCount: chars,
                tokenCount: tokens,
                translations: Array(itemRows!.length).fill(''),
                errors: {},
                error: undefined,
                status: 'translating',
              })),
            )
          } catch (err) {
            if (token.current !== id) break
            const msg = explain(codeOf(err) === 'failed' ? 'invalid' : err, s.locale)
            setQueue((items) =>
              updateQueueItem(items, latest.id, (item) => ({
                ...item,
                status: 'error',
                error: msg,
              })),
            )
            continue
          } finally {
            if (fileTask.current === controller) fileTask.current = undefined
          }
        }

        const current = queueRef.current.find((item) => item.id === latest.id)
        if (!current || !itemRows) continue

        const next =
          current.translations.length === itemRows.length
            ? current.translations.slice()
            : Array(itemRows.length).fill('')
        setQueue((items) =>
          updateQueueItem(items, current.id, (item) => ({
            ...item,
            status: 'translating',
            error: undefined,
          })),
        )

        let last = 0
        let itemError = ''
        try {
          for (let i = 0; i < itemRows.length; i++) {
            if (token.current !== id) return
            if (next[i]) continue
            const entry = itemRows[i]
            const previous =
              i > 0 && itemRows[i - 1].section === entry.section ? itemRows[i - 1].source : undefined
            const result = await translate(s, entry.source, id, { previous })
            if (token.current !== id) return
            next[i] = result
            tracker.current.record(entry.source.length)
            if (performance.now() - last > 150) {
              const snap = next.slice()
              setQueue((items) =>
                updateQueueItem(items, current.id, (item) => ({ ...item, translations: snap })),
              )
              updateEta(current.id, itemRows, snap)
              last = performance.now()
            }
          }
        } catch (err) {
          if (token.current !== id) return
          const code = codeOf(err)
          itemError = explain(err, s.locale)
          if (stopBatchCodes.has(code)) fatalStop = true
          if (queueRef.current.length === 1) error(err)
        }

        const snap = next.slice()
        const allDone = !itemError && snap.length > 0 && snap.every(Boolean)
        setQueue((items) =>
          updateQueueItem(items, current.id, (item) => ({
            ...item,
            translations: snap,
            error: itemError || undefined,
            status: itemError ? 'error' : allDone ? 'done' : 'ready',
          })),
        )
        updateEta(current.id, itemRows, snap)
      }
      if (token.current === id) {
        const errored = queueRef.current.filter((item) => item.status === 'error').length
        if (errored > 0 && queueRef.current.length > 1) {
          toast(
            t(
              `队列已完成，${errored} 个文件出错，可单独重试。`,
              `Queue finished with ${errored} failed file(s). Retry individually.`,
            ),
            true,
          )
        }
      }
    } catch (err) {
      if (token.current === id) error(err)
    } finally {
      if (token.current === id) {
        token.current = ''
        setEta(null)
        working(false)
      }
    }
  }

  async function exportFile() {
    if (!doc || !activeItem) return
    await withFileTask(async (signal) => {
      if (doc.rows.some((r, i) => values[i] && markerList(r.source) !== markerList(values[i])))
        throw new Error('markers')
      const result = await doc.serialize(values, mode, s.target, signal)
      if (signal.aborted) return
      download(
        toBlob(result),
        activeItem.name.replace(/\.[^.]+$/, '') +
          '.' +
          (mode === 'dual' ? 'bilingual' : s.target) +
          '.' +
          result.extension,
      )
    })
  }

  async function exportZip() {
    const exportable = queueRef.current.filter(
      (item) => completedSegments(item) > 0 && (item.rows?.length ?? 0) > 0,
    )
    if (!exportable.length) return
    await withFileTask(async (signal) => {
      const used = new Set<string>()
      const entries: ZipEntry[] = []
      const suffix = mode === 'dual' ? 'bilingual' : s.target
      for (const item of exportable) {
        if (signal.aborted) return
        if (
          item.rows!.some(
            (r, i) => item.translations[i] && markerList(r.source) !== markerList(item.translations[i]),
          )
        )
          throw new Error('markers')
        let transient: DocumentModel | undefined
        try {
          const itemModel =
            item.id === activeIdRef.current && docRef.current
              ? docRef.current
              : (transient = await parseUserscriptFile(item.file, signal))
          const output = await itemModel.serialize(item.translations, mode, s.target, signal)
          if (signal.aborted) return
          const itemBase = `${item.name.replace(/\.[^.]+$/, '')}.${suffix}`
          entries.push({
            name: uniqueEntryName(used, itemBase, output.extension),
            data: outputToBytes(output),
            store: archives.includes(output.extension),
          })
        } finally {
          transient?.dispose?.()
        }
      }
      const archive = await pack(entries, signal)
      if (signal.aborted) return
      download(new Blob([archive], { type: 'application/zip' }), 'open-translate-batch.zip')
    })
  }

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
              '本机解析，支持批量队列与 ZIP 导出。关闭面板前请先导出。',
              'Parsed locally with batch queue and ZIP export. Export before closing.',
            )}
          </p>
        </div>
      </div>
      <section class="card stack">
        <input
          hidden
          multiple
          type="file"
          ref={picker}
          accept={types.map((e) => '.' + e).join(',')}
          onChange={(e) => {
            const picked = Array.from(e.currentTarget.files ?? [])
            if (picked.length) void addFiles(picked)
            e.currentTarget.value = ''
          }}
        />
        <div class="row">
          <button class="secondary" disabled={busy} onClick={() => picker.current?.click()}>
            <Upload size={16} />
            {queue.length ? t('添加文件', 'Add files') : t('选择文件', 'Choose files')}
          </button>
          {queue.length > 0 ? (
            <button type="button" class="link" disabled={busy} onClick={clearQueue}>
              <Trash2 size={14} />
              {t('清空', 'Clear')}
            </button>
          ) : null}
        </div>
        {!doc && busy ? stop : null}
        <small>DOCX · PPTX · XLSX · EPUB · TXT · MD · SRT · VTT · ASS · SSA · LRC</small>
        <Pair
          disabled={busy || anyWork}
          source={s.source}
          target={s.target}
          onChange={(source, target) => save({ source, target }).catch(error)}
        />
        {queue.length > 1 ? (
          <div class="ot-batch-queue">
            <small>
              {t(
                `队列 ${summary.doneFiles}/${summary.fileCount} 已完成`,
                `Queue ${summary.doneFiles}/${summary.fileCount} done`,
              )}
            </small>
            <ul class="ot-batch-list">
              {queue.map((item, idx) => {
                const itemDone = completedSegments(item)
                const pending = isItemPending(item)
                return (
                  <li
                    key={item.id}
                    class={
                      'ot-batch-item' +
                      (item.id === activeId ? ' active' : '') +
                      (item.status === 'error' ? ' has-error' : '')
                    }
                  >
                    <button
                      type="button"
                      class="ot-batch-select"
                      disabled={busy}
                      onClick={() => void selectItem(item.id)}
                    >
                      <span class="ot-batch-name" title={item.name}>
                        {item.name}
                      </span>
                      <small>
                        {statusLabel(item)}
                        {item.segmentCount > 0
                          ? ` · ${itemDone}/${item.segmentCount} · ${formatCount(item.charCount)} ${t('字', 'chars')}`
                          : item.error
                            ? ` · ${item.error}`
                            : ''}
                      </small>
                    </button>
                    <div class="ot-batch-actions">
                      {item.status === 'error' ? (
                        <button
                          type="button"
                          class="link"
                          disabled={busy}
                          onClick={() => void start(item.id)}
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
                          <ChevronUp size={14} />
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
                          <ChevronDown size={14} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        class="icon-button"
                        title={t('移除文件', 'Remove file')}
                        disabled={busy}
                        onClick={() => void removeItem(item.id)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null}
        {queue.length > 0 ? (
          <div class="ot-workload">
            <div class="row">
              {busy ? (
                stop
              ) : (
                <button class="primary" disabled={pendingQueueCount === 0} onClick={() => void start()}>
                  <Languages size={16} />
                  {summary.doneSegments > 0 ? t('继续翻译', 'Continue') : t('翻译', 'Translate')}
                </button>
              )}
              <small>
                {engine(s.provider).name} ·{' '}
                {queue.length > 1
                  ? `${summary.doneSegments}/${summary.totalSegments}`
                  : `${count}/${doc?.rows.length ?? 0}`}
              </small>
            </div>
            <div class="row ot-workload-meta">
              <small>
                {formatCount(summary.totalChars)} {t('字符', 'chars')}
                {summary.isLlm ? ` · ~${formatCount(summary.totalTokens)} tokens` : ''}
              </small>
              <span class={'ot-meter' + (summary.metered ? ' metered' : ' free')}>
                {summary.metered ? t('计费接口', 'Metered') : t('免费 / 本地', 'Free')}
              </span>
            </div>
            {summary.metered ? (
              <label class="ot-rate-field">
                <span>
                  {summary.unit === 'tokens'
                    ? t('单价 ($/1M tokens)', 'Rate ($/1M tokens)')
                    : t('单价 ($/1M 字符)', 'Rate ($/1M chars)')}
                </span>
                <input
                  key="us-unit-rate"
                  type="number"
                  min="0"
                  step="any"
                  class="control ot-rate-input"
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
                  <strong>
                    {t('预估 ', 'Est. ')}
                    {formatCost(summary.estimatedCost)}
                  </strong>
                ) : null}
              </label>
            ) : null}
            {busy && eta ? (
              <small>
                {t('剩余 ', 'ETA ')}
                {formatEta(eta.active, s.locale)}
                {queue.length > 1 ? t(' · 队列 ', ' · Queue ') + formatEta(eta.queue, s.locale) : ''}
              </small>
            ) : null}
          </div>
        ) : null}
        {doc && row && activeItem ? (
          <>
            <strong>{activeItem.name}</strong>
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
                const copy = values.slice()
                copy[cursor] = e.currentTarget.value
                setQueue((items) =>
                  updateQueueItem(items, activeItem.id, (item) => ({
                    ...item,
                    translations: copy,
                    dirty: true,
                    status:
                      item.segmentCount > 0 && copy.filter(Boolean).length === item.segmentCount
                        ? 'done'
                        : 'ready',
                  })),
                )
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
            <div class="row">
              <button class="primary" disabled={!count || busy} onClick={exportFile}>
                <Download size={16} />
                {t('导出', 'Export')}
              </button>
              {queue.length > 1 ? (
                <button
                  type="button"
                  class="secondary"
                  disabled={!completedCount || busy}
                  onClick={() => void exportZip()}
                >
                  <Archive size={16} />
                  {t(`导出 ZIP (${completedCount})`, `Export ZIP (${completedCount})`)}
                </button>
              ) : null}
            </div>
          </>
        ) : null}
        {!queue.length ? (
          <p class="ot-note">
            {t(
              'PDF 和图片 OCR 请使用浏览器扩展版。',
              'Use the browser extension for PDF and image OCR.',
            )}
          </p>
        ) : null}
      </section>
    </div>
  )
}
