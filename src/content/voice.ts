import { choose, type Settings, type Rule } from '../shared/settings'
import { cancel, newGroup, translate } from '../shared/messages'
import { compact, hasWords } from '../shared/text'
import { captionRow, CaptionAnchor, visibleRect, type ControlRect } from './media'
import { validSelector } from './segments'
import { englishModel, recognitionWorker, prepareWorklet } from './speech-engine'
import { SpeechPhrases, commitWordCount } from './speech-phrases'
import type { TranscriptLog } from './transcript'

type Player = HTMLMediaElement & {
  captureStream?: () => MediaStream
  mozCaptureStream?: () => MediaStream
}
type Answer = {
  boot?: boolean
  ready?: boolean
  error?: boolean
  flushed?: boolean
  text?: string
  final?: boolean
  epoch?: number
}
export function playableMedia(rule?: Rule) {
  if (rule?.exclude && !validSelector(rule.exclude)) return []
  return [...document.querySelectorAll<Player>('video,audio')].filter(
    (media) =>
      !media.srcObject &&
      !media.mediaKeys &&
      !!media.currentSrc &&
      visibleRect(media) &&
      !(rule?.exclude && media.closest(rule.exclude)),
  )
}
export function selectedMedia(rule?: Rule) {
  const all = playableMedia(rule)
  const playing = all.filter((media) => !media.paused && !media.ended)
  const audible = playing.filter((media) => !media.muted && media.volume > 0)
  const choices = audible.length ? audible : playing.length ? playing : all
  return choices.length === 1 ? choices[0] : undefined
}

// Live captions should catch up after a slow reply instead of replaying a backlog.
const captionLifetime = 6500
const maxPendingPhrases = 2

type Request = {
  receivedAt: number
  text: string
  context?: string
  utterance: number
  committed?: boolean
  mediaTime?: number
}

// One explicitly selected media element per session. No device capture, no
// tab recording, no audio upload and no automatic handoff to the next item.
export class Voice {
  private ctrl = new AbortController()
  private player: Player
  private src: string
  private path = location.pathname + location.search
  private stream?: MediaStream
  private processor?: ScriptProcessorNode
  private buffered = false
  private worklet?: AudioWorkletNode
  private context?: AudioContext
  private worker?: Worker
  private host = document.createElement('div')
  private status = document.createElement('button')
  private line = document.createElement('div')
  private anchor = new CaptionAnchor(this.host, this.line)
  private inFlight = ''
  private timer = 0
  private deadline = 0
  private expiry = 0
  private staleTimer = 0
  private epoch = 0
  private revision = 0
  private outstanding = 0
  private phrases = new SpeechPhrases()
  private cursor = 0
  private utterance = 1
  private previous = ''
  private dispatched = ''
  private activeText = ''
  private activeUtterance = 0
  private renderedTranslation = ''
  private renderedUtterance = 0
  private queued: Request[] = []
  private latest?: Request
  private lastError = 0
  private ready = false
  private finished = false
  private previousAt = 0
  private sessionId = newGroup()
  private recordedUtterances = new Set<number>()

