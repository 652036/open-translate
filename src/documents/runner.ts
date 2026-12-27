import type { Row } from './model'
import type { Settings } from '../shared/settings'
import { cancel as cancelGroup, newGroup, translate as translateText } from '../shared/messages'
import { codeOf, explain } from '../shared/errors'

export const NON_FATAL_ROW_ERRORS = ['markers', 'length', 'empty'] as const

export type BatchTranslationSnapshot = {
  values: string[]
  errors: Record<number, string>
}

export type BatchTranslationResult = BatchTranslationSnapshot & {
  stopped: boolean
  halted: boolean
  fatalError?: unknown
}

export type BatchStopOptions = {
  flush: boolean
}

export type BatchTranslationHandle = {
  readonly id: string
  readonly promise: Promise<BatchTranslationResult>
  stop: (options: BatchStopOptions) => void
}

export type BatchTranslationOptions = {
  settings: Settings
  rows: readonly Row[]
  indices?: readonly number[]
  initialValues?: readonly string[]
  initialErrors?: Readonly<Record<number, string>>
  concurrency?: number
  throttleMs?: number
  nonFatalErrors?: readonly string[]
  prepare?: () => Promise<void>
  shouldTranslate?: (index: number, currentValue: string) => boolean
  previousSource?: (rows: readonly Row[], index: number) => string | undefined
  onRowTranslated?: (index: number, value: string) => void
  onCommit?: (snapshot: BatchTranslationSnapshot) => void
  onFatal?: (error: unknown, index?: number) => void
  translate?: (
    settings: Settings,
    text: string,
    group: string,
    options?: { previous?: string },
  ) => Promise<string>
  cancel?: (group: string) => void
  createGroup?: () => string
  now?: () => number
}

export function previousRowSource(rows: readonly Row[], index: number): string | undefined {
  return index > 0 && rows[index - 1].section === rows[index].section
    ? rows[index - 1].source
    : undefined
}

export function startBatchTranslation(options: BatchTranslationOptions): BatchTranslationHandle {
  const id = (options.createGroup ?? newGroup)()
  const translateFn = options.translate ?? translateText
  const cancelFn = options.cancel ?? cancelGroup
  const now = options.now ?? (() => Date.now())
  const concurrency = Math.max(1, options.concurrency ?? 1)
  const throttleMs = options.throttleMs ?? 130
  const nonFatal = new Set<string>(options.nonFatalErrors ?? NON_FATAL_ROW_ERRORS)
  const shouldTranslate = options.shouldTranslate ?? ((_i: number, value: string) => !value)
  const getPreviousSource = options.previousSource ?? previousRowSource
  const values = Array.from({ length: options.rows.length }, (_, i) => options.initialValues?.[i] ?? '')
  const errors: Record<number, string> = { ...(options.initialErrors ?? {}) }
  const sourceIndices = options.indices ?? options.rows.map((_, i) => i)
  const work = sourceIndices.filter(
    (i) => i >= 0 && i < options.rows.length && shouldTranslate(i, values[i]),
  )

  let cursor = 0
  let active = true
  let stopped = false
  let halted = false
  let cancelled = false
  let fatalError: unknown = undefined
  let lastCommit = 0
  let dirty = false

  const snapshot = (): BatchTranslationSnapshot => ({
    values: values.slice(),
    errors: { ...errors },
  })

  const commit = () => {
    dirty = false
    lastCommit = now()
    options.onCommit?.(snapshot())
  }

  const cancelOnce = () => {
    if (cancelled) return
    cancelled = true
    cancelFn(id)
  }

  function stop({ flush }: BatchStopOptions) {
    if (!active) return
    if (flush && dirty) commit()
    active = false
    stopped = true
    cancelOnce()
  }

  const promise = (async (): Promise<BatchTranslationResult> => {
    try {
      if (options.prepare) {
        await options.prepare()
        if (!active) return { ...snapshot(), stopped, halted, fatalError }
      }
      if (work.length > 0) {
        const workerCount = Math.min(concurrency, work.length)
        async function worker() {
          while (cursor < work.length && active && !halted) {
            const i = work[cursor++]
            const row = options.rows[i]
            const previous = getPreviousSource(options.rows, i)
            try {
              const text = await translateFn(options.settings, row.source, id, { previous })
              if (!active) return
              values[i] = text
              delete errors[i]
              dirty = true
              options.onRowTranslated?.(i, text)
            } catch (err) {
              if (!active) return
              const code = codeOf(err)
              if (halted || code === 'cancelled') return
              if (nonFatal.has(code)) {
                errors[i] = explain(err, options.settings.locale)
                dirty = true
              } else {
                halted = true
                fatalError = err
                errors[i] = explain(err, options.settings.locale)
                dirty = true
                cancelOnce()
                options.onFatal?.(err, i)
                return
              }
            }
            if (active && dirty && now() - lastCommit > throttleMs) {
              commit()
            }
          }
        }
        await Promise.all(Array.from({ length: workerCount }, worker))
      }
      if (active) {
        if (dirty) commit()
        active = false
      }
    } catch (err) {
      if (active && !halted && codeOf(err) !== 'cancelled') {
        halted = true
        fatalError = err
        cancelOnce()
        options.onFatal?.(err)
      }
      active = false
    }
    return { ...snapshot(), stopped, halted, fatalError }
  })()

  return { id, promise, stop }
}
