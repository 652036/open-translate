/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// Run the small PCM buffer and 16 kHz resampler on the browser's audio thread.
// The Vosk decoder still runs in its own worker. Never write to outputs.
registerProcessor(
  'open-translate-pcm',
  class extends AudioWorkletProcessor {
    constructor(options) {
      super()
      const opts = options.processorOptions ?? {}
      this.epoch = opts.epoch ?? 0
      this.inputRate =
        typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : opts.sampleRate || 16000
      this.step = this.inputRate / 16000
      this.buffer = new Float32Array(4096)
      this.offset = 0
      this.pos = 0
      this.prev = 0
      this.port.onmessage = ({ data }) => {
        this.epoch = data
        this.offset = 0
        this.pos = 0
        this.prev = 0
      }
    }
    emit() {
      const samples = this.buffer
      this.port.postMessage({ samples, epoch: this.epoch }, [samples.buffer])
      this.buffer = new Float32Array(4096)
      this.offset = 0
    }
    process(inputs) {
      const channel = inputs[0]?.[0]
      if (!channel || !channel.length) return true
      if (this.inputRate === 16000) {
        for (let i = 0; i < channel.length; i++) {
          this.buffer[this.offset++] = channel[i] * 32768
          if (this.offset === this.buffer.length) this.emit()
        }
        return true
      }
      const last = channel.length - 1
      while (this.pos < last) {
        const idx = Math.floor(this.pos)
        const frac = this.pos - idx
        const s0 = idx < 0 ? this.prev : channel[idx]
        const s1 = channel[idx + 1]
        this.buffer[this.offset++] = (s0 + (s1 - s0) * frac) * 32768
        this.pos += this.step
        if (this.offset === this.buffer.length) this.emit()
      }
      this.prev = channel[last]
      this.pos -= channel.length
      return true
    }
  },
)
