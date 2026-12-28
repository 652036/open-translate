import {
  engine,
  engines,
  isModelEngine,
  webProvider,
  type EngineId,
  type WebProvider,
} from '../shared/catalog'
import { identify, type Lang } from '../shared/languages'
import type { Translation } from '../shared/messages'
import type { Settings } from '../shared/settings'
import { translateText, selectionFrame } from '../shared/text'
import { HttpError, requestWithSource, type Job } from './provider'
import {
  ModelWindow,
  WebWindow,
  delay,
  maxCooldownMs,
  validCooldown,
  type CooldownStore,
  type StartLog,
} from './rate'

export { Pool, type CooldownStore } from './rate'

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
type Pending = { users: Set<symbol>; promise: Promise<Translation>; controller: AbortController }
export class TranslatorQueue {
  private modelWindows = new Map<EngineId, ModelWindow>()
  private windows: Record<WebProvider, WebWindow>
  private pending = new Map<string, Pending>()
  private cache = new Lru<Translation>(400)
  private cooldown = new Map<EngineId, number>()
  private revision = 0
  constructor(
    private readonly fetcher: (
      job: Job,
      signal?: AbortSignal,
    ) => Promise<string | Translation> = requestWithSource,
    starts?: StartLog,
    bingStarts?: StartLog,
    private readonly cooldowns?: CooldownStore,
  ) {
    this.windows = { google: new WebWindow('google', starts), bing: new WebWindow('bing', bingStarts) }
    try {
      this.cooldowns?.subscribe?.((raw) => this.mergeCooldowns(raw))
    } catch {
      // Fall back to the in-memory cooldown map if subscription fails.
    }
  }
  private mergeCooldowns(raw: unknown, now = Date.now()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    for (const [id, until] of Object.entries(raw)) {
      if (!Object.hasOwn(engines, id) || !validCooldown(until, now)) continue
      const provider = id as EngineId
      if (until > (this.cooldown.get(provider) ?? 0)) {
        this.cooldown.set(provider, until)
        if (webProvider(provider)) this.windows[provider].wake()
        else this.modelWindows.get(provider)?.wake()
      }
    }
  }
  private async syncCooldowns() {
    if (!this.cooldowns) return
    try {
      this.mergeCooldowns(await this.cooldowns.read())
    } catch {
      // Fall back to the in-memory cooldown map if storage is unavailable.
    }
  }
  private persistCooldowns(now: number) {
    if (!this.cooldowns) return
    const active: Partial<Record<EngineId, number>> = {}
    for (const [provider, until] of this.cooldown) {
      if (validCooldown(until, now)) active[provider] = until
      else this.cooldown.delete(provider)
    }
    try {
      this.cooldowns.write(active)
    } catch {
      // Fall back to the in-memory cooldown map if storage is unavailable.
    }
  }
  private providerWindow(id: EngineId) {
    let gate = this.modelWindows.get(id)
    if (!gate) {
      gate = new ModelWindow()
      this.modelWindows.set(id, gate)
    }
    return gate
  }
  setLimits(limits: Settings['minuteLimits']) {
    this.windows.google.setLimit(limits.google)
    this.windows.bing.setLimit(limits.bing)
  }
  setProfiles(profiles: Settings['profiles']) {
    for (const [id, gate] of this.modelWindows) {
      if (isModelEngine(id)) {
        const profile = profiles[id]
        gate.setPolicy(profile?.concurrency, profile?.rpm)
      }
    }
  }
  clear() {
    // Cache invalidation and preference changes must not reset a server's Retry-After.
    this.revision++
    this.cache.clear()
  }
  private async fetch(job: Job, signal: AbortSignal) {
    const provider = webProvider(job.provider) ? job.provider : undefined
    const webGate = provider ? this.windows[provider] : undefined
    const modelGate = webGate ? undefined : this.providerWindow(job.provider)
    if (modelGate && isModelEngine(job.provider)) {
      modelGate.setPolicy(job.profile?.concurrency, job.profile?.rpm)
    }
    const gate = webGate ?? modelGate!
    const checkReady = () => {
      if (signal.aborted) throw new Error('cancelled')
      if ((this.cooldown.get(job.provider) ?? 0) > Date.now()) throw new HttpError(429)
    }
    const send = () => {
      checkReady()
      return this.fetcher(job, signal).catch((err) => {
        if (err instanceof HttpError && err.status === 429) {
          const now = Date.now()
          const waitMs = Math.min(maxCooldownMs, 1000 * Math.max(5, err.retryAfter || 0))
          const until = Math.max(now + waitMs, this.cooldown.get(job.provider) ?? 0)
          this.cooldown.set(job.provider, until)
          this.persistCooldowns(now)
          gate.wake()
        }
        throw err
      })
    }
    // Each actual HTTP attempt consumes one slot, including chunk and marker retries.
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw new Error('cancelled')
      if (this.cooldowns) await this.syncCooldowns()
      checkReady()
      try {
        return await gate.run(signal, send, job.realtime, checkReady)
      } catch (err) {
        if (!(err instanceof HttpError)) throw err
        // Never automatically resubmit paid requests.
        if (
          attempt ||
          ![502, 503, 504].includes(err.status) ||
          !(webGate || job.provider === 'mymemory') ||
          !(err.retryAfter <= 2)
        )
          throw err
        await delay(Math.max(600, err.retryAfter * 1000), signal)
      }
    }
  }
  async translate(...args: Parameters<TranslatorQueue['translateWithSource']>) {
    return (await this.translateWithSource(...args)).text
  }
  async translateWithSource(
    job: Job,
    hint: string | undefined,
    s: Settings,
    signal: AbortSignal,
    serviceTest = false,
  ): Promise<Translation> {
    if (signal.aborted) throw new Error('cancelled')
    const rev = this.revision
    const { senses, frame: rawFrame, webBio, ...base } = job
    const remote: Job = base
    const { text, provider, profile, source, target, tone } = remote
    if (webProvider(provider)) this.windows[provider].setLimit(s.minuteLimits[provider])
    // A connection check must reach the current provider even after a previous
    // success. Keep the same quota, cancellation and server cooldown handling.
    if (serviceTest) {
      const response = await this.fetch(job, signal)
      return typeof response === 'string' ? { text: response } : response
    }
    const frame = s.profiles[provider]?.selectionContext
      ? selectionFrame(rawFrame, text, s.glossary, target)
      : undefined
    if (frame && !webProvider(provider)) remote.frame = frame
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
      webBio,
      senses,
      frame,
    ])
    const prior = s.cache ? this.cache.get(key) : undefined
    if (prior !== undefined) return prior
    let entry = this.pending.get(key)
    if (!entry || entry.controller.signal.aborted) {
      const controller = new AbortController()
      const promise = (async () => {
        const { signal } = controller
        if (signal.aborted) throw new Error('cancelled')
        const kind = engine(provider).kind
        const src = kind === 'memory' && source === 'auto' ? await identify(text, hint) : source
        const limit =
          kind === 'memory'
            ? 480
            : kind === 'gtx' || kind === 'edge'
              ? 1700
              : kind === 'chat' || kind === 'claude' || kind === 'gemini'
                ? 3600
                : 5000
        const languages = new Set<Lang>()
        const translated = await translateText(
          text,
          async (chunk) => {
            const part = await this.fetch({ ...remote, text: chunk, source: src }, signal)
            if (typeof part === 'string') return part
            if (part.detected) languages.add(part.detected)
            return part.text
          },
          s.glossary,
          target,
          limit,
          s.enhance
            ? {
                source,
                senses,
                literal: tone === 'literal',
                webMT: webProvider(provider),
                webLabels: webProvider(provider) && job.webLabel,
                webBio: webProvider(provider) && webBio,
              }
            : undefined,
          webProvider(provider) ? frame : undefined,
        )
        // A mixed-language post should not inherit a random chunk's language.
        const detected = languages.size === 1 ? languages.values().next().value : undefined
        const result = { text: translated, detected }
        if (s.cache && !signal.aborted && rev === this.revision) this.cache.set(key, result)
        return result
      })()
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
    // A cancelled reader should not have to wait a minute for another reader's copy.
    return new Promise<Translation>((resolve, reject) => {
      const cancel = () => {
        current.users.delete(id)
        if (!current.users.size) current.controller.abort()
        reject(new Error('cancelled'))
      }
      signal.addEventListener('abort', cancel, { once: true })
      current.promise.then(resolve, reject).then(() => {
        signal.removeEventListener('abort', cancel)
        current.users.delete(id)
      })
    })
  }
}
