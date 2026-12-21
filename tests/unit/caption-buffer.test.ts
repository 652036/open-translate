import test from 'node:test'
import assert from 'node:assert/strict'
import { CaptionBuffer, upcoming, cueText } from '../../src/content/caption-buffer'
import { defaults, type Settings } from '../../src/shared/settings'
import type { Batch, Message } from '../../src/shared/messages'
import { contextExcerpt } from '../../src/shared/text'
import { buildRequest } from '../../src/background/provider'
import { TranslatorQueue } from '../../src/background/queue'

function cue(startTime: number, endTime: number, text = 'Line') {
  return { startTime, endTime, text } as VTTCue
}
function track(cues: TextTrackCue[], activeCues: TextTrackCue[] = []) {
  return { mode: 'showing', kind: 'subtitles', cues, activeCues } as unknown as TextTrack
}

test('Lookahead uses a bounded search and reads no historical cue text', () => {
  const count = 100000
  let reads = 0
  const list = new Proxy(
    { length: count },
    {
      get(target, key) {
        if (key === 'length') return target.length
        const start = Number(key)
        reads++
        return {
          startTime: start,
          endTime: start + 0.8,
          get text() {
            return assert.fail('No transcript access')
          },
        }
      },
    },
  ) as unknown as TextTrackCue[]
  const result = upcoming(track(list), 87000.1)
  assert.deepEqual(
    result.map((c) => c.startTime),
    [87001, 87002, 87003],
  )
  assert.ok(reads <= 25)
})

test('Lookahead skips simultaneous speakers, stops at 10 seconds and tolerates unreadable cues', () => {
  const near = cue(2, 4)
  assert.deepEqual(upcoming(track([near, cue(5, 8), cue(7, 9)]), 0), [near])
  assert.deepEqual(upcoming(track([near], [cue(0, 3)]), 1), [])
  const edge = cue(10, 11)
  assert.deepEqual(upcoming(track([edge, cue(11, 13)]), 0), [edge])
  const blocked = track([])
  Object.defineProperty(blocked, 'cues', {
    get() {
      throw new Error('unavailable')
    },
  })
  assert.deepEqual(upcoming(blocked, 2), [])
  assert.equal(cueText(cue(0, 1, ' <b>Hello</b>    world ')), 'Hello world')
  const inaccessible = cue(0, 1)
  inaccessible.getCueAsHTML = () => {
    throw new Error('unavailable')
  }
  assert.equal(cueText(inaccessible), '')
})

