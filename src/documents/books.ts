import { unzipSync, zipSync, strFromU8, strToU8, type Unzipped, type Zippable } from 'fflate'
import { compact, hasWords, marker } from '../shared/text'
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
const XML_NS = 'http://www.w3.org/XML/1998/namespace'
const MAX_INLINE_MARKERS = 40
const epubSkipped = new Set(['script', 'style'])
const epubOpaque = new Set(['code', 'math', 'kbd', 'samp'])
const epubPaired = new Set(['a', 'em', 'i', 'strong', 'b', 'sup', 'sub'])

type InlineToken =
  | { kind: 'open'; closeId: number; el?: Element; rPr?: Element | null; hyperlink?: Element }
  | { kind: 'close'; openId: number }
  | { kind: 'opaque'; el: Element; display: string }
  | { kind: 'break'; el: Element; display: '\n' | '\t' }
  | { kind: 'literal'; value: string }

type DisplaySpec = { kind: 'open' | 'close' | 'opaque' | 'break' | 'literal'; text: string }

type TokenizedParagraph = {
  source: string
  tokens: InlineToken[]
  dominantRPr: Element | null
  display?: (text: string) => string
}

type RunPiece = { kind: 'text'; value: string } | { kind: 'break'; el: Element; display: '\n' | '\t' }

type LogicalRun = {
  rPr: Element | null
  rPrKey: string
  hasLink: boolean
  pieces: RunPiece[]
}

type DocxItem = { kind: 'run'; run: LogicalRun } | { kind: 'hyperlink'; el: Element; runs: LogicalRun[] }

type PptxItem =
  | { kind: 'run'; run: LogicalRun }
  | { kind: 'break'; el: Element; display: '\n' | '\t' }
  | { kind: 'opaque'; el: Element }

function localName(el: Element) {
  return (el.localName || el.nodeName.replace(/^[^:]+:/, '')).toLowerCase()
}

function isElement(node: Node): node is Element {
  return node.nodeType === 1
}

function directChildren(el: Element) {
  const out: Element[] = []
  for (let child = el.firstChild; child; child = child.nextSibling) {
    if (isElement(child)) out.push(child)
  }
  return out
}

function firstChildTag(el: Element, name: string, ns?: string | null) {
  for (let child = el.firstChild; child; child = child.nextSibling) {
    if (isElement(child) && localName(child) === name && (!ns || child.namespaceURI === ns)) {
      return child
    }
  }
  return null
}

function hasClass(el: Element, name: string) {
  const value = el.getAttribute('class')
  return !!value && value.trim().split(/\s+/).includes(name)
}

function isEpubSkipped(el: Element) {
  return epubSkipped.has(localName(el)) || el.hasAttribute('hidden')
}

function isEpubOpaque(el: Element) {
  return (
    epubOpaque.has(localName(el)) || el.getAttribute('translate') === 'no' || hasClass(el, 'notranslate')
  )
}

function isEpubPaired(el: Element) {
  const name = localName(el)
  return epubPaired.has(name) || (name === 'span' && el.attributes.length > 0)
}

function xmlKey(el: Element | null) {
  return el ? new XMLSerializer().serializeToString(el) : ''
}

function setXmlSpace(el: Element, text: string) {
  if (/^\s|\s$|\s{2,}/.test(text)) {
    el.setAttributeNS(XML_NS, 'xml:space', 'preserve')
  }
}

function makeElement(el: Element, name: string) {
  const doc = el.ownerDocument
  return doc.createElementNS(el.namespaceURI, el.prefix ? el.prefix + ':' + name : name)
}

function createDisplay(tokens: InlineToken[]): ((text: string) => string) | undefined {
  if (!tokens.length) return undefined
  const specs: DisplaySpec[] = tokens.map((token) => {
    if (token.kind === 'open' || token.kind === 'close') return { kind: token.kind, text: '' }
    if (token.kind === 'opaque') return { kind: 'opaque', text: token.display }
    if (token.kind === 'break') return { kind: 'break', text: token.display }
    return { kind: 'literal', text: token.value }
  })
  return (text: string) => {
    if (!text) return ''
    return text
      .replace(marker, (_, id: string) => specs[Number(id)]?.text ?? '')
      .replace(/ ?\n ?/g, '\n')
      .replace(/ ?\t ?/g, '\t')
  }
}

