import { useEffect, useRef, useState } from 'preact/hooks'
import { codeOf, explain } from '../shared/errors'
import type { Lang, Source } from '../shared/languages'
import { cancel, confirmProvider, newGroup, translate } from '../shared/messages'
import type { Settings } from '../shared/settings'
import { marker, markerList } from '../shared/text'
import type { DocumentModel, Row } from './model'

export const RECOVERABLE_ROW_ERRORS = new Set(['markers', 'length', 'empty'])

export type MarkerValidation = {
  expected: string[]
  found: string[]
  valid: boolean
  missing: string[]
  extra: string[]
  outOfOrder: boolean
}

export function validateMarkers(source: string, candidate: string): MarkerValidation {
  const expected = [...source.matchAll(marker)].map((m) => m[1])
  const found = [...candidate.matchAll(marker)].map((m) => m[1])
  const valid = expected.join(',') === found.join(',')
  if (valid) return { expected, found, valid: true, missing: [], extra: [], outOfOrder: false }
  const foundCounts = new Map<string, number>()
  for (const id of found) foundCounts.set(id, (foundCounts.get(id) ?? 0) + 1)
  const missing: string[] = []
  for (const id of expected) {
    const count = foundCounts.get(id) ?? 0
    if (count > 0) foundCounts.set(id, count - 1)
    else missing.push(id)
  }
  const expectedCounts = new Map<string, number>()
  for (const id of expected) expectedCounts.set(id, (expectedCounts.get(id) ?? 0) + 1)
  const extra: string[] = []
  for (const id of found) {
    const count = expectedCounts.get(id) ?? 0
    if (count > 0) expectedCounts.set(id, count - 1)
    else extra.push(id)
  }
  const outOfOrder = missing.length === 0 && extra.length === 0
  return { expected, found, valid: false, missing, extra, outOfOrder }
}

export function hasInvalidMarkers(rows: Row[], values: string[]) {
  return rows.some((r, i) => Boolean(values[i]) && markerList(r.source) !== markerList(values[i]))
}

export function pageForSegment(rows: Row[], index: number, pageSize: number, hasPages: boolean) {
  if (!rows.length) return 1
  const clamped = Math.max(0, Math.min(rows.length - 1, index))
  if (hasPages) return rows[clamped].section ?? 1
  return Math.floor(clamped / pageSize) + 1
}

export type QueueOptions = {
  rows: Row[]
  indices: number[]
  values: string[]
  errors: Record<number, string>
  concurrency: number
  locale: 'zh' | 'en'
  translateRow: (source: string, previous?: string) => Promise<string>
  isCancelled: () => boolean
  onProgress?: (values: string[], errors: Record<number, string>) => void
  onFatal?: (message: string) => void
  throttleMs?: number
}

