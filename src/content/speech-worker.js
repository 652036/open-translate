/* global LoadVosk */
// Runs in a dedicated Worker, terminated after a single player session.
// It receives an already verified data archive and mono PCM, never a URL.
let api, model, recognizer, address
LoadVosk({ print() {}, printErr() {} })
  .then((engine) => {
    api = engine
    self.postMessage({ boot: true })
  })
  .catch(() => self.postMessage({ error: true }))
function reset() {
  recognizer?.delete()
  recognizer = new api.Recognizer(model, 16000)
}
async function init(bytes) {
  api.SetLogLevel(-1)
  api.FS.mkdir('/model')
  api.FS.writeFile('/model.tar.gz', new Uint8Array(bytes), { canOwn: true })
  await new Promise((resolve, reject) => {
    const helper = api.ArchiveHelper.implement({ onsuccess: resolve, onerror: reject })
    helper.Extract('/model.tar.gz', '/model', true)
  })
  api.FS.unlink('/model.tar.gz')
  model = new api.Model('/model')
  address = api._malloc(4096 * 4)
  if (!address) throw new Error('No memory')
  reset()
}
self.onmessage = async ({ data }) => {
  try {
    if (data.model) {
      await init(data.model)
      self.postMessage({ ready: true })
      return
    }
    if (data.reset) {
      reset()
      return
    }
    const { samples, epoch } = data
    if (data.flush) {
      const text = JSON.parse(recognizer.FinalResult()).text
      self.postMessage({ text, final: true, epoch, flushed: true })
      return
    }
    if (!(samples instanceof Float32Array) || samples.length !== 4096) throw new Error('Invalid buffer')
    api.HEAPF32.set(samples, address / 4)
    const final = !!recognizer.AcceptWaveform(address, samples.length)
    const result = JSON.parse(final ? recognizer.Result() : recognizer.PartialResult())
    self.postMessage({ text: result.text ?? result.partial, final, epoch })
  } catch {
    self.postMessage({ error: true })
  }
}
