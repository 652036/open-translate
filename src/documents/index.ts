import { bookDocument, type ArchiveKind } from './books'
import { MAX_BYTES, type DocumentModel } from './model'
import { plainDocument, decode } from './plain'
import { pdfDocument } from './pdf'
import { imageDocument, type Progress, type OCRLanguage } from './vision'
import { originPattern } from '../shared/catalog'
import type { Handoff } from '../shared/messages'

export const imageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif'] as const
export const accepted =
  '.txt,.md,.markdown,.srt,.vtt,.ass,.ssa,.lrc,.pdf,.docx,.pptx,.xlsx,.epub,.png,.jpeg,.jpg,.webp,.bmp,.gif,.avif'
export function fileType(name: string) {
  return name.split('.').at(-1)!.toLowerCase()
}

export async function parseFile(
  file: File,
  lang: OCRLanguage,
  progress: Progress,
  signal: AbortSignal,
  forceOCR = false,
): Promise<DocumentModel> {
  const ext = fileType(file.name)
  if (file.size > MAX_BYTES) throw new Error('large')
  if (!accepted.split(',').includes('.' + ext) || !file.size) throw new Error('invalid')
  if ((imageExtensions as readonly string[]).includes(ext))
    return imageDocument(file, lang, progress, signal)
  const bytes = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  if (ext === 'pdf') return pdfDocument(bytes, lang, progress, signal, forceOCR)
  if (['epub', 'docx', 'pptx', 'xlsx'].includes(ext)) return bookDocument(bytes, ext as ArchiveKind)
  return plainDocument(decode(bytes), ext)
}

const MAX_REDIRECTS = 3
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

async function defaultRequestOrigin(origin: string) {
  if (await chrome.permissions.contains({ origins: [origin] })) return true
  try {
    return await chrome.permissions.request({ origins: [origin] })
  } catch {
    return false
  }
}

export async function fetchWithSafeRedirects(
  rawUrl: string,
  options: {
    fetchImpl?: typeof fetch
    requestOrigin?: (origin: string) => Promise<boolean>
  } = {},
): Promise<Response> {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) throw new Error('invalid')
  let current = new URL(rawUrl)
  if (current.username || current.password) throw new Error('invalid')
  const fetchImpl = options.fetchImpl ?? fetch
  const requestOrigin = options.requestOrigin ?? defaultRequestOrigin
  const grantedOrigins = new Set<string>()
  for (let hops = 0; ; hops++) {
    const origin = originPattern(current.href)
    if (!grantedOrigins.has(origin)) {
      const granted = await requestOrigin(origin)
      if (!granted) throw new Error('permission')
      grantedOrigins.add(origin)
    }
    const response = await fetchImpl(current, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
    })
    if (response.type === 'opaqueredirect') throw new Error('network')
    if (!REDIRECT_STATUSES.has(response.status)) return response
    void response.body?.cancel()
    if (hops >= MAX_REDIRECTS) throw new Error('network')
    const location = response.headers.get('Location')
    if (!location) throw new Error('network')
    let next: URL
    try {
      next = new URL(location, current)
    } catch {
      throw new Error('invalid')
    }
    if (
      (next.protocol !== 'https:' && !(current.protocol === 'http:' && next.protocol === 'http:')) ||
      next.username ||
      next.password
    ) {
      throw new Error('invalid')
    }
    current = next
  }
}

export async function transferredFile(item: Handoff) {
  if (item.data) {
    const data = Uint8Array.from(atob(item.data.split(',')[1]), (c) => c.charCodeAt(0))
    return new File([data], item.name, { type: 'image/png' })
  }
  if (!item.url) throw new Error('invalid')
  const response = await fetchWithSafeRedirects(item.url)
  if (!response.ok || !response.body) throw new Error('network')
  if (Number(response.headers.get('Content-Length')) > MAX_BYTES) throw new Error('large')
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel()
      throw new Error('large')
    }
    chunks.push(Uint8Array.from(value))
  }
  const type = response.headers.get('Content-Type')?.split(';')[0] ?? ''
  if (item.kind === 'image' && !/^image\/(png|jpeg|webp|bmp|gif|avif)$/.test(type))
    throw new Error('invalid')
  return new File(chunks, item.name, { type })
}
