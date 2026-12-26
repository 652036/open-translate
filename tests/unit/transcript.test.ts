import assert from 'node:assert/strict'
import test from 'node:test'
import { h, render } from 'preact'
import { defaults } from '../../src/shared/settings'
import type { Config, PageState } from '../../src/shared/messages'
import { plainDocument } from '../../src/documents/plain'
import {
  MAX_TRANSCRIPT_ENTRIES,
  TranscriptLog,
  canSeekEntry,
  formatDisplayTimestamp,
  formatSrtTimestamp,
  formatVttTimestamp,
  seekEntry,
  serializeTranscript,
} from '../../src/content/transcript'
import { installChromeFake } from './helpers/chrome'
import { flush, installHappyDOM, trustedEvent } from './helpers/happy-dom'

test('TranscriptLog records, coalesces rolling keys, caps at 2000 entries, filters, and clears', () => {
  const log = new TranscriptLog()
  let notifications = 0
  const unsub = log.subscribe(() => {
    notifications++
  })

  // Empty record ignored
  assert.equal(
    log.record({ key: 'empty', source: '   ', translation: '', origin: 'captions' }),
    undefined,
  )
  assert.equal(log.count, 0)

  // Rolling updates with the same key coalesce in-place and preserve original id/mediaTime/wallTime
  const first = log.record({
    key: 'cap-1',
    source: 'Hello',
    translation: '你好',
    origin: 'captions',
    mediaTime: 12.5,
    wallTime: 1_700_000_000_000,
  })!
  const updated = log.record({
    key: 'cap-1',
    source: 'Hello everyone',
    translation: '大家好',
    origin: 'captions',
    mediaTime: 14.0,
    mediaEnd: 16.0,
    wallTime: 1_700_000_001_500,
  })!
  assert.equal(log.count, 1)
  assert.equal(updated.id, first.id)
  assert.equal(updated.source, 'Hello everyone')
  assert.equal(updated.translation, '大家好')
  assert.equal(updated.mediaTime, 12.5)
  assert.equal(updated.mediaEnd, 16.0)
  assert.equal(updated.wallTime, 1_700_000_000_000)

  // Distinct key appends
  log.record({
    key: 'voice:s1:1',
    source: 'Welcome to the lecture.',
    translation: '欢迎来到讲座。',
    origin: 'voice',
    mediaTime: 20.25,
    wallTime: 1_700_000_008_000,
  })
  assert.equal(log.count, 2)

  // Keyword filter matches both source and translation case-insensitively
  assert.equal(log.filter('LECTURE').length, 1)
  assert.equal(log.filter('大家好').length, 1)
  assert.equal(log.filter('nonexistent').length, 0)
  assert.equal(log.filter('').length, 2)

  // Clear removes all entries and notifies
  const beforeClear = notifications
  log.clear()
  assert.equal(log.count, 0)
  assert.equal(log.entries().length, 0)
  assert.ok(notifications > beforeClear)

  // Cap at MAX_TRANSCRIPT_ENTRIES (2000) drops oldest entries
  assert.equal(MAX_TRANSCRIPT_ENTRIES, 2000)
  for (let i = 0; i < MAX_TRANSCRIPT_ENTRIES + 25; i++) {
    log.record({
      key: `k-${i}`,
      source: `Line ${i}`,
      translation: `第 ${i} 行`,
      origin: 'captions',
      mediaTime: i,
    })
  }
  assert.equal(log.count, MAX_TRANSCRIPT_ENTRIES)
  assert.equal(log.entries()[0].source, 'Line 25')
  assert.equal(log.entries()[log.count - 1].source, `Line ${MAX_TRANSCRIPT_ENTRIES + 24}`)

  unsub()
})

