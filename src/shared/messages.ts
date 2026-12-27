import type { Bookmark, Settings, Rule } from './settings'
import { webProvider, type EngineId } from './catalog'
import type { Lang, Source } from './languages'
import { localTranslate } from './native'
import { needsSense, senseHints, type SelectionFrame, type LocalWindow } from './senses'
import { isUserscript, scriptBridge } from './platform'
import type { CommandBindings } from './shortcuts'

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
  | 'mode'
export type PageMessage = { action: Action; approved?: boolean }
export type Config = { settings: Settings; approved: boolean; configured: EngineId[] }
export type Translation = { text: string; detected?: Lang }
export const serviceSample = 'Hello, world!'
type Connection = Pick<Settings, 'provider' | 'connectionId'>
export type Batch = Connection & {
  text: string
  source: Source
  target: Lang
  hint?: string
  previous?: string
  realtime?: boolean
  serviceTest?: boolean
  webPrevious?: string
  webLabel?: boolean
  webBio?: boolean
  senses?: string[]
  frame?: SelectionFrame
  group: string
}
export type TabState = Pick<
  PageState,
  'running' | 'busy' | 'done' | 'total' | 'failed' | 'lastError' | 'captions' | 'blocked'
>
export type Handoff = { name: string; kind: 'image' | 'pdf'; url?: string; data?: string }
export interface Protocol {
  speechWorker: [undefined, string]
  config: [undefined, Config]
  commands: [undefined, CommandBindings]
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
  tabState: [TabState, boolean]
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
const nativeGroups = new Map<string, { controller: AbortController; users: number }>()

async function withNativeGroup<T>(group: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const record = nativeGroups.get(group) ?? { controller: new AbortController(), users: 0 }
  nativeGroups.set(group, record)
  record.users++
  try {
    return await run(record.controller.signal)
  } finally {
    if (--record.users === 0 && nativeGroups.get(group) === record) nativeGroups.delete(group)
  }
}

export async function testSavedService(s: Settings, group: string) {
  const target = s.target === 'en' ? 'zh-CN' : s.target
  if (s.provider === 'native')
    return withNativeGroup(group, (signal) =>
      localTranslate(
        { ...s, glossary: [], enhance: false },
        serviceSample,
        'en',
        target,
        undefined,
        signal,
      ),
    )
  const result = await rpc('translate', {
    provider: s.provider,
    connectionId: s.connectionId,
    source: 'en',
    target,
    text: serviceSample,
    group,
    serviceTest: true,
  })
  return result.text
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
  if (s.provider === 'native')
    return {
      text: await withNativeGroup(group, (signal) =>
        localTranslate(s, text, source, target, hint, signal),
      ),
    }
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
  const record = nativeGroups.get(group)
  if (record) {
    nativeGroups.delete(group)
    record.controller.abort()
  }
  rpc('cancel', group).catch(() => {})
}
export function newGroup() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}
export async function pageMessage(tabId: number, action: Action, approved = false): Promise<PageState> {
  try {
    const state = await chrome.tabs.sendMessage(tabId, { action, approved } satisfies PageMessage, {
      frameId: 0,
    })
    if (state) return state
  } catch {
    /* Restricted tabs have no content script. */
  }
  throw new Error('unavailable')
}