function plainFallbackText(kind: ArchiveKind, el: Element): string {
  if (kind === 'epub') {
    const walk = (node: Node): string => {
      if (node.nodeType === 3) return node.textContent ?? ''
      if (!isElement(node) || isEpubSkipped(node)) return ''
      if (localName(node) === 'br') return ' '
      if (isEpubOpaque(node)) return node.textContent ?? ''
      let out = ''
      for (let child = node.firstChild; child; child = child.nextSibling) out += walk(child)
      return out
    }
    return compact(walk(el))
  }
  const ns = el.namespaceURI
  const walk = (node: Node): string => {
    if (!isElement(node)) return ''
    const name = localName(node)
    if (node.namespaceURI === ns) {
      if (name === 'ppr' || name === 'rpr' || name === 'endpararpr') return ''
      if (name === 't') return node.textContent ?? ''
      if (name === 'br' || name === 'cr' || name === 'tab') return ' '
    }
    let out = ''
    for (let child = node.firstChild; child; child = child.nextSibling) out += walk(child)
    return out
  }
  return compact(walk(el))
}

function mergeRuns(runs: LogicalRun[]): LogicalRun[] {
  const merged: LogicalRun[] = []
  for (const run of runs) {
    const prev = merged.at(-1)
    if (prev && prev.rPrKey === run.rPrKey) {
      prev.pieces.push(...run.pieces)
    } else {
      merged.push({ ...run, pieces: run.pieces.slice() })
    }
  }
  return merged
}

function runWeight(run: LogicalRun) {
  let weight = 0
  for (const piece of run.pieces) {
    if (piece.kind === 'text') weight += piece.value.replace(/\s+/gu, '').length
  }
  return weight
}

function chooseDominant(runs: LogicalRun[], avoidLinks = false) {
  const candidates =
    avoidLinks && runs.some((r) => !r.hasLink && runWeight(r) > 0)
      ? runs.filter((r) => !r.hasLink)
      : runs
  const weights = new Map<string, { weight: number; rPr: Element | null }>()
  for (const run of candidates) {
    const w = runWeight(run)
    if (!w) continue
    const entry = weights.get(run.rPrKey)
    if (entry) entry.weight += w
    else weights.set(run.rPrKey, { weight: w, rPr: run.rPr })
  }
  let bestKey = ''
  let bestWeight = -1
  let bestRPr: Element | null = null
  for (const [key, entry] of weights) {
    if (entry.weight > bestWeight || (entry.weight === bestWeight && key === '')) {
      bestKey = key
      bestWeight = entry.weight
      bestRPr = entry.rPr
    }
  }
  return { key: bestKey, rPr: bestRPr }
}

function collectDocxRun(el: Element, ns: string | null): LogicalRun | null {
  const rPr = firstChildTag(el, 'rpr', ns)
  const pieces: RunPiece[] = []
  for (const child of directChildren(el)) {
    if (child.namespaceURI !== ns) continue
    const name = localName(child)
    if (name === 't') {
      const value = child.textContent ?? ''
      if (value) pieces.push({ kind: 'text', value })
    } else if (name === 'br' || name === 'cr') {
      pieces.push({ kind: 'break', el: child, display: '\n' })
    } else if (name === 'tab') {
      pieces.push({ kind: 'break', el: child, display: '\t' })
    }
  }
  if (!pieces.length) return null
  return { rPr, rPrKey: xmlKey(rPr), hasLink: false, pieces }
}

