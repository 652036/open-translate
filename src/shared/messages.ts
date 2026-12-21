import type { Bookmark, Settings, Rule } from './settings'
import { webProvider, type EngineId } from './catalog'
import type { Lang, Source } from './languages'
import { localTranslate } from './native'
import { needsSense, senseHints, type SelectionFrame, type LocalWindow } from './senses'
import { isUserscript, scriptBridge } from './platform'

export type Page =
  'text' | 'documents' | 'library' | 'glossary' | 'settings' | 'services' | 'sites' | 'privacy'
export type PageState = {
  running: boolean
  busy?: boolean
  total: number
  done: number
  failed: number
  captions: boolean
  voice?: boolean
  lastError?: string
  blocked: boolean
  scope: Settings['scope']
  detected?: Lang
  host: string
  focused?: boolean
}
export type Action =
  | 'toggle'
  | 'full'
  | 'start'
  | 'stop'
  | 'selection'
  | 'input'
  | 'captions'
  | 'voice'
  | 'status'
  | 'settings'
  | 'retry'
  | 'screenshot'
export type PageMessage = {
  action: Action
  approved?: boolean
  enable?: boolean
  broadcast?: boolean
  consentOnly?: boolean
}
export type TabSession = {
  running: boolean
  scope: Settings['scope']
  captions?: boolean
}
export type Config = {
  settings: Settings
  approved: boolean
  configured: EngineId[]
  topHost?: string
  topBlocked?: boolean
  session?: TabSession
}
export type Translation = { text: string; detected?: Lang }
type Connection = Pick<Settings, 'provider' | 'connectionId'>
export type Batch = Connection & {
  text: string
  source: Source
  target: Lang
  hint?: string
  previous?: string
  realtime?: boolean
  webPrevious?: string
  webLabel?: boolean
  webBio?: boolean
  senses?: string[]
  frame?: SelectionFrame
  group: string
}
export type Handoff = { name: string; kind: 'image' | 'pdf'; url?: string; data?: string }
export interface Protocol {
  speechWorker: [undefined, string]
  config: [undefined, Config]
  save: [{ patch: Partial<Settings>; secret?: string; approve?: boolean }, Config]
  approve: [Connection, boolean]
  revoke: [undefined, Config]
  translate: [Batch, Translation]
  cancel: [string, boolean]
  open: [{ page: Page }, boolean]
  add: [Omit<Bookmark, 'id' | 'created'>, boolean]
  items: [undefined, Bookmark[]]
  forget: [string, Bookmark[]]
  clear: [undefined, boolean]
  rule: [Rule, Config]
  consume: [string, Handoff | undefined]
  capture: [undefined, string]
  sendImage: [string, boolean]
  pdf: [number, boolean]
  page: [{ tabId: number; action: Action; approved?: boolean; frameId?: number }, PageState]
  syncTab: [
    {
      action: 'start' | 'stop' | 'full' | 'captions' | 'retry'
      scope?: Settings['scope']
      enable?: boolean
    },
    boolean,
  ]
  requestConsent: [undefined, boolean]
}
export type Message<K extends keyof Protocol = keyof Protocol> = { type: K; data: Protocol[K][0] }
export type ResponseEnvelope<T> = { ok: true; value: T } | { ok: false; error: string }
export async function rpc<K extends keyof Protocol>(
  type: K,
  ...args: Protocol[K][0] extends undefined ? [] : [Protocol[K][0]]
): Promise<Protocol[K][1]> {
  if (isUserscript) {
    return scriptBridge().send({ type, data: args[0] }) as Promise<Protocol[K][1]>
  } else {
    const reply = (await chrome.runtime.sendMessage({ type, data: args[0] })) as ResponseEnvelope<
      Protocol[K][1]
    >
    if (!reply?.ok) throw new Error(reply?.error || 'failed')
    return reply.value
  }
}
export function confirmProvider({ provider, connectionId }: Settings) {
  return rpc('approve', { provider, connectionId })
}
export async function translate(...args: Parameters<typeof translateWithSource>) {
  return (await translateWithSource(...args)).text
}
export async function translateWithSource(
  s: Settings,
  text: string,
  group: string,
  options: Partial<
    Pick<
      Batch,
      | 'source'
      | 'target'
      | 'hint'
      | 'previous'
      | 'webPrevious'
      | 'webLabel'
      | 'webBio'
      | 'frame'
      | 'senses'
      | 'realtime'
    >
  > & { localContext?: string | LocalWindow } = {},
): Promise<Translation> {
  const { source = s.source, target = s.target, hint } = options
  if (text.length > 30000) throw new Error('length')
  if (s.provider === 'native') return { text: await localTranslate(s, text, source, target, hint) }
  return rpc('translate', {
    text,
    group,
    hint,
    realtime: options.realtime,
    previous: s.profiles[s.provider]?.context ? options.previous : undefined,
    webPrevious: s.profiles[s.provider]?.pageContext ? options.webPrevious : undefined,
    webLabel: options.webLabel,
    webBio: options.webBio,
    frame: s.profiles[s.provider]?.selectionContext ? options.frame : undefined,
    senses:
      s.enhance && webProvider(s.provider) && needsSense(text, source, target)
        ? (options.senses ?? senseHints(text, options.localContext ?? options.previous))
        : undefined,
    provider: s.provider,
    connectionId: s.connectionId,
    source,
    target,
  })
}
export function cancel(group: string) {
  rpc('cancel', group).catch(() => {})
}
export function newGroup() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}
export function aggregatePageState(top: PageState, subframes: PageState[]): PageState {
  if (!subframes.length) return top
  let total = top.total
  let done = top.done
  let failed = top.failed
  let running = top.running
  let busy = !!top.busy
  let captions = top.captions
  let voice = top.voice
  let lastError = top.lastError
  for (const sub of subframes) {
    total += sub.total
    done += sub.done
    failed += sub.failed
    running = running || sub.running
    busy = busy || !!sub.busy
    captions = captions || sub.captions
    if (sub.voice === true) voice = true
    else if (sub.voice === false && voice === undefined) voice = false
    if (!lastError && sub.lastError) lastError = sub.lastError
  }
  return {
    ...top,
    total,
    done,
    failed,
    running,
    busy,
    captions,
    voice,
    lastError,
  }
}
export async function pageMessage(
  tabId: number,
  action: Action,
  approved = false,
  frameId?: number,
): Promise<PageState> {
  return rpc('page', { tabId, action, approved, frameId })
}
