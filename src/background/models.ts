import { engine, translationURL, type EngineId } from '../shared/catalog'
import type { ProviderRequest } from './provider'

export function validateApiKey(provider: EngineId, key?: string) {
  if (!key && !engine(provider).free) throw new Error('key')
  if (key && (key.length > 4096 || /[\r\n]/.test(key))) throw new Error('key')
}

export function modelHeaders(provider: EngineId, key?: string) {
  const headers: Record<string, string> = {}
  validateApiKey(provider, key)
  if (!key) return headers
  if (provider === 'gemini') headers['x-goog-api-key'] = key
  else if (provider === 'claude') {
    headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
    headers['anthropic-dangerous-direct-browser-access'] = 'true'
  } else {
    headers.Authorization = 'Bearer ' + key
    if (provider === 'github') {
      headers.Accept = 'application/vnd.github+json'
      headers['X-GitHub-Api-Version'] = '2026-03-10'
    }
  }
  return headers
}

// Derive a single, same-origin catalog request. Never probe unrelated paths
// with a credential or follow pagination URLs from the response.
export function modelRequest(provider: EngineId, endpoint: string, key?: string): ProviderRequest {
  if (!engine(provider).model) throw new Error('modelsPath')
  if (engine(provider).custom && !endpoint) throw new Error('endpoint')
  const url = translationURL(provider, { url: endpoint })
  if (provider === 'gemini') {
    url.pathname = '/v1beta/models'
    url.searchParams.set('pageSize', '1000')
  } else if (provider === 'claude') {
    url.pathname = '/v1/models'
    url.searchParams.set('limit', '1000')
  } else if (provider === 'github') url.pathname = '/catalog/models'
  else if (url.pathname.endsWith('/chat/completions'))
    url.pathname = url.pathname.slice(0, -'/chat/completions'.length) + '/models'
  else throw new Error('modelsPath')
  return {
    url,
    init: {
      method: 'GET',
      headers: { Accept: 'application/json', ...modelHeaders(provider, key) },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    },
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function modelIds(provider: EngineId, raw: unknown, key?: string) {
  const entries = record(raw) ? (raw.data ?? raw.models) : raw
  if (!Array.isArray(entries)) throw new Error('modelsEmpty')
  const ids = new Set<string>()
  for (const entry of entries) {
    const value = record(entry) ? (entry.id ?? entry.model ?? entry.name) : entry
    if (typeof value !== 'string') continue
    let id = value.trim()
    if (provider === 'gemini') {
      if (
        record(entry) &&
        Array.isArray(entry.supportedGenerationMethods) &&
        !entry.supportedGenerationMethods.includes('generateContent')
      )
        continue
      id = id.replace(/^models\//, '')
      if (!/^[a-zA-Z0-9._-]+$/.test(id)) continue
    }
    if (provider === 'qwenMt' && !/^qwen-mt-/i.test(id)) continue
    if (!id || id.length > 128 || /[\p{Cc}\p{Cf}<>]/u.test(id)) continue
    if (key && (id === key || (key.length >= 8 && id.includes(key)))) continue
    ids.add(id)
    if (ids.size === 2000) break
  }
  if (!ids.size) throw new Error('modelsEmpty')
  return [...ids].sort()
}
