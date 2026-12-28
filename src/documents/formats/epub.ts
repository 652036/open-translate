import type { Unzipped } from 'fflate'
import { compact } from '../../shared/text-utils'
import type { BilingualExportOptions, EpubStylePreset } from '../model'
import { type ArchiveAdapter, type ArchiveUnit, type XmlParser, makeElement, tags } from './types'

const BLOCK_CONTAINERS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,td,th,figcaption,div'
const BLOCK_BOUNDARY =
  'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,td,th,figcaption,div,ul,ol,dl,section,article,aside,header,footer,main,nav,table,thead,tbody,tfoot,tr,figure,pre,hr,address,form,fieldset,details,summary'
const EXCLUDED_ANCESTORS = 'nav,script,style,pre,code,[translate=no],.notranslate,[hidden]'
const EXCLUDED_INLINE = 'nav,script,style,pre,code,math,rt,rp,rtc,[translate=no],.notranslate,[hidden]'
const RUBY_ANNOTATIONS = new Set(['rt', 'rp', 'rtc'])
const RUBY_CONTAINERS = new Set(['ruby', 'rb'])
const BILINGUAL_CLASS = 'ot-bilingual-translation'
const BILINGUAL_BREAK_CLASS = 'ot-bilingual-break'
const BILINGUAL_STYLE_ATTR = 'data-ot-bilingual'

const EPUB_STYLES: Record<Exclude<EpubStylePreset, 'none'>, string> = {
  subtle:
    '.ot-bilingual-break{display:none;}.ot-bilingual-translation{display:block;margin:0.3em 0 0.25em;opacity:0.82;font-size:0.94em;line-height:1.55;}',
  accent:
    '.ot-bilingual-break{display:none;}.ot-bilingual-translation{display:block;margin:0.35em 0 0.3em;padding-left:0.65em;border-left:2px solid #0d7a68;color:#0d7a68;font-size:0.95em;line-height:1.55;}',
}

function baseUrl(path: string) {
  return (
    'https://book.invalid/' +
    path
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')
  )
}

function isExternalHref(href: string) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href.trim())
}

function resolvePath(href: string, base: string) {
  try {
    const pathname = new URL(href, base).pathname.slice(1)
    try {
      return decodeURIComponent(pathname)
    } catch {
      return pathname
        .split('/')
        .map((segment) => {
          try {
            return decodeURIComponent(segment)
          } catch {
            return segment
          }
        })
        .join('/')
    }
  } catch {
    return href.replace(/^\/+/, '')
  }
}
function chapterPaths(files: Unzipped, parseXml: XmlParser): string[] {
  const container = parseXml(files['META-INF/container.xml'])
  const path = tags(container, 'rootfile')[0]?.getAttribute('full-path')
  if (!path) throw new Error('invalid')
  const packageDoc = parseXml(files[path])
  const base = baseUrl(path)
  const manifest = new Map(
    tags(packageDoc, 'item').map((item) => [item.getAttribute('id'), item.getAttribute('href')]),
  )
  const chapters = new Set<string>()
  for (const ref of tags(packageDoc, 'itemref')) {
    const href = manifest.get(ref.getAttribute('idref'))
    if (!href || isExternalHref(href)) continue
    const name = resolvePath(href, base)
    if (Object.hasOwn(files, name)) chapters.add(name)
  }
  if (files['META-INF/encryption.xml']) {
    const paths = tags(parseXml(files['META-INF/encryption.xml']), 'CipherReference')
      .map((e) => e.getAttribute('URI'))
      .filter((uri): uri is string => !!uri)
      .map((uri) => resolvePath(uri, 'https://book.invalid/'))
    if (paths.some((name) => chapters.has(name))) throw new Error('encrypted')
  }
  if (!chapters.size) throw new Error('invalid')
  return [...chapters]
}

function hasToken(value: string | null, token: string) {
  return Boolean(value && value.trim().split(/\s+/).includes(token))
}

function directChildByLocalName(el: Element, localName: string): Element | undefined {
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && (child as Element).localName === localName) {
      return child as Element
    }
  }
  return undefined
}