export async function runTranslationQueue({
  rows,
  indices,
  values,
  errors,
  concurrency,
  locale,
  translateRow,
  isCancelled,
  onProgress,
  onFatal,
  throttleMs = 130,
}: QueueOptions) {
  const results = values.slice()
  const failed = { ...errors }
  let next = 0
  let halt = false
  let lastRender = 0
  const workers = Math.max(1, Math.min(concurrency, indices.length))
  async function worker() {
    while (next < indices.length && !isCancelled() && !halt) {
      const i = indices[next++]
      const row = rows[i]
      if (!row) continue
      const prev = i > 0 ? rows[i - 1] : undefined
      const previous = prev && prev.section === row.section ? prev.source : undefined
      try {
        results[i] = await translateRow(row.source, previous)
        delete failed[i]
      } catch (e) {
        const message = explain(e, locale)
        failed[i] = message
        if (!RECOVERABLE_ROW_ERRORS.has(codeOf(e))) {
          halt = true
          if (!isCancelled()) onFatal?.(message)
        }
      }
      if (!isCancelled() && Date.now() - lastRender > throttleMs) {
        onProgress?.(results.slice(), { ...failed })
        lastRender = Date.now()
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker))
  if (!isCancelled()) onProgress?.(results.slice(), { ...failed })
  return { values: results, errors: failed, halted: halt }
}

export type ConfirmReason = 'clear' | 'language' | 'close'

export type UndoSnapshot = {
  values: string[]
  errors: Record<number, string>
  count: number
  reason: 'clear' | 'language'
  pair?: { source: Source; target: Lang }
}

export type WorkbenchOptions = {
  model?: DocumentModel
  s: Settings
  approved: boolean
  pageSize: number
  externalBusy?: boolean
  reload?: () => Promise<unknown>
  onSavePair?: (source: Source, target: Lang) => void
  onComplete?: () => void
  onError?: (err: unknown) => void
  confirmAction?: (reason: ConfirmReason, count: number) => boolean
}

function defaultConfirmMessage(reason: ConfirmReason, locale: 'zh' | 'en') {
  const zh = locale === 'zh'
  if (reason === 'language')
    return zh
      ? '切换语言会清空当前译文和校对内容，继续吗？'
      : 'Changing languages clears current translations and edits. Continue?'
  if (reason === 'close')
    return zh
      ? '关闭文件会丢弃当前译文和校对内容，继续吗？'
      : 'Closing this file discards current translations and edits. Continue?'
  return zh
    ? '清空当前所有译文和校对内容，继续吗？'
    : 'Clear all current translations and edits? You can undo this immediately.'
}

export function useDocumentWorkbench({
  model,
  s,
  approved,
  pageSize,
  externalBusy = false,
  reload,
  onSavePair,
  onComplete,
  onError,
  confirmAction,
}: WorkbenchOptions) {
  const [translating, setTranslating] = useState(false)
  const [values, setValues] = useState<string[]>([])
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [failure, setFailure] = useState('')
  const [page, go] = useState(1)
  const [editing, setEditing] = useState<number>()
  const [draft, setDraft] = useState('')
  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(null)

  const group = useRef('')
  const modelRef = useRef(model)
  const valuesRef = useRef(values)
  const errorsRef = useRef(errors)
  const lastPair = useRef<{ source: Source; target: Lang }>({ source: s.source, target: s.target })
  const initializedModel = useRef<DocumentModel | undefined>(model)

  modelRef.current = model
  valuesRef.current = values
  errorsRef.current = errors

  const rows = model?.rows ?? []
  const indexed = rows.map((r, i) => ({ r, i }))
  const pages = Math.max(1, model?.pages ?? Math.ceil(rows.length / pageSize))
  const currentPage = Math.max(1, Math.min(page, pages))
  const visible = model?.pages
    ? indexed.filter(({ r }) => (r.section ?? 1) === currentPage)
    : indexed.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const done = values.filter(Boolean).length
  const failedIndices = Object.keys(errors)
    .map(Number)
    .filter((i) => Number.isInteger(i) && i >= 0 && i < rows.length)
    .sort((a, b) => a - b)
  const failedCount = failedIndices.length
  const busy = translating || externalBusy || editing !== undefined

  function ask(reason: ConfirmReason, count: number) {
    if (confirmAction) return confirmAction(reason, count)
    return confirm(defaultConfirmMessage(reason, s.locale))
  }

  function stop() {
    if (group.current) cancel(group.current)
    group.current = ''
    setTranslating(false)
  }

  function wipeState(nextLength: number, clearUndo: boolean) {
    stop()
    setEditing(undefined)
    setDraft('')
    setFailure('')
    setValues(nextLength ? Array(nextLength).fill('') : [])
    setErrors({})
    go(1)
    if (clearUndo) setUndoSnapshot(null)
  }

  // Reset in-memory state and clear undo whenever the loaded document changes.
  useEffect(() => {
    if (initializedModel.current === model) return
    initializedModel.current = model
    wipeState(model?.rows.length ?? 0, true)
  }, [model])

  // Cancel active requests on unmount.
  useEffect(
    () => () => {
      if (group.current) cancel(group.current)
      group.current = ''
    },
    [],
  )

  // Non-language setting changes stop active jobs without clearing completed rows.
  useEffect(() => {
    if (group.current) stop()
  }, [s.provider, s.connectionId, s.enhance, s.tone])

  // Guard external language pair changes when translated rows exist.
  useEffect(() => {
    const prev = lastPair.current
    if (prev.source === s.source && prev.target === s.target) return
    lastPair.current = { source: s.source, target: s.target }
    const currentModel = modelRef.current
    if (!currentModel) return
    const currentValues = valuesRef.current
    const currentDone = currentValues.filter(Boolean).length
    if (currentDone > 0) {
      if (ask('language', currentDone)) {
        setUndoSnapshot({
          values: currentValues.slice(),
          errors: { ...errorsRef.current },
          count: currentDone,
          reason: 'language',
          pair: prev,
        })
        wipeState(currentModel.rows.length, false)
      } else {
        stop()
      }
    } else {
      stop()
      setEditing(undefined)
      setDraft('')
      setFailure('')
      setErrors({})
    }
  }, [s.source, s.target])

  function changePair(source: Source, target: Lang) {
    if (source === s.source && target === s.target) return
    if (model && done > 0) {
      if (!ask('language', done)) return
      setUndoSnapshot({
        values: values.slice(),
        errors: { ...errors },
        count: done,
        reason: 'language',
        pair: { source: s.source, target: s.target },
      })
      wipeState(model.rows.length, false)
    } else if (model) {
      stop()
      setEditing(undefined)
      setDraft('')
      setFailure('')
      setErrors({})
    }
    lastPair.current = { source, target }
    onSavePair?.(source, target)
  }

  function clearAll() {
    if (!model) return false
    if (done > 0) {
      if (!ask('clear', done)) return false
      setUndoSnapshot({
        values: values.slice(),
        errors: { ...errors },
        count: done,
        reason: 'clear',
      })
    }
    wipeState(model.rows.length, false)
    return true
  }

  function confirmClose() {
    if (done > 0 && !ask('close', done)) return false
    wipeState(0, true)
    return true
  }

  function undo() {
    if (!undoSnapshot || !model) return
    stop()
    setEditing(undefined)
    setDraft('')
    setFailure('')
    setValues(undoSnapshot.values.slice())
    setErrors({ ...undoSnapshot.errors })
    if (undoSnapshot.pair && onSavePair) {
      lastPair.current = undoSnapshot.pair
      onSavePair(undoSnapshot.pair.source, undoSnapshot.pair.target)
    }
    setUndoSnapshot(null)
  }

  function dismissUndo() {
    setUndoSnapshot(null)
  }

  async function runIndices(indices: number[], notifyComplete: boolean) {
    if (!model || busy || !indices.length) return
    const id = (group.current = newGroup())
    setTranslating(true)
    setFailure('')
    setUndoSnapshot(null)
    try {
      if (!approved) {
        await confirmProvider(s)
        await reload?.()
      }
      const { values: results, errors: failed } = await runTranslationQueue({
        rows,
        indices,
        values: values.length === rows.length ? values : Array(rows.length).fill(''),
        errors,
        concurrency: s.provider === 'native' ? 1 : 3,
        locale: s.locale,
        translateRow: (source, previous) => translate(s, source, id, { previous }),
        isCancelled: () => group.current !== id,
        onProgress: (nextValues, nextErrors) => {
          setValues(nextValues)
          setErrors(nextErrors)
        },
        onFatal: (message) => setFailure(message),
      })
      if (group.current !== id) return
      if (notifyComplete && !Object.keys(failed).length && results.every(Boolean)) onComplete?.()
    } catch (e) {
      if (group.current === id) setFailure(explain(e, s.locale))
    } finally {
      if (group.current === id) {
        group.current = ''
        setTranslating(false)
      }
    }
  }

  function start(onlyPage = false) {
    const scope = onlyPage ? visible : indexed
    const indices = scope.filter(({ i }) => !values[i]).map(({ i }) => i)
    return runIndices(indices, true)
  }

  function retryFailed(onlyPage = false) {
    const scope = onlyPage ? new Set(visible.map(({ i }) => i)) : null
    const indices = failedIndices.filter((i) => !scope || scope.has(i))
    return runIndices(indices, true)
  }

  function retranslateRow(index: number) {
    if (index < 0 || index >= rows.length) return Promise.resolve()
    return runIndices([index], false)
  }

  function clearRow(index: number) {
    if (!model || index < 0 || index >= rows.length) return
    const next = values.length === rows.length ? values.slice() : Array(rows.length).fill('')
    next[index] = ''
    setValues(next)
    if (errors[index]) {
      const remaining = { ...errors }
      delete remaining[index]
      setErrors(remaining)
    }
    if (editing === index) {
      setEditing(undefined)
      setDraft('')
    }
  }

  function beginEdit(index: number) {
    if (busy || !rows[index]) return
    setEditing(index)
    setDraft(values[index] || (markerList(rows[index].source) ? rows[index].source : ''))
  }

  function cancelEdit() {
    setEditing(undefined)
    setDraft('')
  }

  function saveEdit(index: number) {
    const row = rows[index]
    if (!row) return false
    const text = draft.trim()
    if (!text) {
      onError?.('empty')
      return false
    }
    if (!validateMarkers(row.source, text).valid) {
      onError?.('markers')
      return false
    }
    const next = values.length === rows.length ? values.slice() : Array(rows.length).fill('')
    next[index] = text
    setValues(next)
    if (errors[index]) {
      const remaining = { ...errors }
      delete remaining[index]
      setErrors(remaining)
    }
    setEditing(undefined)
    setDraft('')
    setUndoSnapshot(null)
    return true
  }

  function jumpToSegment(segmentNumber: number) {
    if (!rows.length || !Number.isFinite(segmentNumber)) return undefined
    const index = Math.max(0, Math.min(rows.length - 1, Math.trunc(segmentNumber) - 1))
    go(pageForSegment(rows, index, pageSize, Boolean(model?.pages)))
    return index
  }

  function validateExport() {
    if (hasInvalidMarkers(rows, values)) {
      onError?.('markers')
      return false
    }
    return true
  }

  return {
    rows,
    indexed,
    visible,
    pages,
    page: currentPage,
    go,
    jumpToSegment,
    values,
    errors,
    failure,
    setFailure,
    done,
    failedCount,
    translating,
    busy,
    editing,
    draft,
    setDraft,
    undoSnapshot,
    stop,
    start,
    retryFailed,
    retranslateRow,
    clearRow,
    clearAll,
    confirmClose,
    changePair,
    undo,
    dismissUndo,
    beginEdit,
    cancelEdit,
    saveEdit,
    validateExport,
  }
}
