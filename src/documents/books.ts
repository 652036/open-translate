import { unzipSync, zipSync, strFromU8, strToU8, type Unzipped, type Zippable } from 'fflate'
import { compact, hasWords } from '../shared/text'
import { type DocumentModel, type Row, checkRows, MAX_ROWS } from './model'

const media = {
  epub: 'application/epub+zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}
export type ArchiveKind = keyof typeof media
function unpack(bytes: Uint8Array) {
  let total = 0,
    count = 0
  const files = unzipSync(bytes, {
    filter(file) {
      const { name, originalSize } = file
      if (
        name.startsWith('/') ||
        name.includes('\\') ||
        name.split('/').some((p) => ['..', '__proto__', 'prototype', 'constructor'].includes(p))
      )
        throw new Error('invalid')
      total += originalSize
      if (++count > 8000 || total > 140 * 1024 * 1024 || originalSize > 40 * 1024 * 1024)
        throw new Error('large')
      return true
    },
  })
  if (Object.keys(files).some((name) => /vbaProject\.bin$/i.test(name))) throw new Error('invalid')
  return files
}
function xml(bytes: Uint8Array) {
  if (!bytes) throw new Error('invalid')
  const raw = strFromU8(bytes)
  if (/<!ENTITY/i.test(raw)) throw new Error('invalid')
  const doc = new DOMParser().parseFromString(raw.replace(/&nbsp;/g, '&#160;'), 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw new Error('invalid')
  return doc
}
function tags(doc: Document | Element, name: string) {
  return Array.from(doc.getElementsByTagNameNS('*', name))
}
function chapterPaths(files: Unzipped) {
  const container = xml(files['META-INF/container.xml'])
  const path = tags(container, 'rootfile')[0]?.getAttribute('full-path')
  if (!path) throw new Error('invalid')
  const packageDoc = xml(files[path])
  const manifest = new Map(
    tags(packageDoc, 'item').map((item) => [item.getAttribute('id'), item.getAttribute('href')]),
  )
  const chapters: string[] = []
  for (const ref of tags(packageDoc, 'itemref')) {
    const href = manifest.get(ref.getAttribute('idref'))
    if (!href || /^(https?:|data:|\/\/)/i.test(href)) continue
    const name = decodeURIComponent(new URL(href, 'https://book.invalid/' + path).pathname.slice(1))
    if (files[name] && !chapters.includes(name)) chapters.push(name)
  }
  if (files['META-INF/encryption.xml']) {
    const paths = tags(xml(files['META-INF/encryption.xml']), 'CipherReference').map((e) =>
      e.getAttribute('URI'),
    )
    if (chapters.some((name) => paths.includes(name))) throw new Error('encrypted')
  }
  if (!chapters.length) throw new Error('invalid')
  return chapters
}
function pathsFor(kind: ArchiveKind, files: Unzipped) {
  if (kind === 'epub') return chapterPaths(files)
  const pattern = {
    docx: /^word\/(?:document|footnotes|endnotes|comments|header\d+|footer\d+|charts\/chart\d+|diagrams\/data\d+)\.xml$/,
    pptx: /^ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+|charts\/chart\d+|diagrams\/data\d+)\.xml$/,
    xlsx: /^xl\/(?:sharedStrings|worksheets\/sheet\d+|charts\/chart\d+|diagrams\/data\d+)\.xml$/,
  }[kind]
  return Object.keys(files)
    .filter((name) => pattern.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}
const paragraphs = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,td,th,figcaption'
function locations(kind: ArchiveKind, doc: Document) {
  if (kind === 'epub') {
    return Array.from(doc.querySelectorAll(paragraphs)).filter(
      (el) =>
        !el.querySelector(paragraphs) &&
        !el.closest('nav,script,style,pre,code,[translate=no],.notranslate,[hidden]'),
    )
  }
  if (kind === 'xlsx') {
    const drawing = tags(doc, 'p').filter(
      (el) => el.namespaceURI?.includes('drawingml') && !tags(el, 'p').length,
    )
    return [...tags(doc, 'si'), ...tags(doc, 'is'), ...drawing]
  }
  const match = (uri: string | null) =>
    kind === 'docx'
      ? !!uri && (uri.includes('wordprocessingml') || uri.includes('drawingml'))
      : !!uri && uri.includes('drawingml')
  return tags(doc, 'p').filter((el) => match(el.namespaceURI) && !tags(el, 'p').length)
}
function textNodes(kind: ArchiveKind, el: Element) {
  if (kind !== 'epub') return tags(el, 't').filter((n) => n.namespaceURI === el.namespaceURI)
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const nodes: Node[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('script,style,code,math,[translate=no],.notranslate,[hidden]'))
      nodes.push(node)
  }
  return nodes
}
function directChild(el: Element, localName: string) {
  for (const child of Array.from(el.children)) {
    if (child.localName === localName && child.namespaceURI === el.namespaceURI) return child
  }
  return null
}
function dominantRunProps(el: Element): Element | null {
  const runs = tags(el, 'r').filter((r) => r.namespaceURI === el.namespaceURI)
  if (!runs.length) return null
  const serializer = new XMLSerializer()
  const counts = new Map<string, { weight: number; node: Element | null }>()
  for (const run of runs) {
    const text = tags(run, 't')
      .filter((t) => t.namespaceURI === run.namespaceURI)
      .map((t) => t.textContent ?? '')
      .join('')
    const weight = text.replace(/\s+/g, '').length || text.length
    if (!weight) continue
    const rPr = directChild(run, 'rPr')
    const key = rPr ? serializer.serializeToString(rPr) : ''
    const entry = counts.get(key)
    if (entry) entry.weight += weight
    else counts.set(key, { weight, node: rPr })
  }
  let best: { weight: number; node: Element | null } | null = null
  for (const entry of counts.values()) {
    if (!best || entry.weight > best.weight) best = entry
  }
  return best?.node ?? null
}
function applyRunProps(run: Element | null, rPr: Element | null) {
  if (!run || run.localName !== 'r') return
  const existing = directChild(run, 'rPr')
  if (existing) existing.remove()
  if (rPr) run.insertBefore(rPr.cloneNode(true), run.firstChild)
}

function insert(kind: ArchiveKind, el: Element, dst: string, dual: boolean, lang: string) {
  const doc = el.ownerDocument
  const make = (name: string) =>
    doc.createElementNS(el.namespaceURI, el.prefix ? el.prefix + ':' + name : name)
  const original = textNodes(kind, el)
  const isSpreadsheetText = kind === 'xlsx' && (el.localName === 'si' || el.localName === 'is')
  const isDrawing = !!el.namespaceURI?.includes('drawingml')
  const rPr = kind === 'epub' ? null : dominantRunProps(el)

  if (isSpreadsheetText) {
    const runs = Array.from(el.children).filter(
      (c) => c.localName === 'r' && c.namespaceURI === el.namespaceURI,
    )
    if (runs.length) {
      if (!dual) {
        const keep = runs[0]
        for (const extra of runs.slice(1)) extra.remove()
        applyRunProps(keep, rPr)
        const tNodes = tags(keep, 't').filter((t) => t.namespaceURI === el.namespaceURI)
        const target = tNodes[0] ?? make('t')
        if (!tNodes.length) keep.append(target)
        for (const extra of tNodes.slice(1)) extra.remove()
        if (/^\s|\s$/.test(dst)) target.setAttribute('xml:space', 'preserve')
        target.textContent = dst
        return
      }
      const run = make('r')
      if (rPr) run.append(rPr.cloneNode(true))
      const text = make('t')
      text.setAttribute('xml:space', 'preserve')
      text.textContent = '\n' + dst
      run.append(text)
      const phonetic = Array.from(el.children).find(
        (c) =>
          c.namespaceURI === el.namespaceURI && (c.localName === 'rPh' || c.localName === 'phoneticPr'),
      )
      el.insertBefore(run, phonetic ?? null)
      return
    }
    if (!dual) {
      original.forEach((node, index) => {
        if (index === 0) {
          if (node instanceof Element && /^\s|\s$/.test(dst)) node.setAttribute('xml:space', 'preserve')
          node.textContent = dst
        } else {
          node.textContent = ''
        }
      })
      return
    }
    const last = original.at(-1)
    if (last) {
      last.textContent = (last.textContent ?? '') + '\n' + dst
      if (last instanceof Element && /^\s|\s$/.test(last.textContent))
        last.setAttribute('xml:space', 'preserve')
    }
    return
  }

  if (!dual) {
    original.forEach((node, index) => {
      node.textContent = index === 0 ? dst : ''
    })
    if (kind !== 'epub' && original[0] instanceof Element) {
      const parentRun = original[0].parentElement
      if (parentRun && parentRun.namespaceURI === el.namespaceURI) applyRunProps(parentRun, rPr)
    }
    return
  }
  if (kind === 'epub') {
    const span = make('span')
    span.setAttribute('lang', lang)
    span.setAttribute('dir', 'auto')
    span.textContent = dst
    el.append(make('br'), span)
  } else if (isDrawing) {
    const br = make('br')
    if (rPr) br.append(rPr.cloneNode(true))
    const run = make('r'),
      text = make('t')
    if (rPr) run.append(rPr.cloneNode(true))
    text.textContent = dst
    run.append(text)
    const end = tags(el, 'endParaRPr')[0] ?? null
    el.insertBefore(br, end)
    el.insertBefore(run, end)
  } else {
    const run = make('r'),
      text = make('t')
    if (rPr) run.append(rPr.cloneNode(true))
    run.append(make('br'))
    if (/^\s|\s$/.test(dst)) text.setAttribute('xml:space', 'preserve')
    text.textContent = dst
    run.append(text)
    el.append(run)
  }
}

function enableXlsxWrapText(
  files: Unzipped,
  output: Zippable,
  modifiedShared: Set<number>,
  sheetDocs: Map<string, { doc: Document; wrappedCells: Set<Element> }>,
) {
  const stylesBytes = files['xl/styles.xml']
  if (!stylesBytes) return
  const stylesDoc = xml(stylesBytes)
  const cellXfs = tags(stylesDoc, 'cellXfs')[0]
  if (!cellXfs) return
  const xfs = Array.from(cellXfs.children).filter(
    (c) => c.localName === 'xf' && c.namespaceURI === cellXfs.namespaceURI,
  )
  if (!xfs.length) return

  const wrapCache = new Map<number, number>()
  let stylesDirty = false
  const wrappedStyleIndex = (baseIndex: number) => {
    const cached = wrapCache.get(baseIndex)
    if (cached !== undefined) return cached
    const sourceXf = xfs[baseIndex] ?? xfs[0]
    const existingAlign = directChild(sourceXf, 'alignment')
    const alreadyWrapped =
      existingAlign?.getAttribute('wrapText') === '1' ||
      existingAlign?.getAttribute('wrapText') === 'true'
    if (alreadyWrapped) {
      wrapCache.set(baseIndex, baseIndex)
      return baseIndex
    }
    const clone = sourceXf.cloneNode(true) as Element
    clone.setAttribute('applyAlignment', '1')
    let align = directChild(clone, 'alignment')
    if (!align) {
      align = stylesDoc.createElementNS(
        cellXfs.namespaceURI,
        cellXfs.prefix ? cellXfs.prefix + ':alignment' : 'alignment',
      )
      clone.append(align)
    }
    align.setAttribute('wrapText', '1')
    cellXfs.append(clone)
    xfs.push(clone)
    const nextIndex = xfs.length - 1
    cellXfs.setAttribute('count', String(xfs.length))
    wrapCache.set(baseIndex, nextIndex)
    stylesDirty = true
    return nextIndex
  }

  const sheetPaths = Object.keys(files).filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
  for (const sheetPath of sheetPaths) {
    const tracked = sheetDocs.get(sheetPath)
    if (!tracked && !modifiedShared.size) continue
    const doc = tracked?.doc ?? xml(files[sheetPath])
    const targets = new Set<Element>(tracked?.wrappedCells ?? [])
    if (modifiedShared.size) {
      for (const cell of tags(doc, 'c')) {
        if (cell.getAttribute('t') !== 's') continue
        const v = directChild(cell, 'v')
        if (!v) continue
        const idx = Number(v.textContent?.trim())
        if (Number.isInteger(idx) && modifiedShared.has(idx)) targets.add(cell)
      }
    }
    if (!targets.size) continue
    for (const cell of targets) {
      const current = Number(cell.getAttribute('s') ?? '0')
      const base = Number.isInteger(current) && current >= 0 ? current : 0
      cell.setAttribute('s', String(wrappedStyleIndex(base)))
    }
    output[sheetPath] = strToU8(new XMLSerializer().serializeToString(doc))
  }
  if (stylesDirty) {
    output['xl/styles.xml'] = strToU8(new XMLSerializer().serializeToString(stylesDoc))
  }
}

export function bookDocument(bytes: Uint8Array, kind: ArchiveKind): DocumentModel {
  const files = unpack(bytes)
  const paths = pathsFor(kind, files)
  const rows: Row[] = []
  const refs = new Map<string, Map<number, number>>()
  for (const [index, path] of paths.entries()) {
    const doc = xml(files[path])
    const at = new Map<number, number>()
    for (const [n, el] of locations(kind, doc).entries()) {
      const source = compact(
        textNodes(kind, el)
          .map((t) => t.textContent)
          .join(''),
      )
      if (!hasWords(source)) continue
      at.set(n, rows.push({ source, section: index + 1 }) - 1)
      if (rows.length > MAX_ROWS) throw new Error('large')
    }
    if (at.size) refs.set(path, at)
  }
  checkRows(rows)
  return {
    rows,
    serialize(values, mode, lang) {
      const output: Zippable = Object.create(null)
      if (kind === 'epub') output.mimetype = [strToU8(media.epub), { level: 0 }]
      Object.keys(files).forEach((name) => {
        if (name !== 'mimetype') output[name] = files[name]
      })
      const dual = mode === 'dual'
      const modifiedShared = new Set<number>()
      const sheetDocs = new Map<string, { doc: Document; wrappedCells: Set<Element> }>()
      for (const [path, indexes] of refs) {
        const doc = xml(files[path])
        const items = locations(kind, doc)
        const wrappedCells = new Set<Element>()
        for (const [n, index] of indexes) {
          const text = values[index]
          if (!text) continue
          const target = items[n]
          insert(kind, target, text, dual, lang)
          if (kind === 'xlsx' && dual) {
            if (path === 'xl/sharedStrings.xml' && target.localName === 'si') {
              modifiedShared.add(n)
            } else if (target.localName === 'is' && target.parentElement?.localName === 'c') {
              wrappedCells.add(target.parentElement)
            }
          }
        }
        output[path] = strToU8(new XMLSerializer().serializeToString(doc))
        if (kind === 'xlsx' && dual && wrappedCells.size) {
          sheetDocs.set(path, { doc, wrappedCells })
        }
      }
      if (kind === 'xlsx' && dual && (modifiedShared.size || sheetDocs.size)) {
        enableXlsxWrapText(files, output, modifiedShared, sheetDocs)
      }
      return { mime: media[kind], extension: kind, content: zipSync(output, { level: 4 }) }
    },
  }
}
