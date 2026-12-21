import { bookDocument, type ArchiveKind } from './books'
import { MAX_BYTES, type DocumentModel } from './model'
import { plainDocument, decode } from './plain'
import { pdfDocument } from './pdf'
import { imageDocument, type Progress, type OCRLanguage } from './vision'
import { originPattern } from '../shared/catalog'
import type { Handoff } from '../shared/messages'

export const accepted =
  '.txt,.md,.markdown,.srt,.vtt,.ass,.ssa,.lrc,.pdf,.docx,.pptx,.xlsx,.epub,.png,.jpeg,.jpg,.webp,.bmp'
export function fileType(name: string) {
  return name.split('.').at(-1)!.toLowerCase()
}

export async function parseFile(
  file: File,
  lang: OCRLanguage,
  progress: Progress,
  signal: AbortSignal,
  forceOCR = false,
  pageRange = '',
): Promise<DocumentModel> {
  const ext = fileType(file.name)
  if (file.size > MAX_BYTES) throw new Error('large')
  if (!accepted.split(',').includes('.' + ext) || !file.size) throw new Error('invalid')
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext))
    return imageDocument(file, lang, progress, signal)
  const bytes = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  if (ext === 'pdf') return pdfDocument(bytes, lang, progress, signal, forceOCR, pageRange)
  if (['epub', 'docx', 'pptx', 'xlsx'].includes(ext)) return bookDocument(bytes, ext as ArchiveKind)
  return plainDocument(decode(bytes), ext)
}

export async function transferredFile(item: Handoff) {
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
  const response = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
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
