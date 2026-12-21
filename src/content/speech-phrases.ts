import type { Lang } from '../shared/languages'
import { isNonSpaceScript } from '../shared/speech'
import { compact } from '../shared/text'

const englishFinalStop = /^(?:a|an|the|and|or|of|to|uh|um)$/i
const englishTrailingStop = /\b(?:a|an|the|and|or|of|to|in|with|for|at|on|from|is|are|was|were)$/i

export function trimSpeechText(raw: string, lang: Lang = 'en') {
  const cleaned = compact(raw)
  if (!cleaned) return ''
  if (isNonSpaceScript(lang, cleaned)) {
    const joined = cleaned.replace(
      /(?<=[\p{Script=Han}ぁ-ゟァ-ヿ])\s+(?=[\p{Script=Han}ぁ-ゟァ-ヿ])/gu,
      '',
    )
    return joined.length > 80 ? joined.slice(-80) : joined
  }
  return cleaned.split(' ').slice(-30).join(' ')
}

// The recogniser sends one partial result per 4096 samples at 16 kHz.
// Count *audio* blocks instead of wall time: a busy tab can take seconds
// to process the first word, without actually having heard a sentence.
export class SpeechPhrases {
  private blocks = 0
  private unchanged = 0
  private last = ''
  private sent = ''

  constructor(private lang: Lang = 'en') {}

  reset() {
    this.blocks = this.unchanged = 0
    this.last = this.sent = ''
  }
  accept(text: string, final: boolean, backlog: number) {
    const english = this.lang === 'en'
    const nonSpace = isNonSpaceScript(this.lang, text)
    if (final) {
      this.reset()
      if (!text) return false
      if (english && englishFinalStop.test(text)) return false
      return true
    }
    if (!text) {
      this.last = ''
      this.unchanged = 0
      return false
    }
    this.blocks++
    this.unchanged = this.last === text ? this.unchanged + 1 : 0
    this.last = text
    // Wait for pauses, avoid incomplete phrases and let the recogniser
    // catch up. Long speech can produce a preview after ~5 seconds.
    const tooShort = nonSpace ? text.replace(/\s+/gu, '').length < 6 : text.split(' ').length < 3
    if (
      backlog > 2 ||
      text === this.sent ||
      this.blocks < 8 ||
      (this.unchanged < 2 && this.blocks < 20) ||
      tooShort ||
      (english && englishTrailingStop.test(text))
    )
      return false
    this.blocks = 0
    this.sent = text
    return true
  }
}
