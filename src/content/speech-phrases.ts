const SEGMENT_LIMIT = 24
const SEGMENT_MAX = 30
const TRAILING_FUNCTION_WORD = /^(?:a|an|the|and|or|of|to|in|with|for|at|on|from|is|are|was|were)$/i

export function commitWordCount(words: string[]) {
  if (words.length <= SEGMENT_LIMIT) return 0
  let cut = SEGMENT_LIMIT
  while (cut < Math.min(words.length - 1, SEGMENT_MAX) && TRAILING_FUNCTION_WORD.test(words[cut - 1]))
    cut++
  return cut
}

// The recogniser sends one partial result per 4096 samples at 16 kHz.
// Count *audio* blocks instead of wall time: a busy tab can take seconds
// to process the first word, without actually having heard a sentence.
export class SpeechPhrases {
  private blocks = 0
  private unchanged = 0
  private last = ''
  private sent = ''

  reset() {
    this.blocks = this.unchanged = 0
    this.last = this.sent = ''
  }
  accept(text: string, final: boolean, backlog: number) {
    if (final) {
      this.reset()
      return !!text && !/^(?:a|an|the|and|or|of|to|uh|um)$/i.test(text)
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
    if (
      backlog > 2 ||
      text === this.sent ||
      this.blocks < 8 ||
      (this.unchanged < 2 && this.blocks < 20) ||
      text.split(' ').length < 3 ||
      /\b(?:a|an|the|and|or|of|to|in|with|for|at|on|from|is|are|was|were)$/i.test(text)
    )
      return false
    this.blocks = 0
    this.sent = text
    return true
  }
}