function collectPptxRun(el: Element, ns: string | null): LogicalRun | null {
  const rPr = firstChildTag(el, 'rpr', ns)
  const pieces: RunPiece[] = []
  for (const child of directChildren(el)) {
    if (child.namespaceURI !== ns) continue
    const name = localName(child)
    if (name === 't') {
      const value = child.textContent ?? ''
      if (value) pieces.push({ kind: 'text', value })
    } else if (name === 'br') {
      pieces.push({ kind: 'break', el: child, display: '\n' })
    } else if (name === 'tab') {
      pieces.push({ kind: 'break', el: child, display: '\t' })
    }
  }
  if (!pieces.length) return null
  const hasLink = !!rPr && tags(rPr, 'hlinkClick').length > 0
  return { rPr, rPrKey: xmlKey(rPr), hasLink, pieces }
}

function wrapTrimmed(
  inner: string,
  emitOpen: () => string,
  emitClose: () => string,
  hasStructuredContent: boolean,
) {
  if (!inner.trim() && !hasStructuredContent) return inner
  const lead = inner.match(/^\s*/)?.[0] ?? ''
  const trail = inner.match(/\s*$/)?.[0] ?? ''
  const core = inner.slice(lead.length, inner.length - trail.length)
  if (!core) return inner
  return lead + emitOpen() + core + emitClose() + trail
}

function tokenizeEpub(el: Element): TokenizedParagraph {
  const tokens: InlineToken[] = []
  const push = (token: InlineToken) => `⟦${tokens.push(token) - 1}⟧`
  const escapeLiterals = (value: string) =>
    value.replace(marker, (m) => push({ kind: 'literal', value: m }))

  const walk = (node: Node): string => {
    if (node.nodeType === 3) return escapeLiterals(node.textContent ?? '')
    if (!isElement(node) || isEpubSkipped(node)) return ''
    const name = localName(node)
    if (name === 'br') return ' ' + push({ kind: 'break', el: node, display: '\n' }) + ' '
    if (isEpubOpaque(node)) {
      return push({ kind: 'opaque', el: node, display: node.textContent ?? '' })
    }
    if (isEpubPaired(node)) {
      const startLen = tokens.length
      let openId = -1
      let inner = ''
      const children = Array.from(node.childNodes)
      // Reserve open slot after checking if content is non-empty, or allocate and rollback if empty.
      openId = tokens.push({ kind: 'open', closeId: -1, el: node }) - 1
      for (const child of children) inner += walk(child)
      const hasNestedTokens = tokens.length > startLen + 1
      const lead = inner.match(/^\s*/)?.[0] ?? ''
      const trail = inner.match(/\s*$/)?.[0] ?? ''
      const core = inner.slice(lead.length, inner.length - trail.length)
      if (!core && !hasNestedTokens) {
        tokens.length = startLen
        return inner
      }
      const closeId = tokens.push({ kind: 'close', openId }) - 1
      ;(tokens[openId] as Extract<InlineToken, { kind: 'open' }>).closeId = closeId
      return `${lead}⟦${openId}⟧${core}⟦${closeId}⟧${trail}`
    }
    let out = ''
    for (let child = node.firstChild; child; child = child.nextSibling) out += walk(child)
    return out
  }

  let raw = ''
  for (let child = el.firstChild; child; child = child.nextSibling) raw += walk(child)
  if (tokens.length > MAX_INLINE_MARKERS) {
    return { source: plainFallbackText('epub', el), tokens: [], dominantRPr: null }
  }
  return {
    source: compact(raw),
    tokens,
    dominantRPr: null,
    display: createDisplay(tokens),
  }
}

function emitPieces(pieces: RunPiece[], tokens: InlineToken[]) {
  const push = (token: InlineToken) => `⟦${tokens.push(token) - 1}⟧`
  let out = ''
  let hasBreak = false
  for (const piece of pieces) {
    if (piece.kind === 'text') {
      out += piece.value.replace(marker, (m) => push({ kind: 'literal', value: m }))
    } else {
      hasBreak = true
      out += ' ' + push({ kind: 'break', el: piece.el, display: piece.display }) + ' '
    }
  }
  return { text: out, hasBreak }
}