test('serializeTranscript produces valid SRT, VTT, and TXT outputs compatible with plainDocument', () => {
  assert.equal(formatSrtTimestamp(3661.25), '01:01:01,250')
  assert.equal(formatVttTimestamp(3661.25), '01:01:01.250')

  const log = new TranscriptLog()
  log.record({
    key: 'c1',
    source: 'First line --> check',
    translation: '第一行译文',
    origin: 'captions',
    mediaTime: 1.5,
    mediaEnd: 4.2,
    wallTime: 1_700_000_000_000,
  })
  log.record({
    key: 'c2',
    source: 'Second line of dialogue.',
    translation: '第二行对话。',
    origin: 'voice',
    mediaTime: 6.0,
    wallTime: 1_700_000_005_000,
  })
  const entries = log.entries()
  assert.equal(formatDisplayTimestamp(entries[0]), '00:01')

  // SRT dual
  const srtDual = serializeTranscript(entries, 'srt', 'dual')
  assert.equal(srtDual.mime, 'application/x-subrip;charset=utf-8')
  assert.equal(srtDual.extension, 'srt')
  assert.match(srtDual.content, /^1\n00:00:01,500 --> 00:00:04,200\nFirst line → check\n第一行译文/)
  assert.doesNotMatch(srtDual.content, /First line --> check/)
  const parsedSrt = plainDocument(srtDual.content, 'srt')
  assert.equal(parsedSrt.rows.length, 2)
  assert.ok(parsedSrt.rows[0].source.includes('First line → check'))
  assert.ok(parsedSrt.rows[0].source.includes('第一行译文'))

  // VTT dual
  const vttDual = serializeTranscript(entries, 'vtt', 'dual')
  assert.equal(vttDual.mime, 'text/vtt;charset=utf-8')
  assert.equal(vttDual.extension, 'vtt')
  assert.ok(vttDual.content.startsWith('WEBVTT\n\n'))
  assert.match(vttDual.content, /00:00:01\.500 --> 00:00:04\.200/)
  const parsedVtt = plainDocument(vttDual.content, 'vtt')
  assert.equal(parsedVtt.rows.length, 2)
  assert.ok(parsedVtt.rows[1].source.includes('Second line of dialogue.'))

  // SRT translation-only
  const srtOnly = serializeTranscript(entries, 'srt', 'only')
  assert.ok(!srtOnly.content.includes('Second line of dialogue.'))
  assert.ok(srtOnly.content.includes('第二行对话。'))
  assert.equal(plainDocument(srtOnly.content, 'srt').rows.length, 2)

  // TXT dual & only
  const txtDual = serializeTranscript(entries, 'txt', 'dual')
  assert.equal(txtDual.mime, 'text/plain;charset=utf-8')
  assert.ok(txtDual.content.includes('[00:01] First line --> check\n第一行译文'))
  const txtOnly = serializeTranscript(entries, 'txt', 'only')
  assert.ok(txtOnly.content.includes('[00:06] 第二行对话。'))
  assert.ok(!txtOnly.content.includes('Second line of dialogue.'))

  // Wall-clock fallback when mediaTime is absent (e.g. meeting captions)
  const meetingLog = new TranscriptLog()
  meetingLog.record({
    key: 'm1',
    source: 'Meeting started.',
    translation: '会议开始。',
    origin: 'captions',
    wallTime: 1_700_000_000_000,
  })
  meetingLog.record({
    key: 'm2',
    source: 'Agenda item one.',
    translation: '议程第一项。',
    origin: 'captions',
    wallTime: 1_700_000_004_000,
  })
  const meetingVtt = serializeTranscript(meetingLog.entries(), 'vtt', 'dual')
  assert.match(meetingVtt.content, /00:00:00\.000 --> 00:00:04\.000/)
  assert.equal(plainDocument(meetingVtt.content, 'vtt').rows.length, 2)
})