function addTitle(
  titles: Map<string, string>,
  href: string | null,
  base: string,
  rawLabel: string | null,
) {
  if (!href || isExternalHref(href)) return
  const cleanHref = href.split('#', 1)[0].trim()
  if (!cleanHref) return
  const label = compact(rawLabel ?? '')
  if (!label) return
  const resolved = resolvePath(cleanHref, base)
  if (resolved && !titles.has(resolved)) titles.set(resolved, label)
}

function chapterTitles(files: Unzipped, parseXml: XmlParser): Map<string, string> {
  const titles = new Map<string, string>()
  try {
    const container = parseXml(files['META-INF/container.xml'])
    const opfPath = tags(container, 'rootfile')[0]?.getAttribute('full-path')
    if (!opfPath || !Object.hasOwn(files, opfPath)) return titles
    const packageDoc = parseXml(files[opfPath])
    const opfBase = baseUrl(opfPath)
    const items = tags(packageDoc, 'item')

    // EPUB 3 Navigation Document (nav.xhtml)
    const navItem = items.find((item) => hasToken(item.getAttribute('properties'), 'nav'))
    const navHref = navItem?.getAttribute('href')
    if (navHref && !isExternalHref(navHref)) {
      const navPath = resolvePath(navHref, opfBase)
      if (Object.hasOwn(files, navPath)) {
        try {
          const navDoc = parseXml(files[navPath])
          const navs = tags(navDoc, 'nav')
          const tocNav =
            navs.find(
              (nav) =>
                hasToken(
                  typeof nav.getAttributeNS === 'function'
                    ? nav.getAttributeNS('http://www.idpf.org/2007/ops', 'type')
                    : null,
                  'toc',
                ) ||
                hasToken(nav.getAttribute('epub:type'), 'toc') ||
                hasToken(nav.getAttribute('type'), 'toc'),
            ) ?? navs[0]
          if (tocNav) {
            const navBase = baseUrl(navPath)
            for (const link of tags(tocNav, 'a')) {
              addTitle(titles, link.getAttribute('href'), navBase, link.textContent)
            }
          }
        } catch {
          // Ignore malformed optional nav.xhtml
        }
      }
    }

    // EPUB 2 NCX (toc.ncx)
    const spineTocId = tags(packageDoc, 'spine')[0]?.getAttribute('toc')
    const ncxItem =
      (spineTocId ? items.find((item) => item.getAttribute('id') === spineTocId) : undefined) ??
      items.find((item) => item.getAttribute('media-type') === 'application/x-dtbncx+xml')
    const ncxHref = ncxItem?.getAttribute('href')
    if (ncxHref && !isExternalHref(ncxHref)) {
      const ncxPath = resolvePath(ncxHref, opfBase)
      if (Object.hasOwn(files, ncxPath)) {
        try {
          const ncxDoc = parseXml(files[ncxPath])
          const ncxBase = baseUrl(ncxPath)
          for (const navPoint of tags(ncxDoc, 'navPoint')) {
            const navLabel = directChildByLocalName(navPoint, 'navLabel')
            const textEl = navLabel ? directChildByLocalName(navLabel, 'text') : undefined
            const contentEl = directChildByLocalName(navPoint, 'content')
            addTitle(
              titles,
              contentEl?.getAttribute('src') ?? null,
              ncxBase,
              textEl?.textContent ?? null,
            )
          }
        } catch {
          // Ignore malformed optional toc.ncx
        }
      }
    }
  } catch {
    return titles
  }
  return titles
}

