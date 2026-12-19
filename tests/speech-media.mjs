import { execFileSync } from 'node:child_process'

export const modelURL =
  'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz'
export const spoken = 'The train goes to the city every morning. We should be there in twenty minutes.'
export const translated = '这趟列车每天早上开往市区。我们应该再过二十分钟就到了。'
export const audioHTML = `<!doctype html>
<html lang="en">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  * {box-sizing:border-box}
  body {margin:0;background:#101c24;color:#f8fafc;font:16px system-ui}
  main {margin:0 auto;padding:64px 24px;max-width:560px}
  p {font-size:14px;color:#b2cbc8}
  h1 {font-size:28px}
  audio {display:block;margin-top:210px;width:100%}
</style>
<main>
<p>Open Translate &nbsp; / &nbsp; Audio test</p>
<h1>Morning commute</h1>
<p>English · Synthetic speech · No captions</p>
<audio aria-label="Morning commute" controls></audio>
</main></html>`

export async function prepareAudio(page) {
  const speech = execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'flite=text=' + spoken + ':voice=slt',
    '-af',
    'adelay=380:all=1,apad=pad_dur=6',
    '-ar',
    '16000',
    '-ac',
    '1',
    '-f',
    'wav',
    'pipe:1',
  ])
  await page.locator('audio').evaluate(async (audio, value) => {
    audio.src = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(value), (x) => x.charCodeAt(0))], { type: 'audio/wav' }),
    )
    await new Promise((resolve) => audio.addEventListener('canplay', resolve, { once: true }))
  }, speech.toString('base64'))
}
