export interface Engine {
  name: string
  url: string
  kind:
    'gtx' | 'memory' | 'cloud' | 'azure' | 'deepl' | 'libre' | 'chat' | 'gemini' | 'claude' | 'native'
  model?: string
  free?: boolean
  custom?: boolean
}
export const engines = {
  google: {
    name: 'Google Translate',
    url: 'https://translate.googleapis.com/translate_a/single',
    kind: 'gtx',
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
    model: 'deepseek-v4-flash',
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
export const engineIds = Object.keys(engines) as EngineId[]
export function engine(id: EngineId): Engine {
  return engines[id]
}
export type Profile = { url?: string; model?: string; region?: string }
export function endpoint(id: EngineId, profile?: Profile) {
  const e = engine(id)
  return e.custom && profile?.url ? profile.url : e.url
}
export function validEndpoint(input: string) {
  try {
    const url = new URL(input)
    return (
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
export function originPattern(url: string) {
  const { protocol, hostname } = new URL(url)
  return `${protocol}//${hostname}/*`
}
