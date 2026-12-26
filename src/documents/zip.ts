import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate'
import type { Output } from './model'

const CHUNK_BYTES = 256 * 1024
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export type ZipEntry = {
  name: string
  data: Uint8Array
  store?: boolean
}

export async function pack(entries: ZipEntry[], signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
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

export function outputToBytes(output: Output): Uint8Array {
  return typeof output.content === 'string' ? strToU8(output.content) : output.content
}

export function dataUrlToBytes(dataUrl: string): Uint8Array<ArrayBuffer> {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('invalid')
  const raw = atob(dataUrl.slice(comma + 1))
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

export function sanitizeZipName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  return cleaned || 'file'
}

export function uniqueEntryName(used: Set<string>, base: string, ext: string): string {
  const cleanBase = sanitizeZipName(base)
  const cleanExt = ext.replace(/^\.+/, '').replace(/[^a-zA-Z0-9._-]/g, '') || 'txt'
  let candidate = `${cleanBase}.${cleanExt}`
  let n = 2
  while (used.has(candidate.toLowerCase())) {
    candidate = `${cleanBase} (${n++}).${cleanExt}`
  }
  used.add(candidate.toLowerCase())
  return candidate
}
