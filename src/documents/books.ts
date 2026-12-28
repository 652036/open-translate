import {
  Unzip,
  UnzipInflate,
  UnzipPassThrough,
  Zip,
  ZipDeflate,
  ZipPassThrough,
  strFromU8,
  strToU8,
  unzipSync,
  type Unzipped,
} from 'fflate'
import { compact, hasWords } from '../shared/text-utils'
import { archiveAdapters } from './formats/index'
import { type DocumentModel, type Row, createRowLimiter } from './model'

const CHUNK_BYTES = 256 * 1024
// Limit the peak output of a single synchronous inflater call for highly
// compressible parts. Only yield to the event loop once per larger chunk.
const INFLATE_BYTES = 16 * 1024
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const media = {
  epub: 'application/epub+zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}
export type ArchiveKind = keyof typeof media

// A streaming reader sees local headers, including unused entries that an
// editor may have superseded. Check the index first without inflating any data.
function archiveIndex(bytes: Uint8Array) {
  const expected = new Map<string, { size: number; compression: number }>()
  let total = 0
  try {
    unzipSync(bytes, {
      filter({ name, compression, originalSize }) {
        if (
          !name ||
          expected.has(name) ||
          name.startsWith('/') ||
          name.includes('\\') ||
          name.split('/').some((p) => ['..', '__proto__', 'prototype', 'constructor'].includes(p)) ||
          /vbaProject\.bin$/i.test(name) ||
          !Number.isSafeInteger(originalSize) ||
          originalSize < 0
        )
          throw new Error('invalid')
        total += originalSize
        if (expected.size >= 8000 || total > 140 * 1024 * 1024 || originalSize > 40 * 1024 * 1024)
          throw new Error('large')
        expected.set(name, { size: originalSize, compression })
        return false
      },
    })
  } catch (err) {
    if (err instanceof Error && err.message === 'large') throw err
    throw new Error('invalid')
  }
  if (!expected.size) throw new Error('invalid')
  return expected
}

async function unpack(bytes: Uint8Array, signal?: AbortSignal): Promise<Unzipped> {
  if (signal?.aborted) throw new Error('cancelled')
  const expected = archiveIndex(bytes)
  const files: Unzipped = Object.create(null)
  let pending = 0
  let failure: Error | undefined
  const fail = (err: Error) => {
    failure ??= err
  }
  const unzip = new Unzip((file) => {
    if (failure) return
    const { name, originalSize } = file
    const indexed = expected.get(name)
    if (
      !indexed ||
      indexed.compression !== file.compression ||
      (originalSize !== undefined && indexed.size !== originalSize)
    ) {
      fail(new Error('invalid'))
      return
    }
    expected.delete(name)
    const parts: Uint8Array<ArrayBuffer>[] = []
    let entrySize = 0
    pending++
    file.ondata = (err, chunk, final) => {
      if (failure) {
        parts.length = 0
        return
      }
      if (err) {
        parts.length = 0
        fail(new Error('invalid'))
        return
      }
      entrySize += chunk.byteLength
      if (entrySize > indexed.size || (final && entrySize !== indexed.size)) {
        parts.length = 0
        fail(new Error('invalid'))
        return
      }
      if (chunk.byteLength) parts.push(chunk)
      if (final) {
        pending--
        if (parts.length === 0) files[name] = new Uint8Array(0)
        else if (parts.length === 1) files[name] = parts[0]
        else {
          const out = new Uint8Array(entrySize)
          let offset = 0
          for (const part of parts) {
            out.set(part, offset)
            offset += part.byteLength
          }
          files[name] = out
        }
        parts.length = 0
      }
    }
    try {
      file.start()
    } catch {
      pending--
      fail(new Error('invalid'))
    }
  })
  unzip.register(UnzipPassThrough)
  unzip.register(UnzipInflate)
  for (let offset = 0; offset < bytes.byteLength; offset += INFLATE_BYTES) {
    if (signal?.aborted) throw new Error('cancelled')
    const end = Math.min(offset + INFLATE_BYTES, bytes.byteLength)
    try {
      unzip.push(bytes.subarray(offset, end), end >= bytes.byteLength)
    } catch {
      throw failure ?? new Error('invalid')
    }
    if (failure) throw failure
    if (end < bytes.byteLength && end % CHUNK_BYTES === 0) await tick()
  }
  if (signal?.aborted) throw new Error('cancelled')
  if (failure) throw failure
  if (pending > 0 || expected.size) throw new Error('invalid')
  return files
}
async function pack(
  entries: Array<{ name: string; data: Uint8Array; store?: boolean }>,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let total = 0
  let failure: Error | undefined
  const zip = new Zip((err, chunk) => {
    if (err) {
      failure ??= new Error('invalid')
      return
    }
    if (chunk.byteLength) {
      chunks.push(chunk)
      total += chunk.byteLength
    }
  })
  let sinceYield = 0
  for (const { name, data, store } of entries) {
    if (signal?.aborted) {
      zip.terminate()
      throw new Error('cancelled')
    }
    const stream = store ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 4 })
    zip.add(stream)
    if (!data.byteLength) {
      stream.push(data, true)
    } else {
      for (let offset = 0; offset < data.byteLength; offset += CHUNK_BYTES) {
        if (signal?.aborted) {
          zip.terminate()
          throw new Error('cancelled')
        }
        const end = Math.min(offset + CHUNK_BYTES, data.byteLength)
        stream.push(data.subarray(offset, end), end >= data.byteLength)
        if (failure) {
          zip.terminate()
          throw failure
        }
        sinceYield += end - offset
        if (sinceYield >= CHUNK_BYTES) {
          sinceYield = 0
          await tick()
        }
      }
    }
    if (failure) {
      zip.terminate()
      throw failure
    }
    sinceYield += 1024
    if (sinceYield >= CHUNK_BYTES) {
      sinceYield = 0
      await tick()
    }
  }
  if (signal?.aborted) {
    zip.terminate()
    throw new Error('cancelled')
  }
  zip.end()
  if (failure) throw failure
  if (chunks.length === 1) return chunks[0]
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