  constructor(
    media: Player,
    private s: Settings,
    private rule: Rule | undefined,
    private close: (error?: string) => void,
    private control: ControlRect,
    private onError: (error: unknown) => void = () => {},
    private transcript?: TranscriptLog,
    private avoid?: ControlRect,
  ) {
    this.player = media
    this.src = media.currentSrc
    const host = this.host
    host.dataset.openTranslate = 'voice'
    host.translate = false
    host.style.cssText =
      'all:initial!important;left:0!important;top:0!important;pointer-events:none!important;z-index:2147483645!important;text-align:center!important'
    const root = host.attachShadow({ mode: 'closed' })
    this.line.dir = 'auto'
    this.line.style.cssText =
      'color:#fff;line-height:1.46;font-family:system-ui,sans-serif;font-weight:550;text-shadow:0 1px 1px #000;display:none'
    this.status.type = 'button'
    this.status.style.cssText =
      'display:block;margin:0 auto 4px;border:1px solid #fff3;color:white;background:#0a2724ed;pointer-events:auto;padding:3px 9px;cursor:pointer;border-radius:15px;font:12px/1.5 system-ui,sans-serif'
    this.status.setAttribute('aria-label', this.t('停止声音翻译', 'Stop audio translation'))
    this.status.onclick = (e) => {
      if (e.isTrusted) this.close()
    }
    root.append(this.status, this.line)
  }
  private t(zh: string, en: string) {
    return choose(this.s, zh, en)
  }
  private label(text: string) {
    this.status.textContent = '■  ' + text
  }
  private show(english: string, translation = '') {
    // Balance each language independently, including when the target reads RTL.
    const row = (text: string, lang: string) => {
      const block = document.createElement('span')
      block.dir = 'auto'
      block.lang = lang
      block.style.cssText =
        captionRow + 'margin-top:.16em;padding:.04em .44em;border-radius:6px;background:#071a19eb'
      block.textContent = text
      return block
    }
    this.line.replaceChildren()
    if (english) this.line.append(row(english, 'en'))
    if (translation) this.line.append(row(translation, this.s.target))
    const visible = !!(english || translation)
    this.line.style.display = visible ? 'block' : 'none'
    this.host.dataset.state = visible ? 'caption' : this.ready ? 'listening' : 'loading'
  }
  private get stopped() {
    return this.ctrl.signal.aborted
  }
  private valid() {
    const media = this.player
    return (
      !this.stopped &&
      !document.hidden &&
      media.isConnected &&
      !media.srcObject &&
      !media.mediaKeys &&
      media.currentSrc === this.src &&
      this.path === location.pathname + location.search &&
      (!this.rule?.exclude || !media.closest(this.rule.exclude)) &&
      !!visibleRect(media)
    )
  }
  private position() {
    if (!this.valid()) return this.close()
    const rect = this.player.getBoundingClientRect()
    const audio = this.player instanceof HTMLAudioElement || rect.height < 108
    this.anchor.place(
      this.player,
      rect,
      this.s.captionScale,
      this.control,
      audio ? 'audio' : 'voice',
      undefined,
      this.avoid,
    )
  }
  reposition() {
    if (!this.stopped) this.position()
  }
  private currentMediaTime() {
    return Number.isFinite(this.player.currentTime) ? this.player.currentTime : undefined
  }
  private recordUtterance(utterance: number, source: string, translation: string, mediaTime?: number) {
    if (!this.transcript) return
    this.recordedUtterances.add(utterance)
    this.transcript.record({
      key: `voice:${this.sessionId}:${utterance}`,
      source,
      translation,
      origin: 'voice',
      media: this.player,
      mediaTime,
    })
  }
  async start() {
    if (!this.valid()) return this.close('speechMedia')
    const media = this.player
    const signal = this.ctrl.signal
    const stop = () => this.close()
    window.addEventListener('pagehide', stop, { signal })
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) stop()
      },
      { signal },
    )
    for (const name of ['emptied', 'loadstart', 'encrypted', 'error'])
      media.addEventListener(name, stop, { signal })
    media.addEventListener('seeking', () => this.reset(), { signal })
    media.addEventListener('ended', () => this.finish(), { signal })
    media.addEventListener(
      'pause',
      () => {
        if (this.ready && !media.ended) this.label(this.t('已暂停', 'Paused'))
      },
      { signal },
    )
    media.addEventListener('playing', () => this.connect(), { signal })
    this.position()
    this.show('')
    this.label(this.t('准备英语识别', 'Preparing English'))
    this.timer = window.setInterval(() => this.position(), 240)
    this.deadline = window.setTimeout(() => this.close('speechUnavailable'), 15000)
    try {
      // Must be created on the user's click, even when the model is still loading.
      this.context = new AudioContext({ sampleRate: 16000 })
      if (this.context.sampleRate !== 16000) return this.close('speechUnavailable')
      await this.context.resume()
      if (this.stopped) return
      this.buffered = await prepareWorklet(this.context)
      if (!this.buffered && !this.context.createScriptProcessor) return this.close('speechUnavailable')
      if (this.stopped) return
      this.worker = await recognitionWorker(signal)
      this.worker.onerror = () => {
        if (!this.stopped) this.close('speechUnavailable')
      }
      this.worker.onmessage = ({ data }: { data: Answer }) => this.receive(data)
    } catch {
      if (!this.stopped) this.close('speechUnavailable')
    }
  }
  private async load() {
    clearTimeout(this.deadline)
    this.deadline = window.setTimeout(() => this.close('speechModel'), 200000)
    try {
      const data = await englishModel(this.ctrl.signal, (percent) => {
        const msg = this.t('下载英语包', 'English model') + ' ' + percent + '%'
        if (!this.status.textContent?.endsWith(msg)) this.label(msg)
      })
      if (this.stopped) return
      this.label(this.t('加载英语包', 'Loading English'))
      this.worker!.postMessage({ model: data }, [data])
    } catch {
      if (!this.stopped) this.close('speechModel')
    }
  }
  private connect() {
    if (!this.ready || !this.valid()) return
    if (this.finished) this.reset()
    const media = this.player
    if (media.paused || media.ended) return this.label(this.t('请播放媒体', 'Press play'))
    this.label(this.t('英语听译', 'English audio'))
    if (this.stream?.getAudioTracks().some((track) => track.readyState === 'live')) return
    this.disconnect()
    this.phrases.reset()
    try {
      const stream = (media.captureStream ?? media.mozCaptureStream)!.call(media)
      this.stream = stream
      for (const track of stream.getVideoTracks()) track.stop()
      const audio = stream.getAudioTracks().find((track) => track.readyState === 'live')
      if (!audio) return this.close('speechTrack')
      audio.addEventListener(
        'ended',
        () => {
          if (!this.stopped && !media.ended && !this.finished) this.close('speechTrack')
        },
        { signal: this.ctrl.signal },
      )
      const ctx = this.context!
      const source = ctx.createMediaStreamSource(new MediaStream([audio]))
      // Use one mono channel. A silent output keeps the graph running without
      // replaying or rerouting the audio already playing in the original tab.
      const mute = ctx.createGain()
      mute.gain.value = 0
      if (this.buffered) {
        const worklet = (this.worklet = new AudioWorkletNode(ctx, 'open-translate-pcm', {
          channelCount: 1,
          channelCountMode: 'explicit',
          outputChannelCount: [1],
          processorOptions: { epoch: this.epoch },
        }))
        worklet.port.onmessage = ({ data }) => this.samples(data.samples, data.epoch)
        worklet.onprocessorerror = () => this.close('speechTrack')
        source.connect(worklet).connect(mute).connect(ctx.destination)
      } else {
        const node = (this.processor = ctx.createScriptProcessor(4096, 1, 1))
        node.onaudioprocess = (event) => {
          if (media.paused || media.seeking) return
          this.samples(
            event.inputBuffer.getChannelData(0).map((sample) => sample * 32768),
            this.epoch,
          )
        }
        source.connect(node).connect(mute).connect(ctx.destination)
      }
    } catch {
      this.close('speechTrack')
    }
  }
  private samples(samples: Float32Array<ArrayBuffer>, epoch: number) {
    if (
      this.stopped ||
      this.finished ||
      epoch !== this.epoch ||
      this.player.paused ||
      this.player.seeking ||
      document.hidden
    )
      return
    if (!this.valid()) return this.close()
    if (this.outstanding >= 16) return this.close('speechSlow')
    this.outstanding++
    this.worker!.postMessage({ samples, epoch }, [samples.buffer])
  }
  private localContext() {
    return performance.now() - this.previousAt < 8000 ? this.previous || undefined : undefined
  }
  private armStaleTimer(utterance: number, revision: number) {
    if (
      !this.renderedTranslation ||
      !this.renderedUtterance ||
      utterance === this.renderedUtterance ||
      this.staleTimer
    )
      return
    this.staleTimer = window.setTimeout(() => {
      this.staleTimer = 0
      if (this.revision !== revision || this.stopped) return
      this.renderedTranslation = ''
      this.renderedUtterance = 0
      this.show(this.s.mode === 'dual' ? this.activeText : '')
    }, 500)
  }
  private clearCaption(cancelActive = false) {
    this.revision++
    if (cancelActive && this.inFlight) cancel(this.inFlight)
    this.inFlight = ''
    this.queued.length = 0
    this.latest = undefined
    this.dispatched = ''
    this.activeText = ''
    this.activeUtterance = 0
    this.renderedTranslation = ''
    this.renderedUtterance = 0
    clearTimeout(this.staleTimer)
    this.staleTimer = 0
    clearTimeout(this.expiry)
    this.expiry = 0
    this.show('')
  }
  private receive(data: Answer) {
    if (this.stopped) return
    if (data.error) return this.close('speechUnavailable')
    if (data.boot) return void this.load()
    if (data.ready) {
      clearTimeout(this.deadline)
      this.ready = true
      this.show('')
      this.connect()
      return
    }
    if (data.epoch !== this.epoch) return
    if (!data.flushed) this.outstanding = Math.max(0, this.outstanding - 1)
    const raw = compact(data.text ?? '')
    const words = raw ? raw.split(' ') : []
    let remaining = words.slice(this.cursor)
    let cut = commitWordCount(remaining)
    while (cut > 0) {
      const chunk = remaining.slice(0, cut).join(' ')
      const utterance = this.utterance
      const context = this.localContext()
      this.cursor += cut
      remaining = remaining.slice(cut)
      if (this.latest?.utterance === utterance) this.latest = undefined
      if (hasWords(chunk) && chunk !== this.dispatched) {
        this.translate({ text: chunk, context, utterance, committed: true })
      } else if (
        hasWords(chunk) &&
        !this.recordedUtterances.has(utterance) &&
        (this.s.target === 'en' || this.renderedUtterance === utterance)
      ) {
        this.recordUtterance(
          utterance,
          chunk,
          this.s.target === 'en' ? '' : this.renderedTranslation,
          this.currentMediaTime(),
        )
      }
      this.previous = chunk.slice(-240)
      this.previousAt = performance.now()
      this.utterance++
      this.phrases.reset()
      cut = commitWordCount(remaining)
    }
    const text = remaining.join(' ')
    const final = !!data.final
    if (final) this.cursor = 0
    if (!this.phrases.accept(text, final, this.outstanding) || !hasWords(text)) return
    const utterance = this.utterance
    const context = this.localContext()
    if (
      text !== this.dispatched ||
      this.queued.length > 0 ||
      (this.latest && this.latest.text !== text)
    ) {
      this.translate({ text, context, utterance, committed: final })
    } else if (
      final &&
      !this.recordedUtterances.has(utterance) &&
      (this.s.target === 'en' || this.renderedUtterance === utterance)
    ) {
      this.recordUtterance(
        utterance,
        text,
        this.s.target === 'en' ? '' : this.renderedTranslation,
        this.currentMediaTime(),
      )
    }
    if (final) {
      this.previous = text.slice(-240)
      this.previousAt = performance.now()
      this.utterance++
    }
  }
  private translate(phrase: Omit<Request, 'receivedAt'>) {
    if (!this.valid()) return
    const req: Request = {
      ...phrase,
      receivedAt: Date.now(),
      mediaTime: phrase.mediaTime ?? this.currentMediaTime(),
    }
    const revision = this.revision
    this.activeText = req.text
    this.activeUtterance = req.utterance
    if (this.s.target === 'en') {
      clearTimeout(this.staleTimer)
      this.staleTimer = 0
      this.renderedTranslation = ''
      this.renderedUtterance = 0
      this.dispatched = req.text
      this.show(req.text)
      if (req.committed) this.recordUtterance(req.utterance, req.text, '', req.mediaTime)
    } else {
      this.armStaleTimer(req.utterance, revision)
      const english = this.s.mode === 'dual' ? req.text : ''
      if (english || this.renderedTranslation) this.show(english, this.renderedTranslation)
    }
    clearTimeout(this.expiry)
    this.expiry = window.setTimeout(() => {
      if (this.revision === revision && !this.stopped) this.clearCaption(true)
    }, captionLifetime)
    if (this.s.target === 'en') return
    if (this.inFlight) {
      if (req.committed) {
        if (this.latest?.utterance === req.utterance) this.latest = undefined
        if (this.queued.length >= maxPendingPhrases) this.queued.shift()
        this.queued.push(req)
      } else {
        this.latest = req
      }
      return
    }
    this.dispatch(req)
  }
  private dispatch(req: Request) {
    if (!this.valid()) return
    const group = (this.inFlight = newGroup())
    const revision = this.revision
    this.dispatched = req.text
    this.armStaleTimer(req.utterance, revision)
    translate(this.s, req.text, group, {
      source: 'en',
      hint: 'en',
      localContext: req.context,
      realtime: true,
    }).then(
      (result) => {
        if (this.inFlight === group) this.inFlight = ''
        if (this.revision !== revision || !this.valid()) return
        if (this.obsolete(req)) return this.pump()
        clearTimeout(this.staleTimer)
        this.staleTimer = 0
        this.renderedTranslation = result
        this.renderedUtterance = req.utterance
        const source = req.utterance === this.activeUtterance ? this.activeText : req.text
        this.show(this.s.mode === 'dual' && result !== source ? source : '', result)
        if (req.committed) this.recordUtterance(req.utterance, req.text, result, req.mediaTime)
        this.pump()
      },
      (err) => {
        if (this.inFlight === group) this.inFlight = ''
        if (this.revision !== revision || this.stopped) return
        if (this.dispatched === req.text) this.dispatched = ''
        if (Date.now() - this.lastError > 15000) {
          this.onError(err)
          this.lastError = Date.now()
        }
        this.pump()
      },
    )
  }
  private obsolete(req: Request) {
    return (
      Date.now() - req.receivedAt >= captionLifetime ||
      this.activeUtterance - req.utterance > maxPendingPhrases
    )
  }
  private pump() {
    if (this.inFlight || !this.valid()) return
    while (this.queued.length || this.latest) {
      const next = this.queued.shift() ?? this.latest!
      if (next === this.latest) this.latest = undefined
      if (next.text === this.dispatched || this.obsolete(next)) continue
      this.dispatch(next)
      return
    }
  }
  private reset() {
    if (this.stopped) return
    this.epoch++
    this.clearCaption(true)
    if (this.ready) this.worker?.postMessage({ reset: true })
    this.finished = false
    this.outstanding = 0
    this.cursor = 0
    this.utterance++
    this.phrases.reset()
    this.worklet?.port.postMessage(this.epoch)
    this.previous = ''
    this.previousAt = 0
  }
  private finish() {
    if (this.stopped || !this.ready || this.finished) return
    this.finished = true
    this.label(this.t('播放结束', 'Ended'))
    this.worker?.postMessage({ flush: true, epoch: this.epoch })
    const epoch = this.epoch
    window.setTimeout(() => {
      if (this.epoch === epoch && this.finished && !this.stopped) this.close()
    }, 7000)
  }
  stop() {
    if (this.stopped) return
    this.ctrl.abort()
    this.cursor = 0
    this.clearCaption(true)
    clearTimeout(this.deadline)
    clearInterval(this.timer)
    this.disconnect()
    void this.context?.close().catch(() => {})
    this.anchor.remove()
    this.line.textContent = ''
  }
  private disconnect() {
    if (this.worklet) {
      this.worklet.onprocessorerror = null
      this.worklet.port.onmessage = null
      this.worklet.port.close()
      this.worklet.disconnect()
      this.worklet = undefined
    }
    if (this.processor) {
      this.processor.onaudioprocess = null
      this.processor.disconnect()
    }
    for (const track of this.stream?.getTracks() ?? []) track.stop()
    this.stream = undefined
    this.processor = undefined
  }
}
