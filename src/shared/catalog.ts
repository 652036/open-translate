export interface Engine {
  name: string
  url: string
  kind:
    | 'gtx'
    | 'edge'
    | 'qwen-mt'
    | 'memory'
    | 'cloud'
    | 'azure'
    | 'deepl'
    | 'libre'
    | 'chat'
    | 'gemini'
    | 'claude'
    | 'native'
  model?: string
  free?: boolean
  optional?: boolean
  custom?: boolean
}
export const engines = {
  google: {
    name: 'Google Translate',
    url: 'https://translate.googleapis.com/translate_a/single',
    kind: 'gtx',
    free: true,
  },
  bing: {
    name: 'Microsoft Translator',
    url: 'https://edge.microsoft.com/translate/translatetext',
    kind: 'edge',
    free: true,
  },
  native: { name: 'Chrome Translator', url: '', kind: 'native', free: true },
  mymemory: {
    name: 'MyMemory',
    url: 'https://api.mymemory.translated.net/get',
    kind: 'memory',
    free: true,
  },
  deepl: { name: 'DeepL API Free', url: 'https://api-free.deepl.com/v2/translate', kind: 'deepl' },
  deeplPro: { name: 'DeepL API Pro', url: 'https://api.deepl.com/v2/translate', kind: 'deepl' },
  microsoft: {
    name: 'Microsoft Azure',
    url: 'https://api.cognitive.microsofttranslator.com/translate',
    kind: 'azure',
  },
  googleCloud: {
    name: 'Google Cloud Translation',
    url: 'https://translation.googleapis.com/language/translate/v2',
    kind: 'cloud',
  },
  libre: {
    name: 'LibreTranslate',
    url: 'http://localhost:5000/translate',
    kind: 'libre',
    custom: true,
    free: true,
  },
  openai: {
    name: 'OpenAI',
    url: 'https://api.openai.com/v1/chat/completions',
    kind: 'chat',
    model: 'gpt-4.1-mini',
  },
  deepseek: {
    name: 'DeepSeek',
    url: 'https://api.deepseek.com/chat/completions',
    kind: 'chat',
    model: 'deepseek-flash',
  },
  gemini: {
    name: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/models/',
    kind: 'gemini',
    model: 'gemini-2.5-flash',
  },
  claude: {
    name: 'Anthropic Claude',
    url: 'https://api.anthropic.com/v1/messages',
    kind: 'claude',
    model: 'claude-haiku-4-5',
  },
  qwen: {
    name: 'Qwen · 百炼',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    kind: 'chat',
    model: 'qwen-plus',
  },
  qwenMt: {
    name: 'Qwen-MT · 千问翻译',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    kind: 'qwen-mt',
    model: 'qwen-mt-flash',
  },
  glm: {
    name: 'GLM · 智谱',
    url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    kind: 'chat',
    model: 'glm-4.5-flash',
    optional: true,
  },
  kimi: {
    name: 'Kimi · 月之暗面',
    url: 'https://api.moonshot.cn/v1/chat/completions',
    kind: 'chat',
    model: 'kimi-k3.1-pro',
    optional: true,
  },
  hunyuan: {
    name: 'Hunyuan · 腾讯混元',
    url: 'https://api.hunyuan.cloud.tencent.com/v1/chat/completions',
    kind: 'chat',
    model: 'hunyuan-turbos-latest',
    optional: true,
  },
  ernie: {
    name: 'ERNIE · 百度千帆',
    url: 'https://qianfan.baidubce.com/v2/chat/completions',
    kind: 'chat',
    model: 'ernie-4.5-turbo-32k',
    optional: true,
  },
  doubao: {
    name: 'Doubao · 火山方舟',
    url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    kind: 'chat',
    model: 'doubao-seed-2-2-turbo-261215',
    optional: true,
  },
  minimax: {
    name: 'MiniMax',
    url: 'https://api.minimax.io/v1/chat/completions',
    kind: 'chat',
    model: 'MiniMax-M3.1-Flash',
    optional: true,
  },
  together: {
    name: 'Together AI',
    url: 'https://api.together.ai/v1/chat/completions',
    kind: 'chat',
    model: 'Qwen/Qwen3.5-9B',
    optional: true,
  },
  fireworks: {
    name: 'Fireworks AI',
    url: 'https://api.fireworks.ai/inference/v1/chat/completions',
    kind: 'chat',
    model: 'accounts/fireworks/models/kimi-k2-instruct-0905',
    optional: true,
  },
  github: {
    name: 'GitHub Models',
    url: 'https://models.github.ai/inference/chat/completions',
    kind: 'chat',
    model: 'openai/gpt-4.1',
    optional: true,
  },
  nvidia: {
    name: 'NVIDIA NIM',
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    kind: 'chat',
    model: 'meta/llama-3.3-70b-instruct',
    optional: true,
  },
  siliconflow: {
    name: 'SiliconFlow',
    url: 'https://api.siliconflow.cn/v1/chat/completions',
    kind: 'chat',
    model: 'Qwen/Qwen3-8B',
  },
  mistral: {
    name: 'Mistral AI',
    url: 'https://api.mistral.ai/v1/chat/completions',
    kind: 'chat',
    model: 'mistral-small-latest',
  },
  groq: {
    name: 'Groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    kind: 'chat',
    model: 'llama-3.3-70b-versatile',
  },
  openrouter: {
    name: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    kind: 'chat',
    model: 'openai/gpt-4.1-mini',
  },
  ollama: {
    name: 'Ollama',
    url: 'http://localhost:11434/v1/chat/completions',
    kind: 'chat',
    custom: true,
    free: true,
    model: 'qwen3:8b',
  },
  custom: {
    name: 'OpenAI Compatible',
    url: 'http://localhost:1234/v1/chat/completions',
    kind: 'chat',
    custom: true,
    free: true,
    model: 'local-model',
  },
} as const satisfies Record<string, Engine>
export type EngineId = keyof typeof engines
export type CustomEngineId = 'libre' | 'ollama' | 'custom'
export type ProfileId = string
export type WebProvider = 'google' | 'bing'
export function webProvider(id: ProfileId): id is WebProvider {
  return id === 'google' || id === 'bing'
}
export const engineIds = Object.keys(engines) as EngineId[]
export function isEngineId(id: string): id is EngineId {
  return Object.hasOwn(engines, id)
}
export function isCustomEngineId(id: string): id is CustomEngineId {
  return id === 'libre' || id === 'ollama' || id === 'custom'
}
export function isValidProfileId(id: string): boolean {
  if (isEngineId(id)) return true
  if (id === '__proto__' || id === 'constructor' || id === 'prototype') return false
  return /^[a-zA-Z0-9_-]{1,64}$/.test(id)
}
export function engine(id: EngineId): Engine {
  return engines[id]
}
export type Profile = {
  engineId?: CustomEngineId
  name?: string
  url?: string
  model?: string
  region?: string
  guide?: string
  context?: boolean
  pageContext?: boolean
  selectionContext?: boolean
}
export function resolveEngineId(
  id: ProfileId,
  profiles?: Partial<Record<ProfileId, Profile>>,
): EngineId | undefined {
  if (isEngineId(id)) return id
  const base = profiles?.[id]?.engineId
  return base && isCustomEngineId(base) ? base : undefined
}
export function engineOf(id: ProfileId, profiles?: Partial<Record<ProfileId, Profile>>): EngineId {
  return resolveEngineId(id, profiles) ?? 'google'
}
export function profileName(id: ProfileId, profiles?: Partial<Record<ProfileId, Profile>>): string {
  const named = profiles?.[id]?.name?.trim()
  if (named) return named
  const base = resolveEngineId(id, profiles)
  return base ? engine(base).name : id
}
export function customProfileIds(profiles?: Partial<Record<ProfileId, Profile>>): ProfileId[] {
  if (!profiles) return []
  return Object.keys(profiles).filter((id) => {
    if (isEngineId(id) || !isValidProfileId(id)) return false
    const base = profiles[id]?.engineId
    return !!base && isCustomEngineId(base)
  })
}
export function profileIds(profiles?: Partial<Record<ProfileId, Profile>>): ProfileId[] {
  return [...engineIds, ...customProfileIds(profiles)]
}
export function supportsPrompt(id: EngineId) {
  return ['chat', 'claude', 'gemini'].includes(engine(id).kind)
}
export function supportsContext(id: EngineId) {
  return supportsPrompt(id) || engine(id).kind === 'deepl'
}
export function supportsSelectionContext(id: EngineId) {
  return webProvider(id) || supportsContext(id)
}
export function endpoint(id: EngineId, profile?: Profile) {
  const e = engine(id)
  return e.custom && profile?.url ? profile.url : e.url
}
export function profileEndpoint(id: ProfileId, profiles?: Partial<Record<ProfileId, Profile>>) {
  const base = resolveEngineId(id, profiles)
  return base ? endpoint(base, profiles?.[id]) : ''
}
export function validEndpoint(input: string) {
  try {
    if (
      input.length > 1024 ||
      !/^https?:\/\/[^/]/i.test(input) ||
      /^https?:\/\/[^/]*@/i.test(input) ||
      /[\p{Cc}\s\\?#]/u.test(input)
    )
      return false
    const url = new URL(input)
    return (
      !url.hostname.includes('*') &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    )
  } catch {
    return false
  }
}
// The configured string (including its path) is still the credential identity.
// Only expand unambiguous OpenAI bases. A relay may use its own full route.
export function translationURL(id: EngineId, profile?: Profile) {
  const raw = endpoint(id, profile)
  if (!validEndpoint(raw)) throw new Error('endpoint')
  const url = new URL(raw)
  if (id === 'custom' || id === 'ollama') {
    const path = url.pathname.replace(/\/+$/, '')
    if (!path) url.pathname = '/v1/chat/completions'
    else if (/\/v\d+(?:beta\d*)?$/i.test(path)) url.pathname = path + '/chat/completions'
    else if (path.endsWith('/chat/completions')) url.pathname = path
  }
  return url
}
export function originPattern(url: string) {
  const { protocol, hostname } = new URL(url)
  return `${protocol}//${hostname}/*`
}
