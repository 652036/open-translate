import type { Unzipped } from 'fflate'
import { type ArchiveAdapter, type ArchiveUnit, type XmlParser, makeElement, tags } from './types'

const BLOCK_CONTAINERS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,td,th,figcaption,div'
const BLOCK_BOUNDARY =
  'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,td,th,figcaption,div,ul,ol,dl,section,article,aside,header,footer,main,nav,table,thead,tbody,tfoot,tr,figure,pre,hr,address,form,fieldset,details,summary'
const EXCLUDED_ANCESTORS = 'nav,script,style,pre,code,[translate=no],.notranslate,[hidden]'
const EXCLUDED_INLINE = 'nav,script,style,pre,code,math,rt,rp,rtc,[translate=no],.notranslate,[hidden]'
const RUBY_ANNOTATIONS = new Set(['rt', 'rp', 'rtc'])
const RUBY_CONTAINERS = new Set(['ruby', 'rb'])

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
  const base =
    'https://book.invalid/' +
    path
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')
  const manifest = new Map(
    tags(packageDoc, 'item').map((item) => [item.getAttribute('id'), item.getAttribute('href')]),
  )
  const chapters = new Set<string>()
  for (const ref of tags(packageDoc, 'itemref')) {
    const href = manifest.get(ref.getAttribute('idref'))
    if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href.trim())) continue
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

function collectOwned(el: Element) {
  const textNodes: Node[] = []
  const rubyAnnotations: Element[] = []
  const rubyContainers: Element[] = []
  const state: { lastMeaningful: Node | null; lastOwned: Node | null } = {
    lastMeaningful: null,
    lastOwned: null,
  }

  const walk = (node: Node, directChild: Node | null) => {
    for (const child of Array.from(node.childNodes)) {
      const topChild = directChild ?? child
      if (child.nodeType === Node.TEXT_NODE) {
        textNodes.push(child)
        state.lastOwned = topChild
        if (child.textContent?.trim()) state.lastMeaningful = topChild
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
  const anchorChild = state.lastMeaningful ?? state.lastOwned
  const anchor = anchorChild ? anchorChild.nextSibling : null
  return { textNodes, rubyAnnotations, rubyContainers, anchor }
}

function unwrapElement(el: Element) {
  const parent = el.parentNode
  if (!parent) return
  while (el.firstChild) parent.insertBefore(el.firstChild, el)
  parent.removeChild(el)
}

export const epubAdapter: ArchiveAdapter = {
  paths: chapterPaths,
  units(doc: Document): ArchiveUnit[] {
    const candidates = Array.from(doc.querySelectorAll(BLOCK_CONTAINERS)).filter((el) => {
      if (el.closest(EXCLUDED_ANCESTORS)) return false
      if (el.localName.toLowerCase() === 'div' && el.querySelector(BLOCK_BOUNDARY)) return false
      return true
    })

    return candidates.map((el) => {
      const { textNodes, rubyAnnotations, rubyContainers, anchor } = collectOwned(el)
      return {
        text: textNodes.map((n) => n.textContent ?? '').join(''),
        write(dst: string, dual: boolean, lang: string) {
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
          span.setAttribute('lang', lang)
          span.setAttribute('dir', 'auto')
          span.textContent = dst
          el.insertBefore(makeElement(el, 'br'), anchor)
          el.insertBefore(span, anchor)
        },
      }
    })
  },
}
