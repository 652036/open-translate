import { choose, type Settings, type Rule } from '../shared/settings'
import { cancel, newGroup, translate } from '../shared/messages'
import { compact, hasWords } from '../shared/text'
import { captionBackground, captionRow, placeCaption, visibleRect, type ControlRect } from './media'
import { validSelector } from './segments'
import { englishModel, recognitionWorker, prepareWorklet } from './speech-engine'
import { SpeechPhrases } from './speech-phrases'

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

// One explicitly selected media element per session. No device capture, no
// tab recording, no audio upload and no automatic handoff to the next item.
export class Voice {
  private ctrl = new AbortController()
  private player: Player
  private src: string
  private path = location.pathname
  private stream?: MediaStream
  private processor?: ScriptProcessorNode
  private buffered = false
  private worklet?: AudioWorkletNode
  private context?: AudioContext
  private worker?: Worker
  private host = document.createElement('div')
  private status = document.createElement('button')
  private line = document.createElement('div')
  private group = newGroup()
  private timer = 0
  private deadline = 0
  private expiry = 0
  private epoch = 0
  private revision = 0
  private outstanding = 0
  private phrases = new SpeechPhrases()
  private previous = ''
  private pending = ''
  private ready = false
  private finished = false
  private previousAt = 0

  constructor(
    media: Player,
    private s: Settings,
    private rule: Rule | undefined,
    private close: (error?: string) => void,
    private control: ControlRect,
  ) {
    this.player = media
    this.src = media.currentSrc
    const host = this.host
    host.dataset.openTranslate = 'voice'
    host.translate = false
    host.style.cssText =
      'all:initial!important;position:fixed!important;pointer-events:none!important;z-index:2147483645!important;text-align:center!important;transform:translate(-50%,-100%)!important'
    const root = host.attachShadow({ mode: 'closed' })
    this.line.dir = 'auto'
    this.line.style.cssText =
      'line-height:1.46;font-family:system-ui,sans-serif;font-weight:550;text-shadow:0 1px 1px #000;display:none'
    this.line.style.color = this.s.captionColor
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
  restyle(settings: Settings) {
    this.s = settings
    this.line.style.color = settings.captionColor
    const bg = captionBackground(settings.captionBgOpacity, '7, 26, 25')
    for (const child of Array.from(this.line.children)) {
      if (child instanceof HTMLElement) child.style.background = bg
    }
    if (!this.stopped && this.host.isConnected) this.position()
  }
  private show(english: string, translation = '') {
    // Balance each language independently, including when the target reads RTL.
    const bg = captionBackground(this.s.captionBgOpacity, '7, 26, 25')
    const row = (text: string, lang: string) => {
      const block = document.createElement('span')
      block.dir = 'auto'
      block.lang = lang
      block.style.cssText = captionRow + 'margin-top:.16em;padding:.04em .44em;border-radius:6px;'
      block.style.background = bg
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
      this.path === location.pathname &&
      (!this.rule?.exclude || !media.closest(this.rule.exclude)) &&
      !!visibleRect(media)
    )
  }
  private position() {
    if (!this.valid()) return this.close()
    const rect = this.player.getBoundingClientRect()
    const audio = this.player instanceof HTMLAudioElement || rect.height < 108
    placeCaption(
      this.host,
      this.line,
      rect,
      this.s.captionScale,
      this.control,
      audio ? 'audio' : 'voice',
      undefined,
      this.s.captionOffset,
    )
    const parent = document.fullscreenElement ?? document.documentElement
    if (this.host.parentNode !== parent) parent.append(this.host)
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
    const text = compact(data.text ?? '')
      .split(' ')
      .slice(-30)
      .join(' ')
    if (!this.phrases.accept(text, !!data.final, this.outstanding) || !hasWords(text)) return
    if (text !== this.pending) this.translate(text)
    if (data.final) {
      this.previous = text.slice(-240)
      this.previousAt = performance.now()
    }
  }
  private translate(text: string) {
    if (!this.valid()) return
    if (this.pending) cancel(this.group)
    this.group = newGroup()
    this.pending = text
    const revision = ++this.revision
    const previous = performance.now() - this.previousAt < 8000 ? this.previous : undefined
    this.show(this.s.mode === 'dual' || this.s.target === 'en' ? text : '')
    clearTimeout(this.expiry)
    this.expiry = window.setTimeout(() => {
      if (this.revision === revision) {
        this.revision++
        cancel(this.group)
        this.show('')
        this.pending = ''
      }
    }, 6500)
    if (this.s.target === 'en') return
    translate(this.s, text, this.group, {
      source: 'en',
      hint: 'en',
      localContext: previous,
      realtime: true,
    }).then(
      (result) => {
        if (this.revision !== revision || !this.valid()) return
        this.show(this.s.mode === 'dual' && result !== text ? text : '', result)
      },
      (err) => {
        if (this.revision === revision && !this.stopped)
          this.close(err instanceof Error ? err.message : 'failed')
      },
    )
  }
  private reset() {
    if (this.stopped) return
    this.epoch++
    this.revision++
    cancel(this.group)
    clearTimeout(this.expiry)
    if (this.ready) this.worker?.postMessage({ reset: true })
    this.finished = false
    this.outstanding = 0
    this.phrases.reset()
    this.worklet?.port.postMessage(this.epoch)
    this.previous = this.pending = ''
    this.show('')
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
    this.revision++
    cancel(this.group)
    clearTimeout(this.deadline)
    clearTimeout(this.expiry)
    clearInterval(this.timer)
    this.disconnect()
    void this.context?.close().catch(() => {})
    this.host.remove()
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