test('Captions records native TextTrack cues and coalesces rolling DOM captions into TranscriptLog', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/watch' })
  const chromeEnv = installChromeFake()
  try {
    const translations: Record<string, string> = {
      'Hello world': '你好世界',
      'Hello world today': '今天你好世界',
      'Completely different sentence.': '完全不同的句子。',
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data?: { text?: string } }
      if (m.type === 'translate') {
        const text = m.data?.text ?? ''
        return { ok: true, value: { text: translations[text] ?? `译:${text}` } }
      }
      return { ok: true, value: true }
    })

    document.body.innerHTML = `
      <div class="html5-video-player">
        <video id="v" src="https://example.com/v.mp4"></video>
        <div class="ytp-caption-window-container">
          <span class="ytp-caption-segment" id="cap">Hello world</span>
        </div>
      </div>
    `
    const video = document.getElementById('v') as HTMLVideoElement
    const cap = document.getElementById('cap') as HTMLElement
    Object.defineProperty(video, 'currentSrc', {
      value: 'https://example.com/v.mp4',
      configurable: true,
    })
    Object.defineProperty(video, 'paused', { value: false, configurable: true })
    Object.defineProperty(video, 'ended', { value: false, configurable: true })
    Object.defineProperty(video, 'muted', { value: false, configurable: true })
    Object.defineProperty(video, 'volume', { value: 1, configurable: true })
    video.currentTime = 15
    video.getBoundingClientRect = () => new DOMRect(0, 0, 800, 450)
    cap.getBoundingClientRect = () => new DOMRect(100, 380, 600, 40)

    const { Captions } = await import('../../src/content/captions')
    const log = new TranscriptLog()
    const captions = new Captions(
      { ...defaults('en-US'), target: 'zh-CN' },
      () => {},
      () => undefined,
      () => {},
      log,
    )
    captions.setMode('manual')
    await new Promise((r) => setTimeout(r, 90))
    await flush(5)
    assert.equal(log.count, 1)
    assert.equal(log.entries()[0].source, 'Hello world')
    assert.equal(log.entries()[0].translation, '你好世界')
    assert.equal(log.entries()[0].mediaTime, 15)

    // Rolling update should coalesce into the SAME entry (count remains 1)
    video.currentTime = 16.2
    cap.textContent = 'Hello world today'
    await new Promise((r) => setTimeout(r, 380))
    await flush(5)
    assert.equal(log.count, 1)
    assert.equal(log.entries()[0].source, 'Hello world today')
    assert.equal(log.entries()[0].translation, '今天你好世界')
    assert.equal(log.entries()[0].mediaTime, 15)

    // Distinct sentence appends as a second entry
    video.currentTime = 21
    cap.textContent = 'Completely different sentence.'
    await new Promise((r) => setTimeout(r, 120))
    await flush(5)
    assert.equal(log.count, 2)
    assert.equal(log.entries()[1].source, 'Completely different sentence.')
    assert.equal(log.entries()[1].translation, '完全不同的句子。')
    assert.equal(log.entries()[1].mediaTime, 21)

    captions.setMode('off')
    // Turning captions off retains logged entries
    assert.equal(log.count, 2)
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Voice records committed utterances and retains them after clearCaption and finish', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/audio' })
  const chromeEnv = installChromeFake()
  try {
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string; data?: { text?: string } }
      if (m.type === 'translate') {
        return { ok: true, value: { text: `译:${m.data?.text ?? ''}` } }
      }
      return { ok: true, value: true }
    })

    const video = document.createElement('video')
    Object.defineProperty(video, 'currentSrc', {
      value: 'https://example.com/a.mp4',
      configurable: true,
    })
    video.currentTime = 42.5
    video.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360)
    document.body.append(video)

    const { Voice } = await import('../../src/content/voice')
    const log = new TranscriptLog()
    const voice = new Voice(
      video,
      { ...defaults('en-US'), target: 'zh-CN', mode: 'dual' },
      undefined,
      () => {},
      () => undefined,
      () => {},
      log,
    )

    // Access private receive / clearCaption / finish for deterministic testing
    const v = voice as unknown as {
      ready: boolean
      epoch: number
      receive: (data: Record<string, unknown>) => void
      clearCaption: (cancel?: boolean) => void
      finish: () => void
    }
    v.ready = true

    // Partial (non-committed) utterance should NOT be logged yet
    v.receive({ epoch: 0, text: 'hello there', final: false })
    await flush(5)
    assert.equal(log.count, 0)

    // Final committed utterance records into transcript log
    v.receive({ epoch: 0, text: 'hello there friends', final: true })
    await flush(5)
    assert.equal(log.count, 1)
    assert.equal(log.entries()[0].origin, 'voice')
    assert.equal(log.entries()[0].source, 'hello there friends')
    assert.equal(log.entries()[0].translation, '译:hello there friends')
    assert.equal(log.entries()[0].mediaTime, 42.5)

    // clearCaption and finish/stop must retain logged entries
    v.clearCaption(true)
    v.finish()
    voice.stop()
    assert.equal(log.count, 1)
    assert.equal(log.entries()[0].source, 'hello there friends')
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})

