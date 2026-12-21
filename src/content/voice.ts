import { choose, type Settings, type Rule } from '../shared/settings'
import { cancel, newGroup, translate } from '../shared/messages'
import { languageName } from '../shared/languages'
import { hasWords } from '../shared/text'
import { codeOf } from '../shared/errors'
import { formatTranscript, type TranscriptEntry } from '../shared/speech'
import { captionRow, placeCaption, visibleRect, type ControlRect } from './media'
import { validSelector } from './segments'
import { speechModel, recognitionWorker, prepareWorklet, type SpeechLang } from './speech-engine'
import { SpeechPhrases, trimSpeechText } from './speech-phrases'
import { PcmResampler } from './speech-resampler'

export { formatTranscript, type TranscriptEntry }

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

const maxOutstanding = 16
const lagRecoverAt = 4
const maxHistory = 200

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.floor(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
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
  private resampler?: PcmResampler
  private buffered = false
  private worklet?: AudioWorkletNode
  private context?: AudioContext
  private worker?: Worker
  private host = document.createElement('div')
  private controls = document.createElement('header')
  private status = document.createElement('button')
  private historyBtn = document.createElement('button')
  private drawer = document.createElement('aside')
  private drawerList = document.createElement('ol')
  private copyBtn = document.createElement('button')
  private line = document.createElement('div')
  private group = newGroup()
  private timer = 0
  private deadline = 0
  private expiry = 0
  private epoch = 0
  private revision = 0
  private outstanding = 0
  private dropped = 0
  private lagging = false
  private paused = false
  private drawerOpen = false
  private nextEntryId = 1
  private history: TranscriptEntry[] = []
  private phrases: SpeechPhrases
  private previous = ''
  private pending = ''
  private pendingTranslation = ''
  private pendingEntry?: TranscriptEntry
  private ready = false
  private finished = false
  private previousAt = 0

  constructor(
    media: Player,
    private s: Settings,
    private rule: Rule | undefined,
    private close: (error?: string) => void,
    private control: ControlRect,
    private lang: SpeechLang = 'en',
  ) {
    this.player = media
    this.src = media.currentSrc
    this.phrases = new SpeechPhrases(lang)
    const host = this.host
    host.dataset.openTranslate = 'voice'
    host.translate = false
    host.style.cssText =
      'all:initial!important;position:fixed!important;pointer-events:none!important;z-index:2147483645!important;text-align:center!important;transform:translate(-50%,-100%)!important'
    const root = host.attachShadow({ mode: 'closed' })
    this.line.dir = 'auto'
    this.line.style.cssText =
      'color:#fff;line-height:1.46;font-family:system-ui,sans-serif;font-weight:550;text-shadow:0 1px 1px #000;display:none'

    this.controls.style.cssText =
      'display:inline-flex;align-items:center;justify-content:center;gap:6px;margin:0 auto 4px;pointer-events:none'
    const pillStyle =
      'display:inline-flex;align-items:center;border:1px solid #fff3;color:white;background:#0a2724ed;pointer-events:auto;padding:3px 9px;cursor:pointer;border-radius:15px;font:12px/1.5 system-ui,sans-serif'
    this.status.type = 'button'
    this.status.style.cssText = pillStyle
    this.status.setAttribute('aria-label', this.t('停止声音翻译', 'Stop audio translation'))
    this.status.onclick = (e) => {
      if (e.isTrusted) this.close()
    }

    this.historyBtn.type = 'button'
    this.historyBtn.style.cssText = pillStyle
    this.historyBtn.setAttribute('aria-expanded', 'false')
    this.historyBtn.setAttribute('aria-label', this.t('会话记录', 'Session transcript'))
    this.historyBtn.onclick = (e) => {
      if (e.isTrusted) this.toggleDrawer()
    }
    this.updateHistoryButton()
    this.controls.append(this.status, this.historyBtn)

    this.drawer.setAttribute('role', 'region')
    this.drawer.setAttribute('aria-label', this.t('本次听译记录', 'Session transcript'))
    this.drawer.style.cssText =
      'display:none;pointer-events:auto;margin:0 auto 6px;width:min(100%,460px);max-height:220px;overflow:auto;text-align:left;background:#071a19f5;border:1px solid #ffffff2b;border-radius:12px;color:#fff;padding:10px 12px;box-sizing:border-box;font:13px/1.5 system-ui,sans-serif;overscroll-behavior:contain;box-shadow:0 8px 28px #00000055'
    const drawerHead = document.createElement('header')
    drawerHead.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid #ffffff22;font-size:12px;font-weight:600'
    const drawerTitle = document.createElement('span')
    drawerTitle.textContent = this.t('本次听译记录', 'Session transcript')
    const drawerActions = document.createElement('span')
    drawerActions.style.cssText = 'display:inline-flex;align-items:center;gap:6px'
    this.copyBtn.type = 'button'
    this.copyBtn.textContent = this.t('复制', 'Copy')
    this.copyBtn.style.cssText =
      'border:1px solid #ffffff33;background:#103a35;color:#fff;border-radius:8px;padding:2px 8px;font:12px/1.4 system-ui,sans-serif;cursor:pointer'
    this.copyBtn.onclick = (e) => {
      if (e.isTrusted) void this.copyHistory()
    }
    const closeDrawer = document.createElement('button')
    closeDrawer.type = 'button'
    closeDrawer.textContent = '×'
    closeDrawer.setAttribute('aria-label', this.t('关闭记录', 'Close transcript'))
    closeDrawer.style.cssText =
      'border:none;background:transparent;color:#fff;font:16px/1 system-ui,sans-serif;cursor:pointer;padding:0 4px'
    closeDrawer.onclick = (e) => {
      if (e.isTrusted) this.toggleDrawer(false)
    }
    drawerActions.append(this.copyBtn, closeDrawer)
    drawerHead.append(drawerTitle, drawerActions)
    this.drawerList.style.cssText =
      'list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px'
    this.drawer.append(drawerHead, this.drawerList)
    this.renderDrawer()

    root.append(this.drawer, this.controls, this.line)
  }
  private t(zh: string, en: string) {
    return choose(this.s, zh, en)
  }
  private langLabel() {
    return languageName(this.lang, this.s.locale)
  }
  private listeningLabel() {
    const name = this.langLabel()
    if (this.lagging) return this.t(`${name}听译 · 追赶中`, `${name} audio · catching up`)
    return this.t(`${name}听译`, `${name} audio`)
  }
  private label(text: string) {
    this.status.textContent = '■  ' + text
  }
  private updateHistoryButton() {
    const count = this.history.length
    const base = this.t('记录', 'Transcript')
    this.historyBtn.textContent = count ? `${base} (${count})` : base
  }
  private toggleDrawer(force?: boolean) {
    this.drawerOpen = force ?? !this.drawerOpen
    this.drawer.style.display = this.drawerOpen ? 'block' : 'none'
    this.historyBtn.setAttribute('aria-expanded', String(this.drawerOpen))
    if (this.drawerOpen) {
      this.renderDrawer()
      this.drawer.scrollTop = this.drawer.scrollHeight
    }
  }
  private renderDrawer() {
    this.drawerList.replaceChildren()
    if (!this.history.length) {
      const empty = document.createElement('li')
      empty.style.cssText = 'color:#b2cbc8;font-size:12px'
      empty.textContent = this.t('暂无已完成句段', 'No finalized lines yet.')
      this.drawerList.append(empty)
      this.copyBtn.disabled = true
      return
    }
    this.copyBtn.disabled = false
    for (const entry of this.history) {
      const item = document.createElement('li')
      item.style.cssText = 'display:flex;flex-direction:column;gap:2px'
      const orig = document.createElement('p')
      orig.dir = 'auto'
      orig.lang = entry.lang
      orig.style.cssText = 'margin:0;color:#d6e9e6;font-size:12px'
      orig.textContent = entry.time ? `[${entry.time}] ${entry.original}` : entry.original
      item.append(orig)
      if (entry.translation && entry.translation !== entry.original) {
        const trans = document.createElement('p')
        trans.dir = 'auto'
        trans.lang = entry.target
        trans.style.cssText = 'margin:0;color:#ffffff;font-size:13px;font-weight:550'
        trans.textContent = entry.translation
        item.append(trans)
      }
      this.drawerList.append(item)
    }
  }
  private async copyHistory() {
    const text = formatTranscript(this.history)
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      this.copyBtn.textContent = this.t('已复制', 'Copied')
      window.setTimeout(() => {
        if (!this.stopped) this.copyBtn.textContent = this.t('复制', 'Copy')
      }, 1500)
    } catch {
      /* Clipboard permission unavailable. */
    }
  }
  private recordFinal(text: string) {
    const entry: TranscriptEntry = {
      id: this.nextEntryId++,
      time: formatTime(this.player.currentTime),
      original: text,
      translation: text === this.pending ? this.pendingTranslation : '',
      lang: this.lang,
      target: this.s.target,
    }
    this.history.push(entry)
    if (this.history.length > maxHistory) this.history.shift()
    this.updateHistoryButton()
    if (this.drawerOpen) {
      this.renderDrawer()
      this.drawer.scrollTop = this.drawer.scrollHeight
    }
    return entry
  }
  private show(original: string, translation = '') {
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
    if (original) this.line.append(row(original, this.lang))
    if (translation) this.line.append(row(translation, this.s.target))
    const visible = !!(original || translation)
    this.line.style.display = visible ? 'block' : 'none'
    this.host.dataset.state = this.paused
      ? 'paused'
      : visible
        ? 'caption'
        : this.ready
          ? 'listening'
          : 'loading'
  }
  private get stopped() {
    return this.ctrl.signal.aborted
  }
  private alive() {
    const media = this.player
    return (
      !this.stopped &&
      media.isConnected &&
      !media.srcObject &&
      !media.mediaKeys &&
      media.currentSrc === this.src &&
      this.path === location.pathname &&
      (!this.rule?.exclude || !media.closest(this.rule.exclude))
    )
  }
  private visible() {
    return !document.hidden && !!visibleRect(this.player)
  }
  private setPaused(paused: boolean) {
    if (this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.host.dataset.state = 'paused'
      this.host.style.setProperty('display', 'none', 'important')
    } else {
      this.host.style.removeProperty('display')
      this.epoch++
      this.outstanding = 0
      this.lagging = false
      delete this.host.dataset.lag
      this.phrases.reset()
      this.resampler?.reset()
      this.worklet?.port.postMessage(this.epoch)
      if (this.ready) this.worker?.postMessage({ reset: true })
      this.host.dataset.state = this.line.childElementCount
        ? 'caption'
        : this.ready
          ? 'listening'
          : 'loading'
      if (this.ready) this.connect()
    }
  }
  private position() {
    if (!this.alive()) return this.close()
    if (!this.visible()) {
      this.setPaused(true)
      return
    }
    if (this.paused) this.setPaused(false)
    const rect = this.player.getBoundingClientRect()
    const audio = this.player instanceof HTMLAudioElement || rect.height < 108
    placeCaption(
      this.host,
      this.line,
      rect,
      this.s.captionScale,
      this.control,
      audio ? 'audio' : 'voice',
    )
    const parent = document.fullscreenElement ?? document.documentElement
    if (this.host.parentNode !== parent) parent.append(this.host)
  }
  async start() {
    if (!this.alive() || !this.visible()) return this.close('speechMedia')
    const media = this.player
    const signal = this.ctrl.signal
    const stop = () => this.close()
    window.addEventListener('pagehide', stop, { signal })
    document.addEventListener('visibilitychange', () => this.position(), { signal })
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
    this.label(this.t(`准备${this.langLabel()}识别`, `Preparing ${this.langLabel()}`))
    this.timer = window.setInterval(() => this.position(), 240)
    this.deadline = window.setTimeout(() => this.close('speechUnavailable'), 15000)
    try {
      // Must be created on the user's click, even when the model is still loading.
      try {
        this.context = new AudioContext({ sampleRate: 16000 })
      } catch {
        this.context = new AudioContext()
      }
      if (!Number.isFinite(this.context.sampleRate) || this.context.sampleRate <= 0)
        return this.close('speechUnavailable')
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
    const name = this.langLabel()
    try {
      const data = await speechModel(this.lang, this.ctrl.signal, (percent) => {
        const msg = this.t(`下载${name}包`, `${name} model`) + ' ' + percent + '%'
        if (!this.status.textContent?.endsWith(msg)) this.label(msg)
      })
      if (this.stopped) return
      this.label(this.t(`加载${name}包`, `Loading ${name}`))
      this.worker!.postMessage({ model: data }, [data])
    } catch (err) {
      if (!this.stopped) {
        const code = codeOf(err)
        this.close(code === 'speechCsp' || code === 'speechLanguage' ? code : 'speechModel')
      }
    }
  }
  private connect() {
    if (!this.ready || !this.alive() || this.paused) return
    if (this.finished) this.reset()
    const media = this.player
    if (media.paused || media.ended) return this.label(this.t('请播放媒体', 'Press play'))
    this.label(this.listeningLabel())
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
          processorOptions: { epoch: this.epoch, sampleRate: ctx.sampleRate },
        }))
        worklet.port.onmessage = ({ data }) => this.samples(data.samples, data.epoch)
        worklet.onprocessorerror = () => this.close('speechTrack')
        source.connect(worklet).connect(mute).connect(ctx.destination)
      } else {
        const resampler = (this.resampler = new PcmResampler(ctx.sampleRate, 16000, 4096))
        const node = (this.processor = ctx.createScriptProcessor(4096, 1, 1))
        node.onaudioprocess = (event) => {
          if (media.paused || media.seeking || this.paused) return
          resampler.push(event.inputBuffer.getChannelData(0), (frame) => {
            this.samples(frame, this.epoch)
          })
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
      this.paused ||
      epoch !== this.epoch ||
      this.player.paused ||
      this.player.seeking ||
      document.hidden
    )
      return
    if (!this.alive()) return this.close()
    if (!this.visible()) {
      this.setPaused(true)
      return
    }
    if (this.outstanding >= maxOutstanding) {
      this.dropped++
      if (!this.lagging) {
        this.lagging = true
        this.host.dataset.lag = 'true'
        if (!this.player.paused && !this.player.ended) this.label(this.listeningLabel())
      }
      return
    }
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
    if (!data.flushed) {
      this.outstanding = Math.max(0, this.outstanding - 1)
      if (this.lagging && this.outstanding <= lagRecoverAt) {
        this.lagging = false
        delete this.host.dataset.lag
        if (!this.player.paused && !this.player.ended && !this.paused) this.label(this.listeningLabel())
      }
    }
    const text = trimSpeechText(data.text ?? '', this.lang)
    if (!this.phrases.accept(text, !!data.final, this.outstanding) || !hasWords(text)) return
    let entry: TranscriptEntry | undefined
    if (data.final) {
      entry = this.recordFinal(text)
      if (text === this.pending) this.pendingEntry = entry
    }
    if (text !== this.pending) this.translate(text, entry)
    if (data.final) {
      this.previous = text.slice(-240)
      this.previousAt = performance.now()
    }
  }
  private translate(text: string, entry?: TranscriptEntry) {
    if (!this.alive()) return
    if (this.pending) cancel(this.group)
    this.group = newGroup()
    this.pending = text
    this.pendingTranslation = ''
    this.pendingEntry = entry
    const revision = ++this.revision
    const previous = performance.now() - this.previousAt < 8000 ? this.previous : undefined
    this.show(this.s.mode === 'dual' || this.s.target === this.lang ? text : '')
    clearTimeout(this.expiry)
    this.expiry = window.setTimeout(() => {
      if (this.revision === revision) {
        this.revision++
        cancel(this.group)
        this.show('')
        this.pending = ''
        this.pendingTranslation = ''
        this.pendingEntry = undefined
      }
    }, 6500)
    if (this.s.target === this.lang) return
    translate(this.s, text, this.group, {
      source: this.lang,
      hint: this.lang,
      localContext: previous,
      realtime: true,
    }).then(
      (result) => {
        if (this.stopped) return
        if (this.pending === text) this.pendingTranslation = result
        const targetEntry = entry ?? (this.pending === text ? this.pendingEntry : undefined)
        if (targetEntry) {
          targetEntry.translation = result
          if (this.drawerOpen) this.renderDrawer()
        }
        if (this.revision !== revision || !this.alive()) return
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
    this.lagging = false
    delete this.host.dataset.lag
    this.phrases.reset()
    this.resampler?.reset()
    this.worklet?.port.postMessage(this.epoch)
    this.previous = this.pending = this.pendingTranslation = ''
    this.pendingEntry = undefined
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
    this.history = []
    this.pendingEntry = undefined
    this.drawerList.replaceChildren()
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
    this.resampler = undefined
  }
}
