const sheets = new WeakMap<object, Map<string, CSSStyleSheet>>()

function getSheet(doc: object, text: string): CSSStyleSheet {
  let byText = sheets.get(doc)
  let style = byText?.get(text)
  if (!style) {
    style = new CSSStyleSheet()
    style.replaceSync(text)
    if (!byText) {
      byText = new Map()
      sheets.set(doc, byText)
    }
    byText.set(text, style)
  }
  return style
}

/** Constructed styles also work on pages that forbid inline style elements. */
export function addSheet(target: ShadowRoot | Document, text: string): boolean {
  try {
    const adopted = target.adoptedStyleSheets
    if (!adopted) throw new Error('adoptedStyleSheets unavailable')
    const doc = (target instanceof Document ? target : target.ownerDocument) ?? document
    const style = getSheet(doc, text)
    if (!adopted.includes(style)) target.adoptedStyleSheets = [...adopted, style]
    return true
  } catch {
    const style = document.createElement('style')
    style.textContent = text
    if (target instanceof Document) (target.head ?? target.documentElement).append(style)
    else target.append(style)
    return false
  }
}