test('Overlay transcript drawer supports search, mode toggle, click-to-seek, copy, export, clear, and CaptionAnchor avoidance', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/lecture' })
  const chromeEnv = installChromeFake()
  const origCreateURL = URL.createObjectURL
  const origRevokeURL = URL.revokeObjectURL
  try {
    document.title = 'Algorithms Lecture 1'
    const video = document.createElement('video')
    Object.defineProperty(video, 'duration', { value: 300, configurable: true })
    video.currentTime = 0
    document.body.append(video)

    const log = new TranscriptLog()
    log.record({
      key: 'c1',
      source: 'Dynamic programming reduces redundant work.',
      translation: '动态规划减少重复计算。',
      origin: 'captions',
      media: video,
      mediaTime: 75,
    })
    log.record({
      key: 'v1',
      source: 'Memoization caches subproblem answers.',
      translation: '记忆化缓存子问题答案。',
      origin: 'voice',
      media: video,
      mediaTime: 120,
    })

    const { Overlay } = await import('../../src/content/overlay')
    const { CaptionAnchor } = await import('../../src/content/media')

    const overlay = new Overlay(defaults('en-US'))
    const root = dom.closedRoots.get(overlay.host)!
    let drawerChanges = 0
    overlay.setTranscript(log, () => {
      drawerChanges++
    })

    // Toggle open
    assert.equal(overlay.transcriptOpen, false)
    assert.equal(overlay.toggleTranscript(), true)
    assert.equal(overlay.transcriptOpen, true)
    assert.equal(drawerChanges, 1)

    const drawer = root.querySelector('.drawer') as HTMLElement
    assert.ok(drawer)
    assert.equal(root.querySelectorAll('.drawer-item').length, 2)

    // Pointerdown outside overlay must NOT close the drawer
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    assert.equal(overlay.transcriptOpen, true)

    // Search filters visible entries in real time
    const search = root.querySelector('.drawer-search') as HTMLInputElement
    search.value = 'memoization'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    assert.equal(root.querySelectorAll('.drawer-item').length, 1)
    assert.equal(root.querySelector('.drawer-badge')?.textContent, '1/2')

    // Clear search
    search.value = ''
    search.dispatchEvent(new Event('input', { bubbles: true }))
    assert.equal(root.querySelectorAll('.drawer-item').length, 2)

    // Bilingual vs translation-only toggle
    const segButtons = [...root.querySelectorAll('.drawer-seg button')] as HTMLButtonElement[]
    assert.equal(root.querySelectorAll('.drawer-src').length, 2)
    segButtons[1].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(root.querySelectorAll('.drawer-src').length, 0)
    segButtons[0].dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(root.querySelectorAll('.drawer-src').length, 2)

    // Click-to-seek on connected video
    const firstTimeBtn = root.querySelector('.drawer-item .drawer-time') as HTMLButtonElement
    assert.equal(canSeekEntry(log.entries()[0]), true)
    firstTimeBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(video.currentTime, 75)

    // Copy to clipboard
    let copiedText = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(value: string) {
          copiedText = value
        },
      },
      configurable: true,
    })
    const barButtons = [...root.querySelectorAll('.drawer-bar > button')] as HTMLButtonElement[]
    const copyBtn = barButtons[0]
    copyBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    await flush(5)
    assert.ok(copiedText.includes('Dynamic programming'))
    assert.ok(copiedText.includes('动态规划'))

    // Export menu downloads valid SRT
    const createdBlobs: Blob[] = []
    URL.createObjectURL = (obj: Blob | MediaSource) => {
      if (obj instanceof Blob) createdBlobs.push(obj)
      return 'blob:transcript-test'
    }
    URL.revokeObjectURL = () => {}

    const exportBtn = root.querySelector('.drawer-export > button') as HTMLButtonElement
    exportBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    const srtItem = root.querySelector('.drawer-menu button[data-format=srt]') as HTMLButtonElement
    srtItem.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(createdBlobs.length, 1)
    assert.equal(createdBlobs[0].type, 'application/x-subrip;charset=utf-8')
    const srtText = await createdBlobs[0].text()
    assert.equal(plainDocument(srtText, 'srt').rows.length, 2)

    // CaptionAnchor avoids overlapping a right-docked drawer
    const capHost = document.createElement('div')
    const capLine = document.createElement('div')
    const anchor = new CaptionAnchor(capHost, capLine)
    anchor.place(
      video,
      new DOMRect(0, 0, 1280, 720),
      100,
      () => undefined,
      'captions',
      undefined,
      () => new DOMRect(912, 8, 360, 704),
    )
    const placedWidth = Number.parseFloat(capHost.style.getPropertyValue('width'))
    assert.ok(placedWidth <= 904, `expected caption width <= 904, got ${placedWidth}`)
    anchor.remove()

    // Disconnected media no longer seeks
    video.remove()
    assert.equal(canSeekEntry(log.entries()[0]), false)
    assert.equal(seekEntry(log.entries()[0]), false)

    // Clear removes all stored entries
    const clearBtn = barButtons[1]
    clearBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(log.count, 0)
    assert.ok(root.querySelector('.drawer-empty'))
  } finally {
    URL.createObjectURL = origCreateURL
    URL.revokeObjectURL = origRevokeURL
    chromeEnv.restore()
    await dom.restore()
  }
})

