import { compact } from '../shared/text'
import { composedClosest } from './segments'

export type Draft = { text: string; rect: DOMRect; apply: (result: string) => boolean }
const privateField =
  '[autocomplete*="cc-" i],[autocomplete*="password" i],[autocomplete~="one-time-code" i],[type=password i],[aria-secret=true]'
const tripleSpace = /[\u00a0 ]{3}$/
function privateControl(el: HTMLElement) {
  if (composedClosest(el, privateField) || composedClosest(el, '[translate=no],.notranslate'))
    return true
  return /passw(or)?d|secret|token|api[-_ ]?key|security[-_ ]?code|credit[-_ ]?card|cvv|cvc|(?:^|[^a-z])(?:otp|pin|2fa|mfa)(?:[^a-z]|$)|验证码|密码|密钥|银行卡|信用卡/i.test(
    [
      el.getAttribute('name'),
      el.id,
      el.getAttribute('aria-label'),
      el.getAttribute('placeholder'),
      el.getAttribute('autocomplete'),
    ].join(' '),
  )
}
function deepActiveElement(root: Document | ShadowRoot = document): Element | null {
  let active = root.activeElement
  while (active?.shadowRoot?.activeElement && active.shadowRoot.activeElement !== active) {
    active = active.shadowRoot.activeElement
  }
  return active
}
function stripTripleSpace(raw: string, caret?: number) {
  if (caret !== undefined && caret >= 3 && caret <= raw.length) {
    const before = raw.slice(0, caret)
    if (tripleSpace.test(before)) return before.replace(tripleSpace, '') + raw.slice(caret)
  }
  return raw.replace(tripleSpace, '')
}
function rootSelection(el: HTMLElement): Selection | null {
  const root = el.getRootNode()
  if (root instanceof ShadowRoot && 'getSelection' in root) {
    const getSel = (root as ShadowRoot & { getSelection?: () => Selection | null }).getSelection
    if (typeof getSel === 'function') return getSel.call(root) ?? getSelection()
  }
  return getSelection()
}
function dispatch(el: HTMLElement, text: string) {
  el.dispatchEvent(
    new InputEvent('input', {
      inputType: 'insertReplacementText',
      bubbles: true,
      composed: true,
      data: text,
    }),
  )
}
export function captureDraft(removeTrigger = false): Draft | undefined {
  const active = deepActiveElement()
  if (!(active instanceof HTMLElement) || privateControl(active)) return
  const rect = active.getBoundingClientRect()
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    const el = active
    if (el instanceof HTMLInputElement && !['text', 'search'].includes(el.type)) return
    if (el.disabled || el.readOnly) return
    const value = el.value
    let start = el.selectionStart ?? 0,
      end = el.selectionEnd ?? 0
    let caret: number | undefined
    if (start === end) {
      caret = start
      start = 0
      end = value.length
    }
    const raw = value.slice(start, end)
    const text = removeTrigger ? stripTripleSpace(raw, caret) : raw
    if (!text.trim()) return
    return {
      text,
      rect,
      apply(result) {
        if (!el.isConnected || el.value !== value || el.disabled || el.readOnly || privateControl(el))
          return false
        el.focus()
        el.setRangeText(result, start, end, 'end')
        dispatch(el, result)
        return true
      },
    }
  }
  if (active.isContentEditable) {
    const selection = rootSelection(active)
    const current = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined
    const range = current ? current.cloneRange() : document.createRange()
    let caret: number | undefined
    const collapsed = !current || range.collapsed || !active.contains(range.commonAncestorContainer)
    if (collapsed) range.selectNodeContents(active)
    const raw = range.toString()
    if (removeTrigger && collapsed && current && active.contains(current.startContainer)) {
      const before = document.createRange()
      before.setStart(range.startContainer, range.startOffset)
      before.setEnd(current.startContainer, current.startOffset)
      caret = before.toString().length
    }
    const text = removeTrigger ? stripTripleSpace(raw, caret) : raw
    if (!compact(text) || !selection) return
    return {
      text,
      rect,
      apply(result) {
        if (
          !active.isConnected ||
          !active.isContentEditable ||
          !active.contains(range.commonAncestorContainer) ||
          raw !== range.toString() ||
          privateControl(active)
        )
          return false
        active.focus()
        selection.removeAllRanges()
        selection.addRange(range)
        // Preserve undo in rich editors where supported.
        if (!document.execCommand('insertText', false, result)) {
          range.deleteContents()
          range.insertNode(document.createTextNode(result))
          range.collapse(false)
          dispatch(active, result)
        }
        return true
      },
    }
  }
}
