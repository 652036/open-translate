const SEGMENT_LIMIT = 24
const SEGMENT_MAX = 30
const TRAILING_FUNCTION_WORD = /^(?:a|an|the|and|or|of|to|in|with|for|at|on|from|is|are|was|were)$/i
const ALIGN_MATCH = 2
const ALIGN_MISMATCH = 1
const ALIGN_GAP = 1

export function commitWordCount(words: string[]) {
  if (words.length <= SEGMENT_LIMIT) return 0
  let cut = SEGMENT_LIMIT
  while (cut < Math.min(words.length - 1, SEGMENT_MAX) && TRAILING_FUNCTION_WORD.test(words[cut - 1]))
    cut++
  return cut
}

export function alignCommittedWords(committed: readonly string[], words: readonly string[]): number {
  const m = committed.length
  const n = words.length
  if (m === 0 || n === 0) return 0

  let prefix = 0
  const minLen = Math.min(m, n)
  while (prefix < minLen && committed[prefix].toLowerCase() === words[prefix].toLowerCase()) prefix++
  if (prefix === m) return m

  const cLen = m - prefix
  const wLen = n - prefix
  if (wLen === 0) return n

  const normC = new Array<string>(cLen)
  for (let i = 0; i < cLen; i++) normC[i] = committed[prefix + i].toLowerCase()
  const normW = new Array<string>(wLen)
  for (let j = 0; j < wLen; j++) normW[j] = words[prefix + j].toLowerCase()

  let prev = new Int32Array(wLen + 1)
  let curr = new Int32Array(wLen + 1)
  for (let j = 0; j <= wLen; j++) prev[j] = -j * ALIGN_GAP

  for (let i = 1; i <= cLen; i++) {
    curr[0] = -i * ALIGN_GAP
    const cw = normC[i - 1]
    for (let j = 1; j <= wLen; j++) {
      const diag = prev[j - 1] + (cw === normW[j - 1] ? ALIGN_MATCH : -ALIGN_MISMATCH)
      const del = prev[j] - ALIGN_GAP
      const ins = curr[j - 1] - ALIGN_GAP
      let best = diag
      if (del > best) best = del
      if (ins > best) best = ins
      curr[j] = best
    }
    const tmp = prev
    prev = curr
    curr = tmp
  }

  let bestScore = prev[0]
  let bestJ = 0
  for (let j = 1; j <= wLen; j++) {
    if (prev[j] >= bestScore) {
      bestScore = prev[j]
      bestJ = j
    }
  }

  const totalScore = prefix * ALIGN_MATCH + bestScore
  if (totalScore <= 0) return Math.min(m, n)
  return prefix + bestJ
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
