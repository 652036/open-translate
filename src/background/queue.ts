import { engine, type EngineId } from '../shared/catalog'
import { identify } from '../shared/languages'
import type { Settings } from '../shared/settings'
import { translateText } from '../shared/text'
import { HttpError, request, type Job } from './provider'

export class Pool {
  private waiting: Array<() => void> = []
  private running = 0
  constructor(private readonly limit: number) {}
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve))
    else this.running++
    try {
      return await job()
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.running--
    }
  }
}

export class Lru<T> {
  private entries = new Map<string, T>()
  constructor(private readonly capacity: number) {}
  get size() {
    return this.entries.size
  }
  get(key: string) {
    const result = this.entries.get(key)
    if (result !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, result)
    }
    return result
  }
  set(key: string, value: T) {
    this.entries.delete(key)
    this.entries.set(key, value)
    if (this.size > this.capacity) this.entries.delete(this.entries.keys().next().value!)
  }
  clear() {
    this.entries.clear()
  }
}
type Pending = { users: Set<symbol>; promise: Promise<string>; controller: AbortController }
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export class TranslatorQueue {
  private pool = new Pool(3)
  private pending = new Map<string, Pending>()
  private cache = new Lru<string>(400)
  private cooldown = new Map<EngineId, number>()
  private revision = 0
  constructor(private readonly fetcher = request) {}
  clear() {
    this.revision++
    this.cache.clear()
    this.cooldown.clear()
  }
  private async fetch(job: Job, signal: AbortSignal) {
    if (signal.aborted) throw new Error('cancelled')
    if ((this.cooldown.get(job.provider) ?? 0) > Date.now()) throw new HttpError(429)
    try {
      return await this.fetcher(job, signal)
    } catch (err) {
      if (err instanceof HttpError && err.status === 429) {
        this.cooldown.set(job.provider, Date.now() + 1000 * Math.max(5, err.retryAfter || 0))
      }
      // Never automatically resubmit paid requests.
      if (
        err instanceof HttpError &&
        [502, 503, 504].includes(err.status) &&
        ['google', 'mymemory'].includes(job.provider) &&
        err.retryAfter <= 2
      ) {
        await wait(Math.max(600, err.retryAfter * 1000))
        if (signal.aborted) throw new Error('cancelled')
        return this.fetcher(job, signal)
      }
      throw err
    }
  }
  async translate(job: Job, hint: string | undefined, s: Settings, signal: AbortSignal) {
    if (signal.aborted) throw new Error('cancelled')
    const rev = this.revision
    const { text, provider, profile, source, target, tone } = job
    const key = JSON.stringify([
      rev,
      provider,
      profile,
      source,
      target,
      tone,
      hint,
      job.previous,
      text,
      s.enhance,
      job.webLabel,
    ])
    const prior = s.cache ? this.cache.get(key) : undefined
    if (prior !== undefined) return prior
    let entry = this.pending.get(key)
    if (!entry || entry.controller.signal.aborted) {
      const controller = new AbortController()
      const promise = this.pool.run(async () => {
        const { signal } = controller
        if (signal.aborted) throw new Error('cancelled')
        const kind = engine(provider).kind
        const src = kind === 'memory' && source === 'auto' ? await identify(text, hint) : source
        const limit =
          kind === 'memory'
            ? 480
            : kind === 'gtx'
              ? 1700
              : kind === 'chat' || kind === 'claude' || kind === 'gemini'
                ? 3600
                : 5000
        const result = await translateText(
          text,
          (chunk) => this.fetch({ ...job, text: chunk, source: src }, signal),
          s.glossary,
          target,
          limit,
          s.enhance
            ? { source, google: kind === 'gtx', webLabels: kind === 'gtx' && job.webLabel }
            : undefined,
        )
        if (s.cache && !signal.aborted && rev === this.revision) this.cache.set(key, result)
        return result
      })
      entry = { promise, controller, users: new Set() }
      this.pending.set(key, entry)
      const remove = () => {
        if (this.pending.get(key) === entry) this.pending.delete(key)
      }
      promise.then(remove, remove)
    }
    const current = entry
    const id = Symbol()
    current.users.add(id)
    const cancel = () => {
      current.users.delete(id)
      if (!current.users.size) current.controller.abort()
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const result = await current.promise
      if (signal.aborted) throw new Error('cancelled')
      return result
    } finally {
      signal.removeEventListener('abort', cancel)
      current.users.delete(id)
    }
  }
}
