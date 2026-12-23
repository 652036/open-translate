import { mountPage } from './page'
import type { PageMessage } from '../shared/messages'

export async function mountContentBridge(mount = mountPage) {
  const action = await mount()
  if (!action) return undefined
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
  return {
    action,
    dispose() {
      chrome.runtime.onMessage.removeListener(listener)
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
