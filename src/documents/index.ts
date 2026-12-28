import type { ArchiveKind } from './books'
import { MAX_BYTES, decode, type DocumentModel } from './model'
import type { Progress, OCRLanguage } from './vision-meta'
import { originPattern } from '../shared/catalog'
import type { Handoff } from '../shared/messages'

export const accepted =
  '.txt,.md,.markdown,.srt,.vtt,.ass,.ssa,.lrc,.pdf,.docx,.pptx,.xlsx,.epub,.png,.jpeg,.jpg,.webp,.bmp'
export function fileType(name: string) {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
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
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext)) {
    const { imageDocument } = await import('./vision')
    signal.throwIfAborted()
    return imageDocument(file, lang, progress, signal)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  if (ext === 'pdf') {
    const { pdfDocument } = await import('./pdf')
    signal.throwIfAborted()
    return pdfDocument(bytes, lang, progress, signal, forceOCR)
  }
  if (['epub', 'docx', 'pptx', 'xlsx'].includes(ext)) {
    const { bookDocument } = await import('./books')
    signal.throwIfAborted()
    return bookDocument(bytes, ext as ArchiveKind, signal)
  }
  if (ext === 'md' || ext === 'markdown') {
    const { markdownDocumentAsync } = await import('./markdown')
    signal.throwIfAborted()
    return markdownDocumentAsync(decode(bytes), ext, signal)
  }
  const { plainTextDocumentAsync } = await import('./plain-core')
  signal.throwIfAborted()
  return plainTextDocumentAsync(decode(bytes), ext, signal)
}

export async function transferredFile(item: Handoff, signal?: AbortSignal) {
  if (item.data) {
    const data = Uint8Array.from(atob(item.data.split(',')[1]), (c) => c.charCodeAt(0))
    return new File([data], item.name, { type: 'image/png' })
  }
  if (!item.url || !/^https?:\/\//.test(item.url)) throw new Error('invalid')
  const url = new URL(item.url)
  if (url.username || url.password) throw new Error('invalid')
  const origin = originPattern(item.url)
  const granted = await chrome.permissions.request({ origins: [origin] })
  if (!granted) throw new Error('permission')
  if (signal?.aborted) throw new Error('cancelled')
  const timeout = AbortSignal.timeout(30000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = await fetch(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: combined,
    })
  } catch (e) {
    if (signal?.aborted) throw new Error('cancelled')
    if (timeout.aborted) throw new Error('timeout')
    throw e
  }
  if (!response.ok || !response.body) throw new Error('network')
  if (Number(response.headers.get('Content-Length')) > MAX_BYTES) throw new Error('large')
  const type = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() ?? ''
  if (item.kind === 'image' && !/^image\/(png|jpeg|webp|bmp)$/.test(type)) {
    await response.body.cancel().catch(() => {})
    throw new Error('invalid')
  }
  const reader = response.body.getReader()
  const onAbort = () => {
    void reader.cancel().catch(() => {})
  }
  combined.addEventListener('abort', onAbort, { once: true })
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  try {
    if (combined.aborted) {
      await reader.cancel().catch(() => {})
      throw new Error(signal?.aborted ? 'cancelled' : 'timeout')
    }
    while (true) {
      const { done, value } = await reader.read()
      if (combined.aborted) {
        await reader.cancel().catch(() => {})
        throw new Error(signal?.aborted ? 'cancelled' : 'timeout')
      }
      if (done) break
      size += value.byteLength
      if (size > MAX_BYTES) {
        await reader.cancel()
        throw new Error('large')
      }
      chunks.push(
        value.buffer instanceof ArrayBuffer
          ? (value as Uint8Array<ArrayBuffer>)
          : Uint8Array.from(value),
      )
    }
  } catch (e) {
    if (signal?.aborted) throw new Error('cancelled')
    if (timeout.aborted) throw new Error('timeout')
    throw e
  } finally {
    combined.removeEventListener('abort', onAbort)
  }
  return new File(chunks, item.name, { type })
}
