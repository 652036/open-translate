import { compact } from '../shared/text-utils'

export type Draft = { text: string; rect: DOMRect; apply: (result: string) => boolean }
const privateField =
  '[autocomplete*="cc-" i],[autocomplete*="password" i],[autocomplete~="one-time-code" i],[type=password i],[aria-secret=true]'
function privateControl(el: HTMLElement) {
  if (el.closest(privateField) || el.closest('[translate=no],.notranslate')) return true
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
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || privateControl(active)) return
  const rect = active.getBoundingClientRect()
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    const el = active
    if (el instanceof HTMLInputElement && !['text', 'search'].includes(el.type)) return
    if (el.disabled || el.readOnly) return
    const value = el.value
    let start = el.selectionStart ?? 0,
      end = el.selectionEnd ?? 0
    if (start === end) {
      start = 0
      end = value.length
    }
    const raw = value.slice(start, end)
    const text = removeTrigger ? raw.replace(/ {3}$/, '') : raw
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
    const selection = getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : document.createRange()
    if (range.collapsed || !active.contains(range.commonAncestorContainer))
      range.selectNodeContents(active)
    const raw = range.toString()
    const text = removeTrigger ? raw.replace(/ {3}$/, '') : raw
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
