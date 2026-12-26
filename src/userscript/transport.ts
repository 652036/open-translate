import {
  buildRequest,
  extractTranslation,
  HttpError,
  retryAfter,
  type Job,
  type ProviderRequest,
} from '../background/provider'
import type { Translation } from '../shared/messages'
import { engine, engineOf } from '../shared/catalog'

/** Isolated manager transport, never page fetch or a relay through a website. */
export async function requestViaManager(job: Job, signal?: AbortSignal): Promise<Translation> {
  const provider = engineOf(job.provider, job.profile ? { [job.provider]: job.profile } : undefined)
  const timeout = engine(provider).model ? 45000 : 18000
  return extractTranslation(job, await managerJSON(buildRequest(job), timeout, signal))
}

export function managerJSON(
  { url, init }: ProviderRequest,
  timeout: number,
  signal?: AbortSignal,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('cancelled'))
    let finished = false
    let handle: ReturnType<typeof GM_xmlhttpRequest> | undefined
    function done(error?: unknown, data?: unknown) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (error) reject(error)
      else resolve(data)
    }
    function cancel() {
      done(new Error('cancelled'))
      handle?.abort?.()
    }
    // Some managers ignore the built-in timeout when using anonymous fetch.
    const timer = setTimeout(() => {
      done(new Error('timeout'))
      handle?.abort?.()
    }, timeout)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      handle = GM_xmlhttpRequest({
        url: url.href,
        method: init.method ?? 'GET',
        headers: init.headers as Record<string, string> | undefined,
        data: typeof init.body === 'string' ? init.body : undefined,
        responseType: 'text',
        anonymous: true,
        redirect: 'error',
        timeout,
        onload(response) {
          if (finished) return
          try {
            if (response.finalUrl && new URL(response.finalUrl).origin !== url.origin)
              throw new Error('networkRedirect')
            if (!response.status) throw new Error('network')
            if (response.status < 200 || response.status >= 300) {
              const wait = /^retry-after:[ \t]*([^\r\n]+)/im.exec(response.responseHeaders || '')
              throw new HttpError(response.status, retryAfter(wait?.[1]))
            }
            if (!response.responseText || response.responseText.length > 2000000)
              throw new Error('response')
            done(undefined, JSON.parse(response.responseText))
          } catch (err) {
            done(err instanceof SyntaxError ? new Error('response') : err)
          }
        },
        onerror: () => done(new Error('network')),
        ontimeout: () => done(new Error('timeout')),
        onabort: () => done(new Error('cancelled')),
      })
    } catch {
      done(new Error('networkSetup'))
    }
  })
}
