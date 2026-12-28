import { markdownDocument, markdownDocumentAsync } from './markdown'
import { decode } from './model'
import { plainDocumentSteps, plainTextDocumentAsync, type PlainDocumentModel } from './plain-core'

export { decode }

export function plainDocument(text: string, extension: string): PlainDocumentModel {
  if (extension === 'md' || extension === 'markdown') return markdownDocument(text, extension)
  const gen = plainDocumentSteps(text, extension)
  let step = gen.next()
  while (!step.done) step = gen.next()
  return step.value
}

export async function plainDocumentAsync(
  text: string,
  extension: string,
  signal?: AbortSignal,
): Promise<PlainDocumentModel> {
  if (extension === 'md' || extension === 'markdown')
    return markdownDocumentAsync(text, extension, signal)
  return plainTextDocumentAsync(text, extension, signal)
}
