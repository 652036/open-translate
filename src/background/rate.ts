import {
  DEFAULT_CONCURRENCY,
  MAX_CONCURRENCY,
  MIN_CONCURRENCY,
  type EngineId,
  type WebProvider,
} from '../shared/catalog'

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
  private paused = new Set<() => void>()
  private running = 0
  constructor(private readonly limit: number) {}
  get hasUrgent() {
    return this.urgent.size > 0
  }
  async run<T>(job: () => Promise<T>, signal?: AbortSignal, urgent = false, resume = false): Promise<T> {
    check(signal)
    if (this.running >= this.limit) {
      const queue = urgent ? this.urgent : resume ? this.paused : this.waiting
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
      const queue = this.urgent.size ? this.urgent : this.paused.size ? this.paused : this.waiting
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
  private active = 0
  private readonly concurrency = 3
  private starts: number[] = []
  private limit?: number
  private waiter?: AbortController
  private waiterUrgent = false
  constructor(
    private id: WebProvider,
    private readonly log?: StartLog,
  ) {}

  wake() {
    this.waiter?.abort()
  }

  setLimit(limit?: number) {
    if (limit === this.limit) return
    this.limit = limit
    this.wake()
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

  async run<T>(signal: AbortSignal, send: () => Promise<T>, urgent = false, checkReady?: () => void) {
    // Serialize admission, not the request. Delays are outside the network timeout.
    check(signal)
    checkReady?.()
    if (urgent && !this.waiterUrgent) this.wake()
    let resume = false
    for (;;) {
      check(signal)
      checkReady?.()
      const result = await this.serial.run(
        async () => {
          for (;;) {
            check(signal)
            checkReady?.()
            const limit = this.limit
            const { wait, available } = await this.remaining()
            if (this.limit !== limit) continue
            check(signal)
            checkReady?.()
            // Do not log a start for an HTTP request still waiting for a connection.
            // The same waiter can yield to realtime work at either limit.
            if (wait > 0 || this.active >= this.concurrency) {
              if (!urgent && this.serial.hasUrgent) return null
              const waiter = (this.waiter = new AbortController())
              this.waiterUrgent = urgent
              try {
                await delay(Math.min(wait || 20_000, 20_000), AbortSignal.any([signal, waiter.signal]))
              } catch (err) {
                if (!waiter.signal.aborted) throw err
              } finally {
                if (this.waiter === waiter) {
                  this.waiter = undefined
                  this.waiterUrgent = false
                }
              }
              check(signal)
              checkReady?.()
              if (!urgent && this.serial.hasUrgent) return null
              continue
            }
            const release = await this.log?.reserve?.(signal, available, limit)
            if (release === null) continue
            try {
              if (release && (await this.remaining()).wait > 0) continue
              if (this.limit !== limit) continue
              check(signal)
              checkReady?.()
              const response = send().finally(() => {
                this.active--
                if (this.active === this.concurrency - 1) this.wake()
              })
              this.active++
              this.starts.unshift(Date.now())
              this.log?.write([...this.starts])
              return { response }
            } finally {
              release?.()
            }
          }
        },
        signal,
        urgent,
        resume,
      )
      if (result) return result.response
      // Restore the interrupted paragraph ahead of later ordinary requests.
      resume = true
    }
  }
}

export class ModelWindow {
  private serial = new Pool(1)
  private active = 0
  private concurrency = DEFAULT_CONCURRENCY
  private rpm?: number
  private starts: number[] = []
  private waiter?: AbortController
  private waiterUrgent = false

  wake() {
    this.waiter?.abort()
  }

  setPolicy(concurrency?: number, rpm?: number) {
    const nextConcurrency =
      typeof concurrency === 'number' && Number.isFinite(concurrency)
        ? Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, Math.round(concurrency)))
        : DEFAULT_CONCURRENCY
    const nextRpm = typeof rpm === 'number' && Number.isSafeInteger(rpm) && rpm > 0 ? rpm : undefined
    if (nextConcurrency === this.concurrency && nextRpm === this.rpm) return
    this.concurrency = nextConcurrency
    this.rpm = nextRpm
    this.wake()
  }

  private waitMs(now: number) {
    this.starts = this.starts.filter((time) => recentStart(time, now))
    if (!this.rpm || this.starts.length < this.rpm) return 0
    return Math.max(0, this.starts[this.rpm - 1] + minute - now)
  }

  async run<T>(signal: AbortSignal, send: () => Promise<T>, urgent = false, checkReady?: () => void) {
    check(signal)
    checkReady?.()
    if (urgent && !this.waiterUrgent) this.wake()
    let resume = false
    for (;;) {
      check(signal)
      checkReady?.()
      const result = await this.serial.run(
        async () => {
          for (;;) {
            check(signal)
            checkReady?.()
            const wait = this.waitMs(Date.now())
            if (wait > 0 || this.active >= this.concurrency) {
              if (!urgent && this.serial.hasUrgent) return null
              const waiter = (this.waiter = new AbortController())
              this.waiterUrgent = urgent
              try {
                await delay(Math.min(wait || 20_000, 20_000), AbortSignal.any([signal, waiter.signal]))
              } catch (err) {
                if (!waiter.signal.aborted) throw err
              } finally {
                if (this.waiter === waiter) {
                  this.waiter = undefined
                  this.waiterUrgent = false
                }
              }
              check(signal)
              checkReady?.()
              if (!urgent && this.serial.hasUrgent) return null
              continue
            }
            check(signal)
            checkReady?.()
            const response = send().finally(() => {
              this.active--
              if (this.active < this.concurrency) this.wake()
            })
            this.active++
            this.starts.unshift(Date.now())
            return { response }
          }
        },
        signal,
        urgent,
        resume,
      )
      if (result) return result.response
      resume = true
    }
  }
}
