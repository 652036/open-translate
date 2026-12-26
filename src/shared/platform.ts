import type { Message, Page } from './messages'
import type { ProfileId } from './catalog'

// esbuild removes the other platform's branches from the standalone userscript.
declare const __OT_SCRIPT__: boolean
export const isUserscript = typeof __OT_SCRIPT__ !== 'undefined' && __OT_SCRIPT__

export interface ScriptBridge {
  // Private to the manager sandbox, never part of a content script message.
  keyFor: (id: ProfileId, url: string) => string | undefined
  send: (message: Message) => Promise<unknown>
  navigate: (page: Page, query?: string) => void
  scroll: () => void
}
let current: ScriptBridge | undefined
export function useScriptBridge(bridge: ScriptBridge) {
  current = bridge
}
export function scriptBridge() {
  if (!current) throw new Error('unavailable')
  return current
}
export function scrollPanelToTop() {
  if (isUserscript) scriptBridge().scroll()
  else window.scrollTo(0, 0)
}