function emitRunWithStyle(
  run: LogicalRun,
  baseKey: string,
  tokens: InlineToken[],
  hasText: boolean,
): string {
  if (run.rPrKey === baseKey || !hasText) {
    return emitPieces(run.pieces, tokens).text
  }
  const startLen = tokens.length
  const openId = tokens.push({ kind: 'open', closeId: -1, rPr: run.rPr }) - 1
  const { text, hasBreak } = emitPieces(run.pieces, tokens)
  const wrapped = wrapTrimmed(
    text,
    () => `⟦${openId}⟧`,
    () => {
      const closeId = tokens.push({ kind: 'close', openId }) - 1
      ;(tokens[openId] as Extract<InlineToken, { kind: 'open' }>).closeId = closeId
      return `⟦${closeId}⟧`
    },
    hasBreak,
  )
  if (tokens.length === startLen + 1) {
    tokens.length = startLen
  }
  return wrapped
}

function tokenizeDocx(el: Element): TokenizedParagraph {
  const ns = el.namespaceURI
  const items: DocxItem[] = []
  const directRuns: LogicalRun[] = []
  const allRuns: LogicalRun[] = []

  for (const child of directChildren(el)) {
    if (child.namespaceURI !== ns) continue
    const name = localName(child)
    if (name === 'r') {
      const run = collectDocxRun(child, ns)
      if (!run) continue
      directRuns.push(run)
      allRuns.push(run)
      const prev = items.at(-1)
      if (prev && prev.kind === 'run' && prev.run.rPrKey === run.rPrKey) {
        prev.run.pieces.push(...run.pieces)
      } else {
        items.push({ kind: 'run', run: { ...run, pieces: run.pieces.slice() } })
      }
    } else if (name === 'hyperlink') {
      const rawRuns: LogicalRun[] = []
      for (const hChild of directChildren(child)) {
        if (hChild.namespaceURI === ns && localName(hChild) === 'r') {
          const run = collectDocxRun(hChild, ns)
          if (run) rawRuns.push(run)
        }
      }
      const merged = mergeRuns(rawRuns)
      if (!merged.length) continue
      allRuns.push(...merged)
      items.push({ kind: 'hyperlink', el: child, runs: merged })
    }
  }

  const dominant = chooseDominant(directRuns.length ? directRuns : allRuns)
  const tokens: InlineToken[] = []
  let raw = ''

  for (const item of items) {
    if (item.kind === 'run') {
      raw += emitRunWithStyle(item.run, dominant.key, tokens, runWeight(item.run) > 0)
    } else {
      const linkDom = chooseDominant(item.runs)
      const startLen = tokens.length
      const openId =
        tokens.push({
          kind: 'open',
          closeId: -1,
          hyperlink: item.el,
          rPr: linkDom.rPr,
        }) - 1
      let inner = ''
      let hasBreak = false
      for (const run of item.runs) {
        if (run.pieces.some((p) => p.kind === 'break')) hasBreak = true
        inner += emitRunWithStyle(run, linkDom.key, tokens, runWeight(run) > 0)
      }
      const wrapped = wrapTrimmed(
        inner,
        () => `⟦${openId}⟧`,
        () => {
          const closeId = tokens.push({ kind: 'close', openId }) - 1
          ;(tokens[openId] as Extract<InlineToken, { kind: 'open' }>).closeId = closeId
          return `⟦${closeId}⟧`
        },
        hasBreak,
      )
      if (tokens.length === startLen + 1) {
        tokens.length = startLen
      }
      raw += wrapped
    }
  }

  if (tokens.length > MAX_INLINE_MARKERS) {
    return {
      source: plainFallbackText('docx', el),
      tokens: [],
      dominantRPr: dominant.rPr,
    }
  }
  return {
    source: compact(raw),
    tokens,
    dominantRPr: dominant.rPr,
    display: createDisplay(tokens),
  }
}

