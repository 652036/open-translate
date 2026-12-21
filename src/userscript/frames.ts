import type { PageState } from '../shared/messages'
import type { Settings } from '../shared/settings'

const ipcSecretKey = 'ot.ipc.secret.v1'

// Pure-JS SHA-256 (FIPS 180-4) so frame IPC authentication works synchronously
// on both HTTP and HTTPS origins without relying on crypto.subtle.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)
  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a,
    h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19
  const w = new Uint32Array(64)
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3)
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, '0')).join('')
}

function randomHex(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}

function equalConstTime(a: string, b: string) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export type FrameActionKind = 'start' | 'stop' | 'full' | 'retry' | 'captions' | 'settings'

export type FramePayload =
  | { kind: 'hello' }
  | { kind: 'status'; state: PageState }
  | { kind: 'requestAction'; action: 'toggle' | 'full' }
  | { kind: 'requestConsent' }
  | {
      kind: 'welcome'
      topHost: string
      topBlocked: boolean
      running: boolean
      scope: Settings['scope']
      captions: boolean
    }
  | {
      kind: 'action'
      action: FrameActionKind
      enable?: boolean
      topHost: string
      topBlocked: boolean
    }

export type FrameEnvelope = {
  __otFrame: 1
  tabId: string
  frameId: string
  seq: number
  payload: FramePayload
  mac: string
}

export function signEnvelope(
  secret: string,
  tabId: string,
  frameId: string,
  seq: number,
  payload: FramePayload,
): FrameEnvelope {
  const mac = sha256Hex(`${secret}|${tabId}|${frameId}|${seq}|${JSON.stringify(payload)}`)
  return { __otFrame: 1, tabId, frameId, seq, payload, mac }
}

export function verifyEnvelope(
  raw: unknown,
  secret: string,
  expectedTabId: string | undefined,
  seenSeq: Map<string, number>,
): FrameEnvelope | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const env = raw as Partial<FrameEnvelope>
  if (
    env.__otFrame !== 1 ||
    typeof env.tabId !== 'string' ||
    typeof env.frameId !== 'string' ||
    !env.frameId ||
    typeof env.seq !== 'number' ||
    !Number.isInteger(env.seq) ||
    env.seq <= 0 ||
    typeof env.mac !== 'string' ||
    !env.payload ||
    typeof env.payload !== 'object'
  )
    return undefined
  if (expectedTabId !== undefined && env.tabId !== expectedTabId) return undefined
  const last = seenSeq.get(env.frameId) ?? 0
  if (env.seq <= last) return undefined
  const expected = sha256Hex(
    `${secret}|${env.tabId}|${env.frameId}|${env.seq}|${JSON.stringify(env.payload)}`,
  )
  if (!equalConstTime(env.mac, expected)) return undefined
  seenSeq.set(env.frameId, env.seq)
  return env as FrameEnvelope
}

function loadIpcSecret(create: boolean): string {
  try {
    const existing = GM_getValue(ipcSecretKey)
    if (typeof existing === 'string' && /^[0-9a-f]{64}$/.test(existing)) return existing
    if (!create) return ''
    const fresh = randomHex(32)
    GM_setValue(ipcSecretKey, fresh)
    return fresh
  } catch {
    return ''
  }
}

type ChildEntry = {
  win: Window
  origin: string
  state?: PageState
}

export class TopFrameHub {
  readonly tabId = randomHex(16)
  private readonly frameId = 'top'
  private secret = loadIpcSecret(true)
  private seq = 0
  private seenSeq = new Map<string, number>()
  private children = new Map<string, ChildEntry>()
  private snapshot: () => {
    topHost: string
    topBlocked: boolean
    running: boolean
    scope: Settings['scope']
    captions: boolean
  }
  private onStatus: () => void
  private onAction: (action: 'toggle' | 'full') => void
  private onConsent: () => void

  constructor(options: {
    snapshot: () => {
      topHost: string
      topBlocked: boolean
      running: boolean
      scope: Settings['scope']
      captions: boolean
    }
    onStatus: () => void
    onAction: (action: 'toggle' | 'full') => void
    onConsent: () => void
  }) {
    this.snapshot = options.snapshot
    this.onStatus = options.onStatus
    this.onAction = options.onAction
    this.onConsent = options.onConsent
    window.addEventListener('message', this.handleMessage)
    if (typeof GM_addValueChangeListener === 'function') {
      GM_addValueChangeListener(ipcSecretKey, (_, __, next) => {
        if (typeof next === 'string' && /^[0-9a-f]{64}$/.test(next)) this.secret = next
      })
    }
  }

