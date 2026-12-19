/** Constructed styles also work on pages that forbid inline style elements. */
export function addSheet(target: ShadowRoot | Document, text: string) {
  try {
    const style = new CSSStyleSheet()
    style.replaceSync(text)
    target.adoptedStyleSheets = [...target.adoptedStyleSheets, style]
  } catch {
    const style = document.createElement('style')
    style.textContent = text
    if (target instanceof Document) (target.head ?? target.documentElement).append(style)
    else target.append(style)
  }
}