function tokenizePptx(el: Element): TokenizedParagraph {
  const ns = el.namespaceURI
  const items: PptxItem[] = []
  const allRuns: LogicalRun[] = []

  for (const child of directChildren(el)) {
    if (child.namespaceURI !== ns) continue
    const name = localName(child)
    if (name === 'r') {
      const run = collectPptxRun(child, ns)
      if (!run) continue
      allRuns.push(run)
      const prev = items.at(-1)
      if (prev && prev.kind === 'run' && prev.run.rPrKey === run.rPrKey) {
        prev.run.pieces.push(...run.pieces)
      } else {
        items.push({ kind: 'run', run: { ...run, pieces: run.pieces.slice() } })
      }
    } else if (name === 'br') {
      items.push({ kind: 'break', el: child, display: '\n' })
    } else if (name === 'tab') {
      items.push({ kind: 'break', el: child, display: '\t' })
    } else if (name === 'fld') {
      items.push({ kind: 'opaque', el: child })
    }
  }

  const dominant = chooseDominant(allRuns, true)
  const tokens: InlineToken[] = []
  const push = (token: InlineToken) => `⟦${tokens.push(token) - 1}⟧`
  let raw = ''

  for (const item of items) {
    if (item.kind === 'run') {
      raw += emitRunWithStyle(item.run, dominant.key, tokens, runWeight(item.run) > 0)
    } else if (item.kind === 'break') {
      raw += ' ' + push({ kind: 'break', el: item.el, display: item.display }) + ' '
    } else {
      raw += push({ kind: 'opaque', el: item.el, display: item.el.textContent ?? '' })
    }
  }

  if (tokens.length > MAX_INLINE_MARKERS) {
    return {
      source: plainFallbackText('pptx', el),
      tokens: [],
      dominantRPr: dominant.rPr,
    }
  }
  return {
    source: compact(raw),
    tokens,
    dominantRPr: dominant.rPr,
    display: createDisplay(tokens),
  }
}

function tokenizeParagraph(kind: ArchiveKind, el: Element): TokenizedParagraph {
  if (kind === 'epub') return tokenizeEpub(el)
  if (kind === 'docx') return tokenizeDocx(el)
  return tokenizePptx(el)
}

function validMarkers(dst: string, tokens: InlineToken[]) {
  if (!tokens.length) return !marker.test(dst)
  marker.lastIndex = 0
  const seen = new Set<number>()
  const stack: number[] = []
  for (const match of dst.matchAll(marker)) {
    const id = Number(match[1])
    if (id < 0 || id >= tokens.length || seen.has(id)) return false
    seen.add(id)
    const token = tokens[id]
    if (token.kind === 'open') {
      stack.push(token.closeId)
    } else if (token.kind === 'close') {
      if (stack.pop() !== id) return false
    }
  }
  return seen.size === tokens.length && stack.length === 0
}

type DstPart = { kind: 'text'; value: string } | { kind: 'token'; token: InlineToken }

function parseDstParts(dst: string, tokens: InlineToken[]): DstPart[] {
  const parts: DstPart[] = []
  let cursor = 0
  for (const match of dst.matchAll(marker)) {
    const index = match.index!
    if (index > cursor) parts.push({ kind: 'text', value: dst.slice(cursor, index) })
    parts.push({ kind: 'token', token: tokens[Number(match[1])] })
    cursor = index + match[0].length
  }
  if (cursor < dst.length) parts.push({ kind: 'text', value: dst.slice(cursor) })
  // Strip single synthetic space adjacent to break/tab tokens.
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.kind !== 'text') continue
    let value = part.value
    const prev = parts[i - 1]
    const next = parts[i + 1]
    if (prev?.kind === 'token' && prev.token.kind === 'break' && value.startsWith(' ')) {
      value = value.slice(1)
    }
    if (next?.kind === 'token' && next.token.kind === 'break' && value.endsWith(' ')) {
      value = value.slice(0, -1)
    }
    part.value = value
  }
  return parts
}