test('CaptionBuffer forwards webPrevious under pageContext, matches take(), and shares TranslatorQueue cache keys with live cues', async () => {
  const savedChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  const sent: Batch[] = []
  let remoteCalls = 0
  const queue = new TranslatorQueue(async (job) => {
    remoteCalls++
    return { text: `译:${job.previous ?? ''}|${job.text}` }
  })
  const settings: Settings = {
    ...defaults(),
    provider: 'openai',
    captionPreload: true,
    profiles: { openai: { pageContext: true } },
  }

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {
        sendMessage: async (message: Message) => {
          if (message.type !== 'translate') return { ok: true, value: true }
          const data = message.data as Batch
          sent.push(data)
          const profile = settings.profiles[data.provider]
          const previous = contextExcerpt(
            profile?.pageContext && data.webPrevious,
            settings.glossary,
            data.target,
          )
          const value = await queue.translateWithSource(
            {
              provider: data.provider,
              profile,
              key: 'TEST_KEY',
              source: data.source,
              target: data.target,
              text: data.text,
              previous,
              tone: settings.tone,
              realtime: data.realtime === true,
              senses: data.senses,
            },
            data.hint,
            settings,
            new AbortController().signal,
          )
          return { ok: true, value }
        },
      },
    },
  })

  try {
    const first = cue(2, 4, 'The rocket cleared the tower.')
    const second = cue(5, 7, 'It pitched downrange smoothly.')
    const video = {
      paused: false,
      ended: false,
      seeking: false,
      playbackRate: 1,
      duration: 60,
      currentTime: 0.5,
    } as unknown as HTMLVideoElement
    const t = Object.assign(track([first, second]), { language: 'en' })
    const buffer = new CaptionBuffer()

    buffer.fill(video, t, settings, 'Ignition sequence started.')
    assert.equal(sent.length, 2)
    assert.equal(sent[0].webPrevious, 'Ignition sequence started.')
    assert.equal(sent[1].webPrevious, 'The rocket cleared the tower.')

    // Preloaded entries hit take() with matching threaded previous
    const hit1 = buffer.take(first, 'The rocket cleared the tower.', 'en', 'Ignition sequence started.')
    assert.ok(hit1)
    assert.equal(await hit1.result, '译:Ignition sequence started.|The rocket cleared the tower.')

    const hit2 = buffer.take(
      second,
      'It pitched downrange smoothly.',
      'en',
      'The rocket cleared the tower.',
    )
    assert.ok(hit2)
    assert.equal(await hit2.result, '译:The rocket cleared the tower.|It pitched downrange smoothly.')
    assert.equal(remoteCalls, 2)

    // Live cue with the same previous hits the same TranslatorQueue cache entry (no extra remote call)
    const livePrev = contextExcerpt('The rocket cleared the tower.', settings.glossary, settings.target)
    const cached = await queue.translateWithSource(
      {
        provider: 'openai',
        profile: settings.profiles.openai,
        key: 'TEST_KEY',
        source: settings.source,
        target: settings.target,
        text: 'It pitched downrange smoothly.',
        previous: livePrev,
        tone: settings.tone,
        realtime: true,
      },
      'en',
      settings,
      new AbortController().signal,
    )
    assert.equal(cached.text, '译:The rocket cleared the tower.|It pitched downrange smoothly.')
    assert.equal(remoteCalls, 2)

    // buildRequest wraps LLM JSON { previous, text } and populates DeepL context
    const openaiReq = buildRequest({
      provider: 'openai',
      key: 'TEST_KEY',
      source: 'en',
      target: 'zh-CN',
      text: sent[1].text,
      previous: livePrev,
      tone: 'natural',
    })
    assert.deepEqual(JSON.parse(JSON.parse(openaiReq.init.body as string).messages[1].content), {
      previous: 'The rocket cleared the tower.',
      text: 'It pitched downrange smoothly.',
    })
    const deeplReq = buildRequest({
      provider: 'deepl',
      key: 'TEST_KEY',
      source: 'en',
      target: 'zh-CN',
      text: sent[1].text,
      previous: livePrev,
      tone: 'natural',
    })
    assert.equal(JSON.parse(deeplReq.init.body as string).context, 'The rocket cleared the tower.')

    // When pageContext is disabled, webPrevious is stripped and providers receive zero prior context
    sent.length = 0
    const disabled = { ...settings, profiles: { openai: { pageContext: false } } }
    buffer.fill(video, t, disabled, 'Ignition sequence started.')
    assert.equal(sent.length, 2)
    assert.equal(sent[0].webPrevious, undefined)
    assert.equal(sent[1].webPrevious, undefined)
    const bareOpenai = buildRequest({
      provider: 'openai',
      key: 'TEST_KEY',
      source: 'en',
      target: 'zh-CN',
      text: sent[1].text,
      previous: undefined,
      tone: 'natural',
    })
    assert.equal(JSON.parse(bareOpenai.init.body as string).messages[1].content, sent[1].text)
    const bareDeepl = buildRequest({
      provider: 'deepl',
      key: 'TEST_KEY',
      source: 'en',
      target: 'zh-CN',
      text: sent[1].text,
      previous: undefined,
      tone: 'natural',
    })
    assert.equal(JSON.parse(bareDeepl.init.body as string).context, undefined)
    buffer.clear()
  } finally {
    if (savedChrome) Object.defineProperty(globalThis, 'chrome', savedChrome)
    else delete (globalThis as Record<string, unknown>).chrome
  }
})
