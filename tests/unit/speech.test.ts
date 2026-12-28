import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../../src/shared/settings'
import { SpeechPhrases, alignCommittedWords, commitWordCount } from '../../src/content/speech-phrases'

test('speech previews use audio duration, withhold fragments and preserve short complete answers', () => {
  const turns = new SpeechPhrases()
  for (let i = 0; i < 40; i++) assert.equal(turns.accept('the', false, 0), false)
  assert.equal(turns.accept('the', true, 0), false)
  assert.equal(turns.accept('yes', true, 0), true)
  assert.equal(turns.accept('stop now', true, 0), true)
  for (let i = 0; i < 25; i++) assert.equal(turns.accept('ready for the', false, 0), false)
  assert.equal(turns.accept('ready for the train', true, 0), true)
})
test('speech waits for recognition to catch up, deduplicates previews and forgets them on seek', () => {
  const turns = new SpeechPhrases()
  const phrase = 'we should be there in twenty minutes'
  for (let i = 0; i < 16; i++) assert.equal(turns.accept(phrase, false, 5), false)
  assert.equal(turns.accept(phrase, false, 0), true)
  for (let i = 0; i < 32; i++) assert.equal(turns.accept(phrase, false, 0), false)
  turns.reset()
  for (let i = 0; i < 7; i++) assert.equal(turns.accept(phrase, false, 0), false)
  assert.equal(turns.accept(phrase, false, 0), true)
  assert.equal(turns.accept('we should be there in thirty minutes', true, 0), true)
})

