import type { Unzipped } from 'fflate'
import type { BilingualExportOptions } from '../model'

export type XmlParser = (bytes: Uint8Array) => Document

export interface ArchiveUnit {
  text: string
  write: (dst: string, dual: boolean, lang: string, bilingual?: BilingualExportOptions) => void
}

export interface ArchiveAdapter {
  paths: (files: Unzipped, parseXml: XmlParser) => string[]
  titles?: (files: Unzipped, parseXml: XmlParser) => Map<string, string>
  units: (doc: Document) => ArchiveUnit[]
  finalize?: (doc: Document, dual: boolean, bilingual?: BilingualExportOptions) => void
}

export function tags(doc: Document | Element, name: string): Element[] {
  return Array.from(doc.getElementsByTagNameNS('*', name))
}

export function makeElement(el: Element, name: string): Element {
  return el.ownerDocument.createElementNS(el.namespaceURI, el.prefix ? el.prefix + ':' + name : name)
}

export function numericSort(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true })
}

export function ownParagraph(node: Element, target: Element): boolean {
  for (let cur = node.parentElement; cur && cur !== target; cur = cur.parentElement) {
    if (cur.localName === 'p' && cur.namespaceURI === target.namespaceURI) return false
  }
  return true
}
