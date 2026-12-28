import { mountPage } from './page'
import { rpc, type PageMessage, type PageState, type TabState } from '../shared/messages'

const TAB_STATE_INTERVAL_MS = 200

function summarizeTabState(state: PageState): TabState {
  return {
    running: state.running,
    busy: !!state.busy,
    done: state.done,
    total: state.total,
    failed: state.failed,
    lastError: state.lastError,
    captions: state.captions,
    blocked: state.blocked,
  }
}

export async function mountContentBridge(mount = mountPage, throttleMs = TAB_STATE_INTERVAL_MS) {
  let disposed = false
  let lastKey = ''
  let lastSent = 0
  let lastSummary: TabState | undefined
  let pending: TabState | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = (summary: TabState, force = false) => {
    if (disposed) return
    const key = JSON.stringify(summary)
    if (!force && key === lastKey) return
    lastKey = key
    lastSent = Date.now()
    void rpc('tabState', summary).catch(() => {})
  }

  const changed = (state: PageState) => {
    if (disposed) return
    const summary = summarizeTabState(state)
    lastSummary = summary
    const elapsed = Date.now() - lastSent
    if (!timer && (lastSent === 0 || elapsed >= throttleMs)) {
      flush(summary)
      return
    }
    pending = summary
    if (!timer) {
      timer = setTimeout(
        () => {
          timer = undefined
          const next = pending
          pending = undefined
          if (next) flush(next)
        },
        Math.max(0, throttleMs - elapsed),
      )
    }
  }

  const action = await mount({ changed })
  if (!action) {
    disposed = true
    if (timer !== undefined) clearTimeout(timer)
    return undefined
  }
  const onPageShow = (event: PageTransitionEvent) => {
    if (disposed || !event.persisted) return
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    const summary = pending ?? lastSummary
    pending = undefined
    if (summary) flush(summary, true)
  }
  const listener = (
    msg: PageMessage,
    sender: chrome.runtime.MessageSender,
    reply: (response?: unknown) => void,
  ) => {
    if (sender.id !== chrome.runtime.id || !msg?.action) return
    action(msg.action, msg.approved).then(reply, () => reply(undefined))
    return true
  }
  chrome.runtime.onMessage.addListener(listener)
  if (typeof window !== 'undefined') window.addEventListener?.('pageshow', onPageShow)
  return {
    action,
    dispose() {
      disposed = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      pending = undefined
      lastSummary = undefined
      chrome.runtime.onMessage.removeListener(listener)
      if (typeof window !== 'undefined') window.removeEventListener?.('pageshow', onPageShow)
    },
  }
}

if (
  typeof document !== 'undefined' &&
  document.body &&
  typeof chrome !== 'undefined' &&
  chrome.runtime?.onMessage
) {
  void mountContentBridge().catch(() => {})
}