function rebuildEpubNodes(el: Element, dst: string, parsed: TokenizedParagraph): Node[] {
  const doc = el.ownerDocument
  if (!validMarkers(dst, parsed.tokens)) {
    const clean = (parsed.display ? parsed.display(dst) : dst).replace(marker, '')
    const lines = clean.split('\n')
    const out: Node[] = []
    lines.forEach((line, i) => {
      if (i) out.push(makeElement(el, 'br'))
      if (line) out.push(doc.createTextNode(line))
    })
    return out
  }
  const root: Node[] = []
  const stack: Element[] = []
  const append = (node: Node) => {
    const parent = stack.at(-1)
    if (parent) parent.appendChild(node)
    else root.push(node)
  }
  for (const part of parseDstParts(dst, parsed.tokens)) {
    if (part.kind === 'text') {
      if (part.value) append(doc.createTextNode(part.value))
      continue
    }
    const { token } = part
    if (token.kind === 'open' && token.el) {
      const clone = token.el.cloneNode(false) as Element
      append(clone)
      stack.push(clone)
    } else if (token.kind === 'close') {
      stack.pop()
    } else if (token.kind === 'opaque' || token.kind === 'break') {
      append(token.el.cloneNode(true))
    } else if (token.kind === 'literal') {
      append(doc.createTextNode(token.value))
    }
  }
  return root
}

function makeDocxRun(el: Element, rPr: Element | null, child: Node) {
  const run = makeElement(el, 'r')
  if (rPr) run.appendChild(rPr.cloneNode(true))
  run.appendChild(child)
  return run
}

function makeDocxTextNode(el: Element, value: string) {
  const t = makeElement(el, 't')
  setXmlSpace(t, value)
  t.textContent = value
  return t
}

function rebuildDocxNodes(el: Element, dst: string, parsed: TokenizedParagraph): Node[] {
  if (!validMarkers(dst, parsed.tokens)) {
    const clean = (parsed.display ? parsed.display(dst) : dst).replace(marker, '')
    const out: Node[] = []
    const lines = clean.split('\n')
    lines.forEach((line, i) => {
      if (i) out.push(makeDocxRun(el, parsed.dominantRPr, makeElement(el, 'br')))
      if (line) out.push(makeDocxRun(el, parsed.dominantRPr, makeDocxTextNode(el, line)))
    })
    return out
  }
  const out: Node[] = []
  let currentHyperlink: Element | null = null
  const rPrStack: Array<Element | null> = [parsed.dominantRPr]
  const hyperlinkStack: boolean[] = []

  const appendNode = (node: Node) => {
    if (currentHyperlink) currentHyperlink.appendChild(node)
    else out.push(node)
  }

  for (const part of parseDstParts(dst, parsed.tokens)) {
    const activeRPr = rPrStack.at(-1) ?? null
    if (part.kind === 'text') {
      if (part.value) appendNode(makeDocxRun(el, activeRPr, makeDocxTextNode(el, part.value)))
      continue
    }
    const { token } = part
    if (token.kind === 'open') {
      if (token.hyperlink) {
        const link = token.hyperlink.cloneNode(false) as Element
        out.push(link)
        currentHyperlink = link
        rPrStack.push(token.rPr ?? null)
        hyperlinkStack.push(true)
      } else {
        rPrStack.push(token.rPr ?? null)
        hyperlinkStack.push(false)
      }
    } else if (token.kind === 'close') {
      if (rPrStack.length > 1) rPrStack.pop()
      if (hyperlinkStack.pop()) currentHyperlink = null
    } else if (token.kind === 'break') {
      appendNode(makeDocxRun(el, activeRPr, token.el.cloneNode(true)))
    } else if (token.kind === 'literal') {
      appendNode(makeDocxRun(el, activeRPr, makeDocxTextNode(el, token.value)))
    }
  }
  return out
}

function makePptxRun(el: Element, rPr: Element | null, value: string) {
  const run = makeElement(el, 'r')
  if (rPr) run.appendChild(rPr.cloneNode(true))
  const t = makeElement(el, 't')
  t.textContent = value
  run.appendChild(t)
  return run
}

