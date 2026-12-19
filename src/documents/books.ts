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
    docx: /^word\/(document|footnotes|endnotes|header\d+|footer\d+)\.xml$/,
    pptx: /^ppt\/slides\/slide\d+\.xml$/,
    xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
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
  if (kind === 'xlsx') return [...tags(doc, 'si'), ...tags(doc, 'is')]
  const ns = kind === 'docx' ? 'wordprocessingml' : 'drawingml'
  return tags(doc, 'p').filter((el) => el.namespaceURI?.includes(ns) && !tags(el, 'p').length)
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

function insert(kind: ArchiveKind, el: Element, dst: string, dual: boolean, lang: string) {
  const doc = el.ownerDocument
  const make = (name: string) =>
    doc.createElementNS(el.namespaceURI, el.prefix ? el.prefix + ':' + name : name)
  const original = textNodes(kind, el)
  if (!dual) {
    original.forEach((node, index) => {
      node.textContent = index === 0 ? dst : ''
    })
    return
  }
  if (kind === 'epub') {
    const span = make('span')
    span.setAttribute('lang', lang)
    span.setAttribute('dir', 'auto')
    span.textContent = dst
    el.append(make('br'), span)
  } else if (kind === 'xlsx') {
    const last = original.at(-1)
    if (last) last.textContent += '\n' + dst
  } else {
    const run = make('r'),
      text = make('t')
    if (kind === 'docx') run.append(make('br'))
    text.textContent = dst
    run.append(text)
    if (kind === 'pptx') {
      const end = tags(el, 'endParaRPr')[0] ?? null
      el.insertBefore(make('br'), end)
      el.insertBefore(run, end)
    } else el.append(run)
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
      for (const [path, indexes] of refs) {
        const doc = xml(files[path])
        const items = locations(kind, doc)
        for (const [n, index] of indexes) {
          const text = values[index]
          if (text) insert(kind, items[n], text, mode === 'dual', lang)
        }
        output[path] = strToU8(new XMLSerializer().serializeToString(doc))
      }
      return { mime: media[kind], extension: kind, content: zipSync(output, { level: 4 }) }
    },
  }
}
