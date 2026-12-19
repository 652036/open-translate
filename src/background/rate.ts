/** Only the keyless Google web endpoint uses this rolling request budget. */
export const googlePerMinute = 100
export const googleWindowMs = 60_000
export const googleStartsKey = 'ot.google.starts.v1'

export function recentGoogleStart(time: number, now: number) {
  return Number.isSafeInteger(time) && time > now - googleWindowMs && time <= now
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
  private running = 0
  constructor(private readonly limit: number) {}
  async run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    check(signal)
    if (this.running >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const ready = () => {
          signal?.removeEventListener('abort', cancel)
          resolve()
        }
        const cancel = () => {
          this.waiting.delete(ready)
          reject(new Error('cancelled'))
        }
        this.waiting.add(ready)
        signal?.addEventListener('abort', cancel, { once: true })
      })
    } else this.running++
    try {
      check(signal)
      return await job()
    } finally {
      const next = this.waiting.values().next().value
      if (next) {
        this.waiting.delete(next)
        next()
      } else this.running--
    }
  }
}

export interface StartLog {
  read(): unknown | Promise<unknown>
  write(starts: number[]): void
  /** In a userscript, return a cleanup callback on admission or null to recheck
   * after another document wins a simultaneous reservation. */
  reserve?(signal: AbortSignal, available: number): Promise<(() => void) | null>
}

export class GoogleWindow {
  private serial = new Pool(1)
  private starts: number[] = []
  constructor(private readonly log?: StartLog) {}

  private async remaining() {
    const stored = await this.log?.read()
    const now = Date.now()
    const recent = (time: number) => recentGoogleStart(time, now)
    this.starts = this.starts.filter(recent)
    if (Array.isArray(stored)) {
      // Never lose a local start if a manager's shared snapshot lags behind.
      const shared = stored
        .filter(recent)
        .sort((a, b) => b - a)
        .slice(0, googlePerMinute)
      for (let i = 0; i < shared.length; i++) this.starts[i] = Math.max(this.starts[i] ?? 0, shared[i])
    }
    return this.starts.length < googlePerMinute ? 0 : this.starts.at(-1)! + googleWindowMs - now
  }

  async run<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
    // Serialize admission, not the request. Delays are outside the network timeout.
    const { response } = await this.serial.run(async () => {
      for (;;) {
        check(signal)
        const wait = await this.remaining()
        if (wait > 0) {
          // Re-read session storage during long waits, including in MV3 workers.
          await delay(Math.min(wait, 20_000), signal)
          continue
        }
        const release = await this.log?.reserve?.(signal, googlePerMinute - this.starts.length)
        if (release === null) continue
        try {
          if (release && (await this.remaining()) > 0) continue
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
