/* global AudioWorkletProcessor, registerProcessor */
// Run the small PCM buffer on the browser's audio thread. The Vosk decoder
// still runs in its own worker. Never write to the processor's outputs.
registerProcessor(
  'open-translate-pcm',
  class extends AudioWorkletProcessor {
    constructor(options) {
      super()
      this.epoch = options.processorOptions.epoch
      this.buffer = new Float32Array(4096)
      this.offset = 0
      this.port.onmessage = ({ data }) => {
        this.epoch = data
        this.offset = 0
      }
    }
    process(inputs) {
      const channel = inputs[0]?.[0]
      if (!channel) return true
      for (let i = 0; i < channel.length; i++) {
        this.buffer[this.offset++] = channel[i] * 32768
        if (this.offset === this.buffer.length) {
          const samples = this.buffer
          this.port.postMessage({ samples, epoch: this.epoch }, [samples.buffer])
          this.buffer = new Float32Array(4096)
          this.offset = 0
        }
      }
      return true
    }
  },
)