test('mountPage transcript action and Popup/Userscript triggers work without requiring provider consent', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/video' })
  const chromeEnv = installChromeFake()
  try {
    const config: Config = {
      settings: { ...defaults('en-US'), floating: true, subtitles: false },
      approved: false,
      configured: [],
    }
    chromeEnv.setRuntimeSendHandler((msg) => {
      const m = msg as { type: string }
      if (m.type === 'config') return { ok: true, value: structuredClone(config) }
      return { ok: true, value: true }
    })

    const { mountPage } = await import('../../src/content/page')
    let confirmCalled = 0
    const action = await mountPage({
      confirm: () => {
        confirmCalled++
      },
    })
    assert.ok(action)

    // Toggle transcript drawer via action without provider approval
    const opened = await action('transcript')
    assert.equal(opened.transcriptOpen, true)
    assert.equal(opened.transcript, 0)
    assert.equal(confirmCalled, 0)

    const closed = await action('transcript')
    assert.equal(closed.transcriptOpen, false)

    // Verify Userscript Dock and Quick render transcript trigger when entries > 0
    const prevUpdate = Object.getOwnPropertyDescriptor(globalThis, '__OT_UPDATE__')
    Object.defineProperty(globalThis, '__OT_UPDATE__', {
      value: {
        name: 'Open Translate',
        namespace: 'https://github.com/652036/open-translate',
        version: '0.7.3',
        metaURL: 'https://example.com/open-translate.meta.js',
        downloadURL: 'https://example.com/open-translate.user.js',
      },
      configurable: true,
      writable: true,
    })
    const { Session } = await import('../../src/ui/common')
    const { Dock, getDock } = await import('../../src/userscript/dock')
    const { Quick } = await import('../../src/userscript/quick')

    const container = document.createElement('div')
    document.body.append(container)
    const page: PageState = {
      running: false,
      total: 0,
      done: 0,
      failed: 0,
      captions: false,
      transcript: 3,
      transcriptOpen: false,
      blocked: false,
      scope: 'article',
      host: 'example.com',
    }
    let dockTriggered = 0
    let quickAction = ''
    const sessionValue = {
      config,
      s: config.settings,
      t: (_zh: string, en: string) => en,
      save: async () => config,
      reload: async () => config,
      toast: () => {},
      error: () => {},
    }

    render(
      h(
        Session.Provider,
        { value: sessionValue },
        h('div', null, [
          h(Dock, {
            key: 'dock',
            options: getDock(),
            update: () => {},
            page,
            toggle: () => {},
            onTranscript: () => {
              dockTriggered++
            },
            panel: () => {},
            close: () => {},
            opened: false,
            height: 720,
            center: 360,
          }),
          h(Quick, {
            key: 'quick',
            page,
            run: (a) => {
              quickAction = a
            },
            open: () => {},
          }),
        ]),
      ),
      container,
    )
    await flush(5)

    const dockBtn = container.querySelector(
      '.ot-tools button[aria-label="Transcript"]',
    ) as HTMLButtonElement
    assert.ok(dockBtn, 'Dock should render transcript trigger button')
    dockBtn.dispatchEvent(trustedEvent(new MouseEvent('click', { bubbles: true })))
    assert.equal(dockTriggered, 1)

    const quickRow = [...container.querySelectorAll('.ot-quick .pref')].find((el) =>
      el.textContent?.includes('Transcript (3)'),
    )
    assert.ok(quickRow, 'Quick panel should render transcript row with entry count')
    const quickBtn = quickRow!.querySelector('button') as HTMLButtonElement
    quickBtn.click()
    assert.equal(quickAction, 'transcript')

    render(null, container)
    await flush(5)
    if (prevUpdate) Object.defineProperty(globalThis, '__OT_UPDATE__', prevUpdate)
    else delete (globalThis as Record<string, unknown>).__OT_UPDATE__
  } finally {
    chromeEnv.restore()
    await dom.restore()
  }
})