function rebuildPptxNodes(el: Element, dst: string, parsed: TokenizedParagraph): Node[] {
  if (!validMarkers(dst, parsed.tokens)) {
    const clean = (parsed.display ? parsed.display(dst) : dst).replace(marker, '')
    const out: Node[] = []
    const lines = clean.split('\n')
    lines.forEach((line, i) => {
      if (i) out.push(makeElement(el, 'br'))
      if (line) out.push(makePptxRun(el, parsed.dominantRPr, line))
    })
    return out
  }
  const out: Node[] = []
  const rPrStack: Array<Element | null> = [parsed.dominantRPr]

  for (const part of parseDstParts(dst, parsed.tokens)) {
    const activeRPr = rPrStack.at(-1) ?? null
    if (part.kind === 'text') {
      if (part.value) out.push(makePptxRun(el, activeRPr, part.value))
      continue
    }
    const { token } = part
    if (token.kind === 'open') {
      rPrStack.push(token.rPr ?? null)
    } else if (token.kind === 'close') {
      if (rPrStack.length > 1) rPrStack.pop()
    } else if (token.kind === 'break' || token.kind === 'opaque') {
      out.push(token.el.cloneNode(true))
    } else if (token.kind === 'literal') {
      out.push(makePptxRun(el, activeRPr, token.value))
    }
  }
  return out
}

function xlsxTextNodes(el: Element) {
  return tags(el, 't').filter((n) => n.namespaceURI === el.namespaceURI)
}

function insert(kind: ArchiveKind, el: Element, dst: string, dual: boolean, lang: string) {
  if (kind === 'xlsx') {
    const original = xlsxTextNodes(el)
    if (!dual) {
      original.forEach((node, index) => {
        node.textContent = index === 0 ? dst : ''
      })
      return
    }
    const last = original.at(-1)
    if (last) last.textContent += '\n' + dst
    return
  }

  const parsed = tokenizeParagraph(kind, el)
  if (kind === 'epub') {
    const nodes = rebuildEpubNodes(el, dst, parsed)
    if (!dual) {
      while (el.firstChild) el.removeChild(el.firstChild)
      for (const node of nodes) el.appendChild(node)
      return
    }
    const span = makeElement(el, 'span')
    span.setAttribute('lang', lang)
    span.setAttribute('dir', 'auto')
    for (const node of nodes) span.appendChild(node)
    el.appendChild(makeElement(el, 'br'))
    el.appendChild(span)
    return
  }

  if (kind === 'docx') {
    const nodes = rebuildDocxNodes(el, dst, parsed)
    const ns = el.namespaceURI
    if (!dual) {
      for (const child of directChildren(el)) {
        if (child.namespaceURI !== ns) continue
        const name = localName(child)
        if (
          name === 'hyperlink' ||
          name === 'prooferr' ||
          (name === 'r' && collectDocxRun(child, ns) !== null)
        ) {
          el.removeChild(child)
        }
      }
      for (const node of nodes) el.appendChild(node)
      return
    }
    el.appendChild(makeDocxRun(el, parsed.dominantRPr, makeElement(el, 'br')))
    for (const node of nodes) el.appendChild(node)
    return
  }

  const nodes = rebuildPptxNodes(el, dst, parsed)
  const ns = el.namespaceURI
  const end = firstChildTag(el, 'endpararpr', ns)
  if (!dual) {
    for (const child of directChildren(el)) {
      if (child.namespaceURI !== ns) continue
      const name = localName(child)
      if (name === 'r' || name === 'br' || name === 'tab' || name === 'fld') {
        el.removeChild(child)
      }
    }
    for (const node of nodes) el.insertBefore(node, end)
    return
  }
  el.insertBefore(makeElement(el, 'br'), end)
  for (const node of nodes) el.insertBefore(node, end)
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
      let source: string
      let display: ((text: string) => string) | undefined
      if (kind === 'xlsx') {
        source = compact(
          xlsxTextNodes(el)
            .map((t) => t.textContent)
            .join(''),
        )
      } else {
        const parsed = tokenizeParagraph(kind, el)
        source = parsed.source
        display = parsed.display
      }
      if (!hasWords(source)) continue
      const row: Row = display ? { source, section: index + 1, display } : { source, section: index + 1 }
      at.set(n, rows.push(row) - 1)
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
