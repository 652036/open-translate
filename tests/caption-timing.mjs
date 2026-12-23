// Optional end-to-end timing check. Generate a finite, silent WebM locally.
// No live site, caption download, provider or microphone is involved.
import { launch, setup } from './userscript-harness.mjs'
import { firefox } from 'playwright'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = await mkdtemp(join(tmpdir(), 'ot-video-'))
async function makeClip() {
  try {
    const target = join(dir, 'clip.webm')
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x21454b:s=640x360:r=10:d=12',
      '-an',
      '-c:v',
      'libvpx',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-threads',
      '2',
      '-g',
      '5',
      '-b:v',
      '60k',
      target,
    ])
    return (await readFile(target)).toString('base64')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
const file = await makeClip()
const sample = [
  ['The train is on time.', '火车准点到达。'],
  ['The first stop is the city centre.', '第一站是市中心。'],
  ['Please take your luggage with you.', '请随身携带好行李。'],
  ['The doors are closing.', '车门即将关闭。'],
  ['Have a pleasant journey.', '祝您旅途愉快。'],
]
for (const firefoxMode of [false, true]) {
  const b = await (firefoxMode ? firefox.launch({ headless: true }) : launch())
  try {
    for (const mode of ['track', 'dom']) {
      const f = await setup(b, {
        url: 'https://x.com/field_notes/status/54',
        width: 390,
        height: 760,
        touch: !firefoxMode,
        html: `<!DOCTYPE html><html lang="en">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>video{display:block;width:100%}</style>
<article data-testid="tweet">
 <div data-testid="videoPlayer"><video muted playsinline></video></div>
</article></html>`,
      })
      const { page, ball } = f
      await page.evaluate(
        async ({ mode, sample, file }) => {
          const video = document.querySelector('video')
          video.src = URL.createObjectURL(
            new Blob([Uint8Array.from(atob(file), (c) => c.charCodeAt(0))], { type: 'video/webm' }),
          )
          await new Promise((ok, fail) => {
            const stop = setTimeout(() => fail(Error('WebM did not start')), 8000)
            video.addEventListener(
              'canplay',
              () => {
                clearTimeout(stop)
                ok()
              },
              { once: true },
            )
            video.addEventListener('error', () => fail(Error('WebM not supported')), { once: true })
          })
          if (!Number.isFinite(video.duration)) throw Error('Expected a finite video duration')
          const track = video.addTextTrack('subtitles', 'English', 'en')
          track.mode = mode === 'track' ? 'showing' : 'hidden'
          const el = document.createElement('span')
          if (mode === 'dom') {
            el.dataset.testid = 'videoCaptions'
            video.after(el)
          }
          sample.forEach(([t], i) => track.addCue(new VTTCue(1.2 + i * 1.6, 2.56 + i * 1.6, t)))
          window.log = sample.map((_, i) => ({ i }))
          track.oncuechange = () => {
            const cue = track.activeCues[0]
            if (mode === 'dom') el.textContent = cue?.text ?? ''
            if (!cue) return
            const i = sample.findIndex((r) => r[0] === cue.text)
            // A browser may dispatch cuechange again with the same active cue.
            // Keep its first timestamp so a repeated event cannot move the start.
            log[i].cue ??= performance.now()
          }
          window.fixture.delay = 500
          window.fixture.answer = (t) => {
            const i = sample.findIndex((r) => r[0] === t)
            if (i < 0) throw Error('bad input ' + t)
            log[i].request = performance.now()
            return sample[i][1]
          }
          function tick() {
            // activeCues can change before the browser dispatches cuechange.
            // The native track is already readable in that frame. DOM mode
            // still has to wait for the handler to populate the caption.
            const active = track.activeCues[0]
            if (mode === 'track' && active) {
              const index = sample.findIndex((r) => r[0] === active.text)
              log[index].cue ??= performance.now()
            }
            const line = document.querySelector('[data-open-translate=captions]')?.shadowRoot
              ?.textContent
            const i = sample.findIndex((r) => r[1] === line)
            if (i >= 0 && !log[i].out) {
              log[i].out = performance.now()
              log[i].mediaTime = video.currentTime
              log[i].active = active?.text === sample[i][0]
              log[i].inWindow =
                !!active && log[i].mediaTime >= active.startTime && log[i].mediaTime < active.endTime
            }
            window.requestAnimationFrame(tick)
          }
          tick()
        },
        { mode, sample, file },
      )
      if (firefoxMode) await ball.click()
      else await ball.tap()
      await page.evaluate(() => document.querySelector('video').play())
      await page.waitForFunction(
        () => log.every((r) => r.out) || document.querySelector('video').currentTime > 9.1,
        null,
        { timeout: 16000 },
      )
      const records = await page.evaluate(() => window.log)
      const events = records.map(({ i, cue, request, out }) => [
        i,
        Math.round(request - cue),
        Math.round(out - cue),
      ])
      assert.equal((await f.requests()).length, sample.length)
      assert.ok(
        records.every((r) => r.active && r.inWindow),
        'Overlay must first appear during the matching cue: ' + JSON.stringify(records),
      )
      assert.ok(
        events.every(
          ([, start, delay]) => Number.isFinite(start) && Number.isFinite(delay) && delay >= 0,
        ),
        JSON.stringify(records),
      )
      assert.ok(
        events.every(([, start]) => (mode === 'track' ? start < 0 : start >= 0)),
        JSON.stringify(records),
      )
      const latency = events.map((row) => row[2]).sort((a, b) => a - b)
      console.log(
        firefoxMode ? 'Firefox' : 'Chromium',
        b.version(),
        mode,
        '500ms mock, median ms',
        latency[Math.floor(latency.length / 2)],
        'cue index / request offset / overlay offset (ms)',
        JSON.stringify(events),
      )
      await f.close()
    }
  } finally {
    await b.close()
  }
}
