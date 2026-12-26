import type { Unzipped } from 'fflate'
import { type ArchiveAdapter, type ArchiveUnit, numericSort, tags } from './types'

const XLSX_PATH = /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/

function visibleTextNodes(container: Element): Element[] {
  const nodes: Element[] = []
  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const el = child as Element
    if (el.namespaceURI !== container.namespaceURI) continue
    if (el.localName === 't') {
      nodes.push(el)
    } else if (el.localName === 'r') {
      for (const runChild of Array.from(el.childNodes)) {
        if (runChild.nodeType !== Node.ELEMENT_NODE) continue
        const t = runChild as Element
        if (t.localName === 't' && t.namespaceURI === container.namespaceURI) nodes.push(t)
      }
    }
  }
  return nodes
}

function removePhonetics(container: Element) {
  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const el = child as Element
    if (
      el.namespaceURI === container.namespaceURI &&
      (el.localName === 'rPh' || el.localName === 'phoneticPr')
    ) {
      el.remove()
    }
  }
}

function preserveSpace(el: Element, value: string) {
  if (/^\s|\s$|\n/.test(value)) el.setAttribute('xml:space', 'preserve')
}

export const xlsxAdapter: ArchiveAdapter = {
  paths(files: Unzipped): string[] {
    return Object.keys(files)
      .filter((name) => XLSX_PATH.test(name))
      .sort(numericSort)
  },
  units(doc: Document): ArchiveUnit[] {
    return [...tags(doc, 'si'), ...tags(doc, 'is')].map((el) => {
      const visible = visibleTextNodes(el)
      return {
        text: visible.map((t) => t.textContent ?? '').join(''),
        write(dst: string, dual: boolean) {
          if (!dual) {
            visible.forEach((node, index) => {
              const next = index === 0 ? dst : ''
              node.textContent = next
              if (index === 0) preserveSpace(node, next)
            })
            removePhonetics(el)
            return
          }
          const last = visible.at(-1)
          if (last) {
            const next = (last.textContent ?? '') + '\n' + dst
            last.textContent = next
            preserveSpace(last, next)
          }
        },
      }
    })
  },
}