test('commitWordCount splits long utterances within the 24-30 word budget without cutting trailing function words', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i + 1}`)
  assert.equal(commitWordCount(words(24)), 0)
  assert.equal(commitWordCount(words(38)), 24)
  const dangling = [...words(23), 'the', 'train', 'arrived', 'early']
  assert.equal(commitWordCount(dangling), 25)
  const allDangling = [...words(23), 'of', 'the', 'and', 'to', 'in', 'with', 'for', 'station']
  assert.equal(commitWordCount(allDangling), 30)
})

test('alignCommittedWords handles exact prefixes, case normalization, expansions, contractions, and complete rewrites', () => {
  const committed = Array.from({ length: 24 }, (_, i) => `w${i + 1}`)
  assert.equal(alignCommittedWords([], committed), 0)
  assert.equal(alignCommittedWords(committed, []), 0)
  assert.equal(alignCommittedWords(committed, [...committed, 'tail1', 'tail2']), 24)
  assert.equal(
    alignCommittedWords(committed, [...committed.map((w) => w.toUpperCase()), 'tail1', 'tail2']),
    24,
  )

  // Prefix expansion (+2 words) shifts boundary forward so committed words are not duplicated
  const expanded = [
    ...committed.slice(0, 10),
    'extra1',
    'extra2',
    ...committed.slice(10),
    'tail1',
    'tail2',
  ]
  assert.equal(alignCommittedWords(committed, expanded), 26)
  assert.deepEqual(expanded.slice(alignCommittedWords(committed, expanded)), ['tail1', 'tail2'])

  // Full-tail contraction (-3 words, total shorter than committed) preserves trailing uncommitted words
  const fullTailContracted = [...committed.slice(0, 5), ...committed.slice(8), 'tail1', 'tail2']
  assert.equal(fullTailContracted.length, 23)
  assert.equal(alignCommittedWords(committed, fullTailContracted), 21)
  assert.deepEqual(fullTailContracted.slice(alignCommittedWords(committed, fullTailContracted)), [
    'tail1',
    'tail2',
  ])

  // Pure prefix truncation (all incoming words are an exact prefix of committed) emits nothing
  assert.equal(alignCommittedWords(committed, committed.slice(0, 18)), 18)

  // Mid-sentence contraction (-2 words) pulls boundary back so uncommitted words are not skipped
  const midContracted = [
    ...committed.slice(0, 12),
    ...committed.slice(14),
    'tail1',
    'tail2',
    'tail3',
    'tail4',
  ]
  assert.equal(alignCommittedWords(committed, midContracted), 22)
  assert.deepEqual(midContracted.slice(alignCommittedWords(committed, midContracted)), [
    'tail1',
    'tail2',
    'tail3',
    'tail4',
  ])

  // 1-to-1 revision at the boundary does not replay the revised word
  const boundaryRevised = [...committed.slice(0, 23), 'w24revised', 'tail1', 'tail2']
  assert.equal(alignCommittedWords(committed, boundaryRevised), 24)

  // Complete prefix rewrite with zero word overlap falls back safely without replaying the chunk
  const rewrittenLong = Array.from({ length: 26 }, (_, i) => `other${i + 1}`)
  assert.equal(alignCommittedWords(committed, rewrittenLong), 24)
  const rewrittenShort = Array.from({ length: 15 }, (_, i) => `other${i + 1}`)
  assert.equal(alignCommittedWords(committed, rewrittenShort), 15)

  // Multi-chunk alignment (>48 committed words) with revisions in both chunks
  const committed48 = Array.from({ length: 48 }, (_, i) => `m${i + 1}`)
  const multiRevised = [
    ...committed48.slice(0, 8),
    'ins1',
    'ins2',
    ...committed48.slice(8, 30),
    ...committed48.slice(31, 48),
    'final1',
    'final2',
    'final3',
  ]
  assert.equal(alignCommittedWords(committed48, multiRevised), 49)
  assert.deepEqual(multiRevised.slice(alignCommittedWords(committed48, multiRevised)), [
    'final1',
    'final2',
    'final3',
  ])
})

async function withVoiceHarness(
  run: (ctx: {
    voice: { stop: () => void }
    internal: {
      receive: (data: { text?: string; final?: boolean; epoch?: number }) => void
      reset: () => void
      committedWords: string[]
      previous: string
    }
    sent: Array<{ text: string; group: string }>
    flushAll: (prefix?: string) => Promise<void>
    resolveNext: (translated: string) => Promise<void>
  }) => Promise<void>,
) {
  const prev = {
    location: globalThis.location,
    document: globalThis.document,
    window: globalThis.window,
    chrome: (globalThis as { chrome?: unknown }).chrome,
    getComputedStyle: globalThis.getComputedStyle,
    innerWidth: globalThis.innerWidth,
    innerHeight: globalThis.innerHeight,
  }
  const prevClearTimeout = globalThis.clearTimeout

  class MockEl {
    tagName: string
    dataset: Record<string, string> = {}
    style: Record<string, string> = { cssText: '' }
    textContent = ''
    lang = ''
    dir = ''
    translate = true
    isConnected = true
    children: MockEl[] = []
    constructor(tag: string) {
      this.tagName = tag.toUpperCase()
    }
    setAttribute() {}
    attachShadow() {
      return new MockEl('shadow-root')
    }
    append(...nodes: MockEl[]) {
      this.children.push(...nodes)
    }
    replaceChildren(...nodes: MockEl[]) {
      this.children = [...nodes]
    }
    remove() {}
    closest() {
      return null
    }
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect
    }
    checkVisibility() {
      return true
    }
  }

  const sent: Array<{ text: string; group: string }> = []
  const resolvers: Array<(text: string) => void> = []

  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { hostname: 'example.com', pathname: '/lecture', search: '' },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    },
  })
  Object.defineProperty(globalThis, 'clearTimeout', { configurable: true, value: () => {} })
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ visibility: 'visible' }),
  })
  Object.defineProperty(globalThis, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(globalThis, 'innerHeight', { configurable: true, value: 720 })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      hidden: false,
      fullscreenElement: null,
      documentElement: new MockEl('html'),
      createElement: (tag: string) => new MockEl(tag),
    },
  })
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        sendMessage(msg: { type: string; data: { text?: string; group?: string } }) {
          if (msg.type === 'translate') {
            sent.push({ text: msg.data.text ?? '', group: msg.data.group ?? '' })
            return new Promise((resolve) => {
              resolvers.push((translated) => resolve({ ok: true, value: { text: translated } }))
            })
          }
          return Promise.resolve({ ok: true, value: true })
        },
      },
    },
  })

  try {
    const { Voice } = await import('../../src/content/voice')
    const media = Object.assign(new MockEl('video'), {
      currentSrc: 'https://example.com/lecture.mp4',
      srcObject: null,
      mediaKeys: null,
    })
    const voice = new Voice(
      media as unknown as HTMLMediaElement,
      { ...defaults(), target: 'zh-CN', mode: 'only' },
      undefined,
      () => {},
      () => undefined,
    )
    const internal = voice as unknown as {
      receive: (data: { text?: string; final?: boolean; epoch?: number }) => void
      reset: () => void
      committedWords: string[]
      previous: string
    }
    const resolveNext = async (translated: string) => {
      resolvers.shift()!(translated)
      await new Promise((r) => setTimeout(r, 0))
    }
    const flushAll = async (prefix = '译文') => {
      let i = 1
      while (resolvers.length > 0) {
        await resolveNext(`${prefix}${i++}`)
      }
    }
    await run({ voice, internal, sent, flushAll, resolveNext })
    voice.stop()
  } finally {
    Object.defineProperty(globalThis, 'clearTimeout', {
      configurable: true,
      value: prevClearTimeout,
    })
    if (prev.location === undefined) delete (globalThis as { location?: Location }).location
    else Object.defineProperty(globalThis, 'location', { configurable: true, value: prev.location })
    if (prev.document === undefined) delete (globalThis as { document?: Document }).document
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: prev.document })
    if (prev.window === undefined) delete (globalThis as { window?: Window }).window
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: prev.window })
    if (prev.chrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
    else Object.defineProperty(globalThis, 'chrome', { configurable: true, value: prev.chrome })
    if (prev.getComputedStyle === undefined)
      delete (globalThis as { getComputedStyle?: typeof getComputedStyle }).getComputedStyle
    else
      Object.defineProperty(globalThis, 'getComputedStyle', {
        configurable: true,
        value: prev.getComputedStyle,
      })
    Object.defineProperty(globalThis, 'innerWidth', {
      configurable: true,
      value: prev.innerWidth,
    })
    Object.defineProperty(globalThis, 'innerHeight', {
      configurable: true,
      value: prev.innerHeight,
    })
  }
}

test('Voice chunks 38-word uninterrupted transcripts across segments without dropping leading words and resets committedWords on final and seek', async () => {
  await withVoiceHarness(async ({ voice, internal, sent, resolveNext }) => {
    const words38 = Array.from({ length: 38 }, (_, i) => `word${i + 1}`)
    internal.receive({ text: words38.join(' '), final: true, epoch: 0 })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].text, words38.slice(0, 24).join(' '))
    assert.deepEqual(internal.committedWords, [], 'committedWords must reset after final transcript')

    // Resolving the first segment immediately dispatches the trailing 14 words
    await resolveNext('第一段译文')
    assert.equal(sent.length, 2)
    assert.equal(sent[1].text, words38.slice(24).join(' '))
    assert.deepEqual(
      sent.flatMap((item) => item.text.split(' ')),
      words38,
      'all 38 words including word1..word8 must be sent across segments',
    )
    await resolveNext('第二段译文')

    // Interim transcript crossing 24 words records committedWords, and reset() clears it
    const next30 = Array.from({ length: 30 }, (_, i) => `next${i + 1}`)
    internal.receive({ text: next30.join(' '), final: false, epoch: 0 })
    assert.deepEqual(internal.committedWords, next30.slice(0, 24))
    assert.equal(internal.previous, next30.slice(0, 24).join(' '))
    internal.reset()
    assert.deepEqual(internal.committedWords, [], 'committedWords must reset on media seek')

    // stop() also clears committedWords
    internal.receive({ text: next30.join(' '), final: false, epoch: 1 })
    assert.deepEqual(internal.committedWords, next30.slice(0, 24))
    voice.stop()
    assert.deepEqual(internal.committedWords, [], 'committedWords must reset on stop')
  })
})

test('Voice aligns revised hypotheses on prefix expansion, full-tail contraction, mid-sentence contraction, and multi-chunk utterances', async () => {
  await withVoiceHarness(async ({ internal, sent, flushAll }) => {
    const base = Array.from({ length: 24 }, (_, i) => `seg${i + 1}`)

    // 1. Prefix expansion (+2 words) after commit does not duplicate committed words
    internal.receive({ text: [...base, 'draft1', 'draft2'].join(' '), final: false, epoch: 0 })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].text, base.join(' '))
    await flushAll()

    // Empty/whitespace hypothesis after commit does not clear committedWords or emit captions
    internal.receive({ text: '   ', final: false, epoch: 0 })
    assert.deepEqual(internal.committedWords, base)
    assert.equal(sent.length, 1)

    const expandedFinal = [
      ...base.slice(0, 10),
      'going',
      'to',
      ...base.slice(10),
      'tail1',
      'tail2',
      'tail3',
    ]
    internal.receive({ text: expandedFinal.join(' '), final: true, epoch: 0 })
    assert.equal(sent.length, 2)
    assert.equal(sent[1].text, 'tail1 tail2 tail3')
    assert.deepEqual(internal.committedWords, [])
    await flushAll()

    // 2. Full-tail contraction (-3 words, final shorter than 24) still emits trailing uncommitted words
    const base2 = Array.from({ length: 24 }, (_, i) => `b${i + 1}`)
    internal.receive({ text: [...base2, 'extra1', 'extra2'].join(' '), final: false, epoch: 0 })
    assert.equal(sent.length, 3)
    assert.equal(sent[2].text, base2.join(' '))
    await flushAll()

    const fullTailContracted = [...base2.slice(0, 5), ...base2.slice(8), 'end1', 'end2']
    assert.equal(fullTailContracted.length, 23)
    internal.receive({ text: fullTailContracted.join(' '), final: true, epoch: 0 })
    assert.equal(sent.length, 4)
    assert.equal(sent[3].text, 'end1 end2')
    await flushAll()

    // 3. Mid-sentence contraction (-2 words) does not skip uncommitted words
    const base3 = Array.from({ length: 24 }, (_, i) => `c${i + 1}`)
    internal.receive({ text: [...base3, 'hold1', 'hold2'].join(' '), final: false, epoch: 0 })
    assert.equal(sent.length, 5)
    assert.equal(sent[4].text, base3.join(' '))
    await flushAll()

    const midContracted = [
      ...base3.slice(0, 12),
      ...base3.slice(14),
      'uncommitted1',
      'uncommitted2',
      'uncommitted3',
      'uncommitted4',
    ]
    internal.receive({ text: midContracted.join(' '), final: true, epoch: 0 })
    assert.equal(sent.length, 6)
    assert.equal(sent[5].text, 'uncommitted1 uncommitted2 uncommitted3 uncommitted4')
    await flushAll()

    // 4. Multi-chunk alignment (>48 words) with expansion in chunk 1 and contraction in chunk 2
    const chunk1 = Array.from({ length: 24 }, (_, i) => `k${i + 1}`)
    const chunk2 = Array.from({ length: 24 }, (_, i) => `k${i + 25}`)
    const tail = ['finish1', 'finish2', 'finish3', 'finish4']

    internal.receive({ text: [...chunk1, 'k25', 'k26'].join(' '), final: false, epoch: 0 })
    assert.equal(sent.length, 7)
    assert.equal(sent[6].text, chunk1.join(' '))
    await flushAll()

    // Chunk 1 expands by +1 word while chunk 2 completes and commits
    const partial2 = [
      ...chunk1.slice(0, 6),
      'added1',
      ...chunk1.slice(6),
      ...chunk2,
      'finish1',
      'finish2',
    ]
    internal.receive({ text: partial2.join(' '), final: false, epoch: 0 })
    assert.equal(sent.length, 8)
    assert.equal(sent[7].text, chunk2.join(' '))
    assert.equal(internal.committedWords.length, 48)
    await flushAll()

    // Final keeps chunk 1 expansion (+1) and contracts 2 words in chunk 2 (-2)
    const multiFinal = [
      ...chunk1.slice(0, 6),
      'added1',
      ...chunk1.slice(6),
      ...chunk2.slice(0, 10),
      ...chunk2.slice(12),
      ...tail,
    ]
    internal.receive({ text: multiFinal.join(' '), final: true, epoch: 0 })
    assert.equal(sent.length, 9)
    assert.equal(sent[8].text, tail.join(' '))
    assert.deepEqual(internal.committedWords, [])
    await flushAll()
  })
})