const xhtmlEntities: Record<string, number> = {
  nbsp: 160,
  iexcl: 161,
  cent: 162,
  pound: 163,
  curren: 164,
  yen: 165,
  brvbar: 166,
  sect: 167,
  uml: 168,
  copy: 169,
  ordf: 170,
  laquo: 171,
  not: 172,
  shy: 173,
  reg: 174,
  macr: 175,
  deg: 176,
  plusmn: 177,
  sup2: 178,
  sup3: 179,
  acute: 180,
  micro: 181,
  para: 182,
  middot: 183,
  cedil: 184,
  sup1: 185,
  ordm: 186,
  raquo: 187,
  frac14: 188,
  frac12: 189,
  frac34: 190,
  iquest: 191,
  Agrave: 192,
  Aacute: 193,
  Acirc: 194,
  Atilde: 195,
  Auml: 196,
  Aring: 197,
  AElig: 198,
  Ccedil: 199,
  Egrave: 200,
  Eacute: 201,
  Ecirc: 202,
  Euml: 203,
  Igrave: 204,
  Iacute: 205,
  Icirc: 206,
  Iuml: 207,
  ETH: 208,
  Ntilde: 209,
  Ograve: 210,
  Oacute: 211,
  Ocirc: 212,
  Otilde: 213,
  Ouml: 214,
  times: 215,
  Oslash: 216,
  Ugrave: 217,
  Uacute: 218,
  Ucirc: 219,
  Uuml: 220,
  Yacute: 221,
  THORN: 222,
  szlig: 223,
  agrave: 224,
  aacute: 225,
  acirc: 226,
  atilde: 227,
  auml: 228,
  aring: 229,
  aelig: 230,
  ccedil: 231,
  egrave: 232,
  eacute: 233,
  ecirc: 234,
  euml: 235,
  igrave: 236,
  iacute: 237,
  icirc: 238,
  iuml: 239,
  eth: 240,
  ntilde: 241,
  ograve: 242,
  oacute: 243,
  ocirc: 244,
  otilde: 245,
  ouml: 246,
  divide: 247,
  oslash: 248,
  ugrave: 249,
  uacute: 250,
  ucirc: 251,
  uuml: 252,
  yacute: 253,
  thorn: 254,
  yuml: 255,
  OElig: 338,
  oelig: 339,
  Scaron: 352,
  scaron: 353,
  Yuml: 376,
  circ: 710,
  tilde: 732,
  ensp: 8194,
  emsp: 8195,
  thinsp: 8201,
  zwnj: 8204,
  zwj: 8205,
  lrm: 8206,
  rlm: 8207,
  ndash: 8211,
  mdash: 8212,
  lsquo: 8216,
  rsquo: 8217,
  sbquo: 8218,
  ldquo: 8220,
  rdquo: 8221,
  bdquo: 8222,
  dagger: 8224,
  Dagger: 8225,
  bull: 8226,
  hellip: 8230,
  permil: 8240,
  prime: 8242,
  Prime: 8243,
  lsaquo: 8249,
  rsaquo: 8250,
  oline: 8254,
  euro: 8364,
  trade: 8482,
  larr: 8592,
  uarr: 8593,
  rarr: 8594,
  darr: 8595,
  harr: 8596,
  minus: 8722,
  infin: 8734,
  ne: 8800,
  le: 8804,
  ge: 8805,
}
function xml(bytes: Uint8Array, expandEntities = false) {
  if (!bytes) throw new Error('invalid')
  const raw = strFromU8(bytes)
  if (/<!ENTITY/i.test(raw)) throw new Error('invalid')
  const source = expandEntities
    ? raw.replace(/<!\[CDATA\[[\s\S]*?\]\]>|&([a-zA-Z][a-zA-Z0-9]*);/g, (match, name?: string) =>
        name && Object.hasOwn(xhtmlEntities, name) ? `&#${xhtmlEntities[name]};` : match,
      )
    : raw
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw new Error('invalid')
  return doc
}
export async function bookDocument(
  bytes: Uint8Array,
  kind: ArchiveKind,
  signal?: AbortSignal,
): Promise<DocumentModel> {
  const files = await unpack(bytes, signal)
  const adapter = archiveAdapters[kind]
  const parseXml = (chunk: Uint8Array) => xml(chunk, kind === 'epub')
  const paths = adapter.paths(files, parseXml)
  const titles = adapter.titles?.(files, parseXml)
  const rows: Row[] = []
  const limit = createRowLimiter()
  const refs = new Map<string, Map<number, number>>()
  const expandEntities = kind === 'epub'
  let sinceYield = 0
  for (const [index, path] of paths.entries()) {
    if (signal?.aborted) throw new Error('cancelled')
    const data = files[path]
    const doc = xml(data, expandEntities)
    const sectionTitle = titles?.get(path)
    const at = new Map<number, number>()
    for (const [n, unit] of adapter.units(doc).entries()) {
      const source = compact(unit.text)
      if (!hasWords(source)) continue
      limit.add(source)
      at.set(
        n,
        rows.push(
          sectionTitle ? { source, section: index + 1, sectionTitle } : { source, section: index + 1 },
        ) - 1,
      )
    }
    if (at.size) refs.set(path, at)
    sinceYield += data?.byteLength ?? 0
    if (signal?.aborted) throw new Error('cancelled')
    if (index + 1 < paths.length || sinceYield >= CHUNK_BYTES) {
      sinceYield = 0
      await tick()
      if (signal?.aborted) throw new Error('cancelled')
    }
  }
  limit.finish()
  let disposed = false
  return {
    rows,
    dispose() {
      if (disposed) return
      disposed = true
      refs.clear()
      for (const name of Object.keys(files)) delete files[name]
    },
    async serialize(values, mode, lang, exportSignal, options) {
      if (disposed || exportSignal?.aborted) throw new Error('cancelled')
      const bilingual = options?.bilingual
      const updated = new Map<string, Uint8Array>()
      const entries: Array<{ name: string; data: Uint8Array; store?: boolean }> = []
      try {
        let processed = 0
        let exportSinceYield = 0
        for (const [path, indexes] of refs) {
          if (disposed || exportSignal?.aborted) throw new Error('cancelled')
          const data = files[path]
          const doc = xml(data, expandEntities)
          const items = adapter.units(doc)
          let modified = false
          for (const [n, index] of indexes) {
            const text = values[index]
            if (text) {
              items[n].write(text, mode === 'dual', lang, bilingual)
              modified = true
            }
          }
          if (modified) adapter.finalize?.(doc, mode === 'dual', bilingual)
          const serialized = strToU8(new XMLSerializer().serializeToString(doc))
          updated.set(path, serialized)
          processed++
          exportSinceYield += (data?.byteLength ?? 0) + serialized.byteLength
          if (disposed || exportSignal?.aborted) throw new Error('cancelled')
          if (processed < refs.size || exportSinceYield >= CHUNK_BYTES) {
            exportSinceYield = 0
            await tick()
            if (disposed || exportSignal?.aborted) throw new Error('cancelled')
          }
        }
        if (disposed || exportSignal?.aborted) throw new Error('cancelled')
        if (kind === 'epub') entries.push({ name: 'mimetype', data: strToU8(media.epub), store: true })
        for (const name of Object.keys(files)) {
          if (name !== 'mimetype') entries.push({ name, data: updated.get(name) ?? files[name] })
        }
      } finally {
        updated.clear()
      }
      return {
        mime: media[kind],
        extension: kind,
        content: await pack(entries, exportSignal),
      }
    },
  }
}
