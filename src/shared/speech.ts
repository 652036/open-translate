import type { Lang, Source } from './languages'

export const speechModelHost = 'https://ccoreilly.github.io/vosk-browser/models/'

export type SpeechModel = {
  readonly lang: SpeechLang
  readonly file: string
  readonly url: string
  readonly size: number
  readonly sha256: string
}

const entries = [
  [
    'en',
    'vosk-model-small-en-us-0.15.tar.gz',
    41184862,
    'f0b24bb92a48ca575b6a96500d6b543f0f079c573dfe85bbe16001fc0404e1d8',
  ],
  [
    'zh-CN',
    'vosk-model-small-cn-0.3.tar.gz',
    33235437,
    '22cfe38dd2a9f5a8791c8dcd6442d44db68f8bf15ca10ca4150fea6e0946b119',
  ],
  [
    'es',
    'vosk-model-small-es-0.3.tar.gz',
    34455485,
    'd566afa64774e0f736c805556ad12f8b7c44e7b7ea4c0ed120014bb7cac7a6b9',
  ],
  [
    'fr',
    'vosk-model-small-fr-pguyot-0.3.tar.gz',
    46004187,
    '5a1dddc72ba22b0896136259ea8f516a1675d73476f12d13b9c56b30296c6972',
  ],
  [
    'de',
    'vosk-model-small-de-0.15.tar.gz',
    46476437,
    'dc500ec4e8176b68ab12037ce6b19de6ce8c23f916d90b6be86f7b22633dd430',
  ],
  [
    'ru',
    'vosk-model-small-ru-0.4.tar.gz',
    40810065,
    'b855cf79a513023af4090739caa407203754d7db98ccb3b8d4162f5d7f6a3f8e',
  ],
  [
    'it',
    'vosk-model-small-it-0.4.tar.gz',
    34256856,
    '0e53860ab8b3a1fde513417e26b09e93651f619420c2d599659703c319d5d19a',
  ],
  [
    'pt',
    'vosk-model-small-pt-0.3.tar.gz',
    32440432,
    '499771532fc4c5fc9d7657003a4193275c7f3561a6ccda9226f1d427c010887c',
  ],
  [
    'tr',
    'vosk-model-small-tr-0.3.tar.gz',
    36849555,
    '15a7b12452aecdf0e506b1909124311597b86471415c77d7622021ec1e2373b2',
  ],
  [
    'vi',
    'vosk-model-small-vn-0.3.tar.gz',
    33668590,
    '5f249a42a686b901f7570136e939d6602dafa93cbf25222fa1c510928c9d06fb',
  ],
  [
    'fa',
    'vosk-model-small-fa-0.4.tar.gz',
    48739672,
    'c80ae29ac59f46429297bb0bfc9652456198be3d9ffec408831d976bd563e710',
  ],
  [
    'ca',
    'vosk-model-small-ca-0.4.tar.gz',
    43362859,
    '2c7c4d1c1e96430ffc3c90369cae072a01e90587f6e1aa2b79bd2da4cc4ab5f3',
  ],
] as const

export type SpeechLang = (typeof entries)[number][0]
export const speechLangCodes = entries.map(([lang]) => lang) as readonly SpeechLang[]

export const speechModels: Readonly<Record<SpeechLang, SpeechModel>> = Object.fromEntries(
  entries.map(([lang, file, size, sha256]) => [
    lang,
    { lang, file, url: speechModelHost + file, size, sha256 },
  ]),
) as Readonly<Record<SpeechLang, SpeechModel>>

export function speechModelFor(lang: string): SpeechModel | undefined {
  if (lang === 'zh-TW') return speechModels['zh-CN']
  return Object.hasOwn(speechModels, lang) ? speechModels[lang as SpeechLang] : undefined
}

export function resolveSpeechLang(
  source: Source,
  speechLang: SpeechLang = 'en',
): SpeechLang | undefined {
  if (source === 'auto') return speechModels[speechLang] ? speechLang : 'en'
  return speechModelFor(source)?.lang
}

export function modelSizeMB(model: SpeechModel) {
  return Math.round(model.size / 1e6)
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function verifyModelBytes(bytes: Uint8Array<ArrayBuffer>, model: SpeechModel) {
  if (bytes.byteLength !== model.size) throw new Error('speechModel')
  if ((await sha256Hex(bytes)) !== model.sha256) throw new Error('speechModel')
  return bytes.buffer
}

export async function verifyModelResponse(
  response: Response,
  model: SpeechModel,
  signal: AbortSignal,
  progress?: (value: number) => void,
) {
  const length = response.headers.get('content-length')
  if (!response.ok || !response.body || (length && Number(length) !== model.size))
    throw new Error('speechModel')
  const bytes = new Uint8Array(model.size)
  const reader = response.body.getReader()
  let offset = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.byteLength > model.size) throw new Error('speechModel')
      bytes.set(value, offset)
      offset += value.byteLength
      progress?.(Math.floor((offset * 100) / model.size))
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
  if (offset !== model.size) throw new Error('speechModel')
  return verifyModelBytes(bytes, model)
}

export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + step)))
  }
  return btoa(parts.join(''))
}

export function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export function isNonSpaceScript(lang: Lang, text = '') {
  return (
    lang === 'zh-CN' ||
    lang === 'zh-TW' ||
    lang === 'ja' ||
    lang === 'th' ||
    lang === 'km' ||
    lang === 'my' ||
    /[\p{Script=Han}ぁ-ゟァ-ヿ\u0e00-\u0e7f]/u.test(text)
  )
}

export type TranscriptEntry = {
  id: number
  time: string
  original: string
  translation: string
  lang: Lang
  target: Lang
}

export function formatTranscript(entries: readonly TranscriptEntry[]) {
  return entries
    .map((entry) => {
      const prefix = entry.time ? `[${entry.time}] ` : ''
      return entry.translation && entry.translation !== entry.original
        ? `${prefix}${entry.original}\n${entry.translation}`
        : `${prefix}${entry.original}`
    })
    .join('\n\n')
}
