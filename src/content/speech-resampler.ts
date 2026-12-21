// Stateful linear-interpolation PCM resampler converting any browser
// AudioContext sample rate to 16 kHz mono frames scaled for Vosk.
export class PcmResampler {
  private buffer: Float32Array<ArrayBuffer>
  private offset = 0
  private pos = 0
  private prev = 0
  private readonly step: number

  constructor(
    readonly inputRate: number,
    readonly targetRate = 16000,
    readonly frameSize = 4096,
  ) {
    if (!Number.isFinite(inputRate) || inputRate <= 0) throw new RangeError('Invalid sample rate')
    this.step = inputRate / targetRate
    this.buffer = new Float32Array(frameSize)
  }

  reset() {
    this.offset = 0
    this.pos = 0
    this.prev = 0
  }

  push(channel: Float32Array, emit: (frame: Float32Array<ArrayBuffer>) => void) {
    if (!channel.length) return
    if (this.inputRate === this.targetRate) {
      for (let i = 0; i < channel.length; i++) {
        this.buffer[this.offset++] = channel[i] * 32768
        if (this.offset === this.frameSize) {
          const frame = this.buffer
          this.buffer = new Float32Array(this.frameSize)
          this.offset = 0
          emit(frame)
        }
      }
      return
    }
    const last = channel.length - 1
    while (this.pos < last) {
      const idx = Math.floor(this.pos)
      const frac = this.pos - idx
      const s0 = idx < 0 ? this.prev : channel[idx]
      const s1 = channel[idx + 1]
      this.buffer[this.offset++] = (s0 + (s1 - s0) * frac) * 32768
      this.pos += this.step
      if (this.offset === this.frameSize) {
        const frame = this.buffer
        this.buffer = new Float32Array(this.frameSize)
        this.offset = 0
        emit(frame)
      }
    }
    this.prev = channel[last]
    this.pos -= channel.length
  }
}