  private handleMessage = (e: MessageEvent) => {
    if (!this.secret || !e.source || e.source === window) return
    const raw = e.data as Partial<FrameEnvelope> | undefined
    if (!raw || raw.__otFrame !== 1) return
    const expectedTabId = raw.payload?.kind === 'hello' ? '' : this.tabId
    const env = verifyEnvelope(raw, this.secret, expectedTabId, this.seenSeq)
    if (!env) return
    const win = e.source as Window
    const origin = e.origin && e.origin !== 'null' ? e.origin : '*'
    if (env.payload.kind === 'hello') {
      this.children.set(env.frameId, { win, origin, state: this.children.get(env.frameId)?.state })
      const snap = this.snapshot()
      this.postTo(win, origin, {
        kind: 'welcome',
        topHost: snap.topHost,
        topBlocked: snap.topBlocked,
        running: snap.running,
        scope: snap.scope,
        captions: snap.captions,
      })
      return
    }
    const child = this.children.get(env.frameId)
    if (!child || child.win !== win) return
    if (env.payload.kind === 'status') {
      child.state = env.payload.state
      this.onStatus()
    } else if (env.payload.kind === 'requestAction') {
      this.onAction(env.payload.action)
    } else if (env.payload.kind === 'requestConsent') {
      this.onConsent()
    }
  }

  private postTo(win: Window, origin: string, payload: FramePayload) {
    if (!this.secret) return
    try {
      const env = signEnvelope(this.secret, this.tabId, this.frameId, ++this.seq, payload)
      win.postMessage(env, origin)
    } catch {
      /* Ignore detached or cross-origin restricted frames. */
    }
  }

  broadcast(action: FrameActionKind, enable?: boolean) {
    const snap = this.snapshot()
    for (const [id, child] of this.children) {
      if (child.win.closed) {
        this.children.delete(id)
        this.seenSeq.delete(id)
        continue
      }
      this.postTo(child.win, child.origin, {
        kind: 'action',
        action,
        enable,
        topHost: snap.topHost,
        topBlocked: snap.topBlocked,
      })
    }
  }

  states(): PageState[] {
    const list: PageState[] = []
    for (const [id, child] of this.children) {
      if (child.win.closed) {
        this.children.delete(id)
        this.seenSeq.delete(id)
        continue
      }
      if (child.state) list.push(child.state)
    }
    return list
  }
}

export class SubframeClient {
  readonly frameId = randomHex(12)
  private secret = loadIpcSecret(false)
  private tabId = ''
  private seq = 0
  private seenSeq = new Map<string, number>()
  private retries = 0
  private retryTimer = 0
  private onWelcome: (msg: Extract<FramePayload, { kind: 'welcome' }>) => void
  private onAction: (msg: Extract<FramePayload, { kind: 'action' }>) => void

  constructor(options: {
    onWelcome: (msg: Extract<FramePayload, { kind: 'welcome' }>) => void
    onAction: (msg: Extract<FramePayload, { kind: 'action' }>) => void
  }) {
    this.onWelcome = options.onWelcome
    this.onAction = options.onAction
    window.addEventListener('message', this.handleMessage)
    if (typeof GM_addValueChangeListener === 'function') {
      GM_addValueChangeListener(ipcSecretKey, (_, __, next) => {
        if (typeof next === 'string' && /^[0-9a-f]{64}$/.test(next)) {
          this.secret = next
          if (!this.tabId) this.sendHello()
        }
      })
    }
    this.sendHello()
  }

  private handleMessage = (e: MessageEvent) => {
    if (!this.secret || e.source !== window.top) return
    const env = verifyEnvelope(e.data, this.secret, this.tabId || undefined, this.seenSeq)
    if (!env || env.frameId !== 'top') return
    if (env.payload.kind === 'welcome') {
      this.tabId = env.tabId
      clearTimeout(this.retryTimer)
      this.onWelcome(env.payload)
    } else if (env.payload.kind === 'action' && this.tabId && env.tabId === this.tabId) {
      this.onAction(env.payload)
    }
  }

  private postToTop(payload: FramePayload, tabId = this.tabId) {
    if (!this.secret) this.secret = loadIpcSecret(false)
    if (!this.secret) return
    try {
      const env = signEnvelope(this.secret, tabId, this.frameId, ++this.seq, payload)
      window.top?.postMessage(env, '*')
    } catch {
      /* Ignore if top frame is unreachable. */
    }
  }

  private sendHello() {
    if (this.tabId) return
    this.postToTop({ kind: 'hello' }, '')
    if (this.retries < 5) {
      const wait = [120, 300, 600, 1200, 2000][this.retries++]
      clearTimeout(this.retryTimer)
      this.retryTimer = window.setTimeout(() => this.sendHello(), wait)
    }
  }

  reportStatus(state: PageState) {
    if (!this.tabId) return
    this.postToTop({ kind: 'status', state })
  }

  requestAction(action: 'toggle' | 'full') {
    if (!this.tabId) return
    this.postToTop({ kind: 'requestAction', action })
  }

  requestConsent() {
    if (!this.tabId) return
    this.postToTop({ kind: 'requestConsent' })
  }
}
