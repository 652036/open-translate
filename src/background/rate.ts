import type { EngineId, WebProvider } from '../shared/catalog'

// The short burst window and an optional user-selected rolling minute
// are independent. Keep one minute of timestamps even if no minute cap is set
// so changing it cannot reset recently used slots.
export const minute = 60_000
export const burstMs = { google: 1050, bing: 1250 } as const
export const burstLimit = 20
export const startsKey = (id: WebProvider) => 'ot.' + id + '.starts.v1'
export const cooldownKey = 'ot.cooldowns.v1'
export const maxCooldownMs = 900_000

export function validCooldown(deadline: unknown, now: number): deadline is number {
  return (
    typeof deadline === 'number' &&
    Number.isSafeInteger(deadline) &&
    deadline > now &&
    deadline <= now + maxCooldownMs
  )
}

export function recentStart(time: number, now: number) {
  return Number.isSafeInteger(time) && time > now - minute && time <= now
}

export function budget(id: WebProvider, starts: number[], now: number, limit?: number) {
  // Newest first. After the limit is lowered, wait for the Nth newest
  // entry to expire, not just the oldest one.
  const interval = burstMs[id]
  let recent = 0
  while (recent < starts.length && starts[recent] > now - interval) recent++
  const burstWait = recent < burstLimit ? 0 : starts[burstLimit - 1] + interval - now
  const minuteWait = !limit || starts.length < limit ? 0 : starts[limit - 1] + minute - now
  return {
    wait: Math.max(burstWait, minuteWait),
    available: Math.min(burstLimit - recent, limit ? limit - starts.length : Infinity),
  }
}

function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('cancelled')
}

export function delay(ms: number, signal: AbortSignal) {
  check(signal)
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    function cancel() {
      clearTimeout(timer)
      reject(new Error('cancelled'))
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

export class Pool {
  private waiting = new Set<() => void>()
  private urgent = new Set<() => void>()
  private running = 0
  constructor(private readonly limit: number) {}
  async run<T>(job: () => Promise<T>, signal?: AbortSignal, urgent = false): Promise<T> {
    check(signal)
    if (this.running >= this.limit) {
      const queue = urgent ? this.urgent : this.waiting
      await new Promise<void>((resolve, reject) => {
        const ready = () => {
          signal?.removeEventListener('abort', cancel)
          resolve()
        }
        const cancel = () => {
          queue.delete(ready)
          reject(new Error('cancelled'))
        }
        queue.add(ready)
        signal?.addEventListener('abort', cancel, { once: true })
      })
    } else this.running++
    try {
      check(signal)
      return await job()
    } finally {
      const queue = this.urgent.size ? this.urgent : this.waiting
      const next = queue.values().next().value
      if (next) {
        queue.delete(next)
        next()
      } else this.running--
    }
  }
}

export interface CooldownStore {
  read(): unknown | Promise<unknown>
  write(cooldowns: Partial<Record<EngineId, number>>): void
  subscribe?(onUpdate: (cooldowns: unknown) => void): void
}

export interface StartLog {
  read(): unknown | Promise<unknown>
  write(starts: number[]): void
  /** In a userscript, return a cleanup callback on admission or null to recheck
   * after another document wins a simultaneous reservation. */
  reserve?(signal: AbortSignal, available: number, limit?: number): Promise<(() => void) | null>
}

export class WebWindow {
  private serial = new Pool(1)
  private starts: number[] = []
  private limit?: number
  private wake?: AbortController
  constructor(
    private id: WebProvider,
    private readonly log?: StartLog,
  ) {}

  setLimit(limit?: number) {
    if (limit === this.limit) return
    this.limit = limit
    this.wake?.abort()
  }

  private async remaining() {
    const stored = await this.log?.read()
    const now = Date.now()
    const recent = (time: number) => recentStart(time, now)
    this.starts = this.starts.filter(recent)
    if (Array.isArray(stored)) {
      // Never lose a local start if a manager's shared snapshot lags behind.
      const shared = stored.filter(recent).sort((a, b) => b - a)
      for (let i = 0; i < shared.length; i++) this.starts[i] = Math.max(this.starts[i] ?? 0, shared[i])
    }
    return budget(this.id, this.starts, now, this.limit)
  }

  async run<T>(signal: AbortSignal, send: () => Promise<T>) {
    // Serialize admission, not the request. Delays are outside the network timeout.
    const { response } = await this.serial.run(async () => {
      for (;;) {
        check(signal)
        const limit = this.limit
        const { wait, available } = await this.remaining()
        if (this.limit !== limit) continue
        if (wait > 0) {
          const wake = (this.wake = new AbortController())
          try {
            await delay(Math.min(wait, 20_000), AbortSignal.any([signal, wake.signal]))
          } catch (err) {
            if (!wake.signal.aborted) throw err
          } finally {
            this.wake = undefined
          }
          continue
        }
        const release = await this.log?.reserve?.(signal, available, limit)
        if (release === null) continue
        try {
          if (release && (await this.remaining()).wait > 0) continue
          if (this.limit !== limit) continue
          check(signal)
          const response = send()
          this.starts.unshift(Date.now())
          this.log?.write([...this.starts])
          return { response }
        } finally {
          release?.()
        }
      }
    }, signal)
    return response
  }
}