function collectOwned(el: Element) {
  const textNodes: Node[] = []
  const rubyAnnotations: Element[] = []
  const rubyContainers: Element[] = []
  const state: {
    firstMeaningful: Node | null
    firstOwned: Node | null
    lastMeaningful: Node | null
    lastOwned: Node | null
  } = {
    firstMeaningful: null,
    firstOwned: null,
    lastMeaningful: null,
    lastOwned: null,
  }

  const walk = (node: Node, directChild: Node | null) => {
    for (const child of Array.from(node.childNodes)) {
      const topChild = directChild ?? child
      if (child.nodeType === Node.TEXT_NODE) {
        textNodes.push(child)
        if (!state.firstOwned) state.firstOwned = topChild
        state.lastOwned = topChild
        if (child.textContent?.trim()) {
          if (!state.firstMeaningful) state.firstMeaningful = topChild
          state.lastMeaningful = topChild
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const childEl = child as Element
        const local = childEl.localName.toLowerCase()
        if (childEl.matches(BLOCK_BOUNDARY)) continue
        if (RUBY_ANNOTATIONS.has(local)) {
          rubyAnnotations.push(childEl)
          continue
        }
        if (childEl.matches(EXCLUDED_INLINE)) continue
        if (RUBY_CONTAINERS.has(local)) rubyContainers.push(childEl)
        walk(childEl, topChild)
      }
    }
  }

  walk(el, null)
  const firstAnchor = state.firstMeaningful ?? state.firstOwned ?? el.firstChild
  const anchorChild = state.lastMeaningful ?? state.lastOwned
  const anchor = anchorChild ? anchorChild.nextSibling : null
  return { textNodes, rubyAnnotations, rubyContainers, firstAnchor, anchor }
}

function unwrapElement(el: Element) {
  const parent = el.parentNode
  if (!parent) return
  while (el.firstChild) parent.insertBefore(el.firstChild, el)
  parent.removeChild(el)
}

function activeEpubStyle(bilingual?: BilingualExportOptions): Exclude<EpubStylePreset, 'none'> | null {
  const preset = bilingual?.epubStyle
  return preset === 'subtle' || preset === 'accent' ? preset : null
}

export const epubAdapter: ArchiveAdapter = {
  paths: chapterPaths,
  titles: chapterTitles,
  units(doc: Document): ArchiveUnit[] {
    const candidates = Array.from(doc.querySelectorAll(BLOCK_CONTAINERS)).filter((el) => {
      if (el.closest(EXCLUDED_ANCESTORS)) return false
      if (el.localName.toLowerCase() === 'div' && el.querySelector(BLOCK_BOUNDARY)) return false
      return true
    })

    return candidates.map((el) => {
      const { textNodes, rubyAnnotations, rubyContainers, firstAnchor, anchor } = collectOwned(el)
      return {
        text: textNodes.map((n) => n.textContent ?? '').join(''),
        write(dst: string, dual: boolean, lang: string, bilingual?: BilingualExportOptions) {
          if (!dual) {
            textNodes.forEach((node, index) => {
              node.textContent = index === 0 ? dst : ''
            })
            for (const annotation of rubyAnnotations) annotation.remove()
            for (let i = rubyContainers.length - 1; i >= 0; i--) {
              unwrapElement(rubyContainers[i])
            }
            return
          }
          const span = makeElement(el, 'span')
          const stylePreset = activeEpubStyle(bilingual)
          if (stylePreset) span.setAttribute('class', BILINGUAL_CLASS)
          span.setAttribute('lang', lang)
          span.setAttribute('dir', 'auto')
          span.textContent = dst
          const br = makeElement(el, 'br')
          if (stylePreset) br.setAttribute('class', BILINGUAL_BREAK_CLASS)
          if (bilingual?.order === 'translation-first') {
            el.insertBefore(span, firstAnchor)
            el.insertBefore(br, firstAnchor)
          } else {
            el.insertBefore(br, anchor)
            el.insertBefore(span, anchor)
          }
        },
      }
    })
  },
  finalize(doc: Document, dual: boolean, bilingual?: BilingualExportOptions) {
    if (!dual) return
    const preset = activeEpubStyle(bilingual)
    if (!preset) return
    const root = doc.documentElement
    if (!root) return
    let head = tags(doc, 'head')[0]
    if (!head) {
      head = makeElement(root, 'head')
      root.insertBefore(head, root.firstChild)
    }
    const existing = tags(head, 'style').find((s) => s.getAttribute(BILINGUAL_STYLE_ATTR) === 'true')
    const styleEl = existing ?? makeElement(head, 'style')
    styleEl.setAttribute('type', 'text/css')
    styleEl.setAttribute(BILINGUAL_STYLE_ATTR, 'true')
    styleEl.textContent = EPUB_STYLES[preset]
    if (!existing) head.appendChild(styleEl)
  },
}
