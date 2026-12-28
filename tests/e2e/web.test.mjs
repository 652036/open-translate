import test from 'node:test'
import assert from 'node:assert/strict'
import { setup, eventually, flushFrames, translation as tr } from './harness.mjs'

const article = `<!doctype html><html lang="en"><head><title>Reader fixture</title></head><body>
<nav><p>Documentation navigation</p></nav>
<main>
<h1>The morning train</h1>
<p id="rich">Read <a href="/guide">the guide</a> or run <code>npm run start</code> now.</p>
<p id="same">Repeat this paragraph</p><p id="more">Repeat this paragraph</p>
<p id="chinese">已经是简体中文了。</p>
<p hidden>Hidden paragraph</p>
<p translate="no">Protected paragraph</p>
<p class="notranslate">Confidential notes</p>
<p aria-hidden="true">Offscreen notice</p>
<div contenteditable="true"><p>Unsent reply</p></div>
<form><input type="password" value="DO_NOT_SEND"><textarea>Private draft</textarea></form>
<pre>Code snippet</pre>
<aside><p>More suggestions</p></aside>
</main><footer>Footer legal</footer></body></html>`

test('action popup, smart extraction, consent, formatting, deduplication, switching views and restoration', async (t) => {
  const { app, site, popup, calls, save } = await setup(t)
  const { page, command } = await site(article)
  const source = await page.locator('body').innerHTML()
  await page.evaluate(() => {
    window.link = document.querySelector('#rich a')
    window.link.addEventListener('click', (e) => {
      e.preventDefault()
      window.clicked = true
    })
  })
  assert.equal(calls.length, 0)
  const view = await popup()
  assert.match(await view('.big'), /翻译此页/)
  await view('.big', true)
  await eventually(async () => (await command('status')).done === 4)
  assert.equal(calls.length, 3)
  assert.ok(calls.some((c) => c.text === 'Read ⟦0⟧the guide⟦1⟧ or run ⟦2⟧ now.'))
  assert.ok(
    !calls.some((c) =>
      /Private|Code snippet|DO_NOT|Unsent|Hidden|Protected|Offscreen|Confidential|已经|suggestions|navigation|Footer|npm run/i.test(
        c.text,
      ),
    ),
  )
  assert.equal(
    await page.locator('#rich ' + tr + ' a').getAttribute('href'),
    'https://reading.example/guide',
  )
  assert.equal(await page.locator('#rich ' + tr + ' code').textContent(), 'npm run start')
  await save({ mode: 'only' })
  await page.locator('[data-ot-concealed]').first().waitFor({ state: 'attached' })
  assert.equal(await page.locator('#rich > a').isVisible(), false)
  assert.equal(await page.locator('#rich ' + tr).isVisible(), true)
  await save({ mode: 'dual', style: 'tint' })
  await page.locator('#rich ' + tr + ' .tint').waitFor()
  assert.equal(await page.locator('#rich > a').isVisible(), true)
  assert.equal(calls.length, 3, 'changing styles must not trigger new translations')
  await command('stop')
  assert.equal(await page.locator('body').innerHTML(), source)
  await page.locator('#rich > a').click()
  assert.ok(
    await page.evaluate(() => window.clicked && window.link === document.querySelector('#rich a')),
  )
  await command('full')
  await page.locator('nav ' + tr).waitFor()
  await page.locator('footer ' + tr).waitFor()
  assert.equal(await page.locator('pre ' + tr).count(), 0)
  await command('stop')
  assert.equal(await page.locator('body').innerHTML(), source)
  assert.equal(await app.evaluate(() => typeof chrome.runtime.id), 'string')
})
test('Back and forward keep separate translated paragraphs even when two entries share a URL', async (t) => {
  const { site, save } = await setup(t)
  await save({ mode: 'dual', scope: 'full' })
  const { page, command } = await site(`<!doctype html><html lang=en>
  <style>html{overflow-anchor:none}p{margin:0;height:160px}</style>
  <main></main></html>`)
  await page.evaluate(() => {
    history.replaceState({ chapter: 1 }, '', location.href)
    history.scrollRestoration = 'manual'
    window.chapter = (chapter, pad = 0) => {
      const main = document.querySelector('main')
      main.style.paddingTop = pad + 'px'
      main.innerHTML = Array.from(
        { length: 18 },
        (_, i) => '<p id="row' + i + '">We arrived at station ' + i + ' in chapter ' + chapter + '.</p>',
      ).join('')
      scrollTo(0, 0)
    }
    window.chapter(1)
    addEventListener('popstate', (event) => window.chapter(event.state.chapter, 140))
  })
  await command('start')
  const place = async (id, y) => {
    await page.locator('#row' + id + ' ' + tr).waitFor()
    await page.evaluate(
      ([id, y]) => scrollBy(0, document.querySelector('#row' + id).getBoundingClientRect().top - y),
      [id, y],
    )
  }
  const verify = async (id, y) => {
    await page.locator('#row' + id + ' ' + tr).waitFor()
    await eventually(
      async () =>
        Math.abs(
          (await page.locator('#row' + id).evaluate((el) => el.getBoundingClientRect().top)) - y,
        ) < 2,
    )
  }
  await place(4, 208)
  await page.evaluate(() => {
    history.pushState({ chapter: 2 }, '', location.href)
    window.chapter(2)
  })
  await page.locator('#row0 ' + tr).waitFor()
  assert.equal(await page.evaluate(() => scrollY), 0)
  await place(7, 238)
  await page.goBack()
  await verify(4, 208)
  await page.goForward()
  await verify(7, 238)
  await command('stop')
  await page.goBack()
  await page.waitForFunction(() => history.state.chapter === 1)
  await flushFrames(page)
  assert.equal((await command('status')).running, false)
  assert.equal(await page.evaluate(() => scrollY), 0)
})

test('changes, lazy loading and provider output rendered as inert text', async (t) => {
  const { site, save, stub, calls } = await setup(t)
  await save({ glossary: [{ from: 'morning', to: '清晨', target: 'zh-CN' }] })
  stub((text) =>
    text === 'New text'
      ? '<img src=x onerror=alert(1)>'
      : text.replace('The', '在').replace(' train', '火车'),
  )
  const { page, command } = await site(
    '<main><p id="a">The morning train</p><div style="height:2500px"></div><p id="below">After scrolling</p></main>',
  )
  await command('start')
  await page.locator('#a ' + tr).waitFor()
  assert.match(await page.locator('#a ' + tr + ' .text').textContent(), /清晨/)
  assert.ok(!calls.some((c) => c.text.includes('morning') || c.text.includes('scrolling')))
  await page.evaluate(() => {
    const p = document.createElement('p')
    p.id = 'added'
    p.textContent = 'New text'
    document.querySelector('main').prepend(p)
    document.querySelector('#a').firstChild.data = 'Updated paragraph'
  })
  await page.locator('#added ' + tr).waitFor()
  assert.equal(await page.locator('#added ' + tr + ' img').count(), 0)
  assert.match(await page.locator('#added ' + tr + ' .text').textContent(), /<img src=/)
  await page
    .locator('#a ' + tr + ' .text')
    .filter({ hasText: 'Updated paragraph' })
    .waitFor()
  assert.equal(await page.locator('#a ' + tr).count(), 1)
  await page.locator('#below').scrollIntoViewIfNeeded()
  await page.locator('#below ' + tr).waitFor()
  await command('stop')
  assert.equal(await page.locator('#a').textContent(), 'Updated paragraph')
  assert.equal(await page.locator(tr).count(), 0)
})
test('a late response cannot reinsert a translation after restore', async (t) => {
  const { site, save, stub, calls } = await setup(t)
  await save()
  let release
  const pending = new Promise((resolve) => {
    release = resolve
  })
  let resolved = false
  stub(async () => {
    await pending
    resolved = true
    return '不应出现'
  })
  const { page, command } = await site('<main><p>Pending paragraph</p></main>')
  await command('start')
  await eventually(() => calls.length === 1)
  await command('stop')
  release()
  await eventually(() => resolved)
  await flushFrames(page)
  assert.equal(await page.locator(tr).count(), 0)
  assert.equal((await command('status')).total, 0)
})
test('site preferences support automatic translation, CSS scoping and no network on blocked sites', async (t) => {
  const { site, save, calls } = await setup(t)
  await save({
    rules: [
      { domain: 'reading.example', action: 'auto', include: '.story', exclude: '.notes', target: 'ja' },
    ],
  })
  const { page, command } = await site(
    '<main><div class="story"><p>Translate this</p><p class="notes">Internal</p></div><p>Ignore me</p></main>',
  )
  await page.locator('.story ' + tr).waitFor()
  assert.deepEqual(calls, [{ text: 'Translate this', lang: 'ja', url: 'translate.googleapis.com' }])
  await save({ rules: [{ domain: 'reading.example', action: 'never' }] })
  await page.locator(tr).first().waitFor({ state: 'detached' })
  assert.equal((await command('start')).blocked, true)
  await page.evaluate(() => (document.querySelector('p').textContent = 'Not allowed'))
  await flushFrames(page)
  assert.equal((await command('status')).blocked, true)
  assert.equal(calls.length, 1)
})
test('selection, Alt-hover, writing preview and private input exclusion', async (t) => {
  const { site, save, calls } = await setup(t)
  await save({ writing: 'fr', hover: true, selection: true })
  const { page, command } = await site(
    '<main><p>Hover with a key</p><p id="word">Selected phrase</p><input type=password value="private"><input autocomplete="one-time-code" value="OTPcode"><input name="otp" value="private"><input autocomplete="section-billing cc-number" value="private"><textarea>Write here</textarea></main>',
  )
  for (const selector of [
    'input[type=password]',
    'input[autocomplete=one-time-code]',
    'input[name=otp]',
    'input[autocomplete*=cc-number]',
  ]) {
    await page.locator(selector).focus()
    await command('input')
  }
  assert.equal(calls.length, 0)
  await page.locator('textarea').focus()
  await command('input')
  await eventually(() => calls.some((c) => c.text === 'Write here' && c.lang === 'fr'))
  assert.equal(await page.locator('textarea').inputValue(), 'Write here')
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.getSelection().selectAllChildren(document.querySelector('#word')))
  await command('selection')
  await eventually(() => calls.some((c) => c.text === 'Selected phrase'))
  await page.keyboard.press('Escape')
  await page.keyboard.down('Alt')
  await page.locator('p').first().hover()
  await page.locator('p').first().locator(tr).waitFor()
  await page.keyboard.up('Alt')
  assert.ok(!calls.some((c) => /private|OTPcode/.test(c.text)))
})
test('bilingual captions follow visible text, clear between cues and never send audio', async (t) => {
  const { site, save, calls } = await setup(t)
  await save()
  const { page, command } = await site(
    '<div class="ytp-caption-window-container"><span class="ytp-caption-segment">First caption</span></div>',
  )
  const overlay = page.locator('[data-open-translate= captions] div')
  await command('captions')
  await overlay.filter({ hasText: 'First caption' }).waitFor()
  await page.locator('.ytp-caption-segment').evaluate((node) => (node.textContent = 'Second cue'))
  await overlay.filter({ hasText: 'Second cue' }).waitFor()
  await page.locator('.ytp-caption-segment').evaluate((node) => node.remove())
  await overlay.waitFor({ state: 'detached' })
  assert.equal(calls.length, 2)
  assert.equal((await command('captions')).captions, false)
})

test('only visible text from the selected inline region leaves the page', async (t) => {
  const { site, save, calls } = await setup(t)
  await save({ rules: [{ domain: 'reading.example', action: 'auto', include: '.allowed' }] })
  const { page, command } = await site(`<html lang="en"><main><p>Unselected <span class="allowed">Visible
 <span style="display:none">Private draft</span>
 <em style="visibility:hidden">Secret snippet</em>
 <span style="opacity:0">Masked note</span>
 words</span> Ignored</p><div style="opacity:0"><p class="allowed">Hidden subtree</p></div></main></html>`)
  await page.locator('span.allowed ' + tr).waitFor()
  await eventually(async () => {
    const status = await command('status')
    return !status.busy && status.done === 1
  })
  await flushFrames(page)
  assert.deepEqual(
    calls.map((c) => c.text),
    ['Visible words'],
  )
})

test('a failed request preserves the original and retry recovers without duplicating nodes', async (t) => {
  const { site, save, calls, stub } = await setup(t)
  await save({ mode: 'only' })
  let fail = true
  stub(() => (fail ? 401 : '成功'))
  const { page, command } = await site('<main><p>Original sentence</p></main>')
  await command('start')
  await eventually(async () => (await command('status')).failed === 1)
  assert.equal(await page.locator('p').innerText(), 'Original sentence')
  fail = false
  await command('retry')
  await eventually(async () => (await page.locator('p').innerText()) === '成功')
  assert.equal(await page.locator(tr).count(), 0)
  assert.equal(await page.locator('p').evaluate((el) => el.childNodes.length), 1)
  assert.equal(calls.length, 2)
  assert.equal((await command('status')).failed, 0)
})
test('revoking translation access stops pending work and rejects a stale tab and its queued approvals', async (t) => {
  const { site, save, app, calls, rpc, goto, stub } = await setup(t)
  const previous = await save({ rules: [{ domain: 'reading.example', action: 'auto' }] })
  let finish
  let resolved = 0
  const paused = new Promise((resolve) => {
    finish = resolve
  })
  stub(async (text) => {
    await paused
    resolved++
    return '完成 ' + text
  })
  const { page, command } = await site(
    '<article>' +
      Array.from({ length: 12 }, (_, i) => '<p>Public text ' + i + '</p>').join('') +
      '</article>',
  )
  await eventually(() => calls.length === 3)
  await goto('privacy')
  const revoke = app.getByRole('button', { name: '撤回授权' })
  await revoke.click()
  await eventually(async () => !(await rpc('config')).approved)
  await eventually(async () => !(await command('status')).running)
  finish()
  await eventually(() => resolved === 3)
  await flushFrames(page)
  assert.equal((await command('status')).running, false)
  assert.equal(await page.locator(tr).count(), 0)
  assert.equal(calls.length, 3)
  const stale = { provider: previous.settings.provider, connectionId: previous.settings.connectionId }
  await assert.rejects(rpc('approve', stale), /changed/)
  await assert.rejects(
    rpc('translate', { ...stale, text: 'Stale text', group: 'old-job', source: 'en', target: 'zh-CN' }),
    /changed/,
  )
  assert.equal((await rpc('config')).approved, false)
  const now = await rpc('config')
  await assert.rejects(
    rpc('translate', {
      ...stale,
      connectionId: now.settings.connectionId,
      text: 'Forbidden',
      group: 'new-job',
      source: 'en',
      target: 'zh-CN',
    }),
    /consent/,
  )
  assert.equal(calls.length, 3)
  await save()
  await command('start')
  await eventually(async () => (await page.locator(tr).count()) === 12)
  assert.equal(calls.length, 15)
})
test('native HTML5 subtitle tracks translate only showing cues and clear on track disable', async (t) => {
  const { site, save, calls } = await setup(t)
  await save()
  const { page, command } = await site('<video id="video" muted width="720" height="400"></video>')
  await page.evaluate(async () => {
    const video = document.querySelector('video')
    const canvas = document.createElement('canvas')
    canvas.width = 720
    canvas.height = 400
    const ctx = canvas.getContext('2d')
    video.srcObject = canvas.captureStream(3)
    ctx.fillStyle = 'black'
    ctx.fillRect(0, 0, 720, 400)
    const track = video.addTextTrack('subtitles', 'English', 'en')
    track.mode = 'hidden'
    track.addCue(new VTTCue(0, 60, '<i>Live caption</i>'))
    await video.play()
  })
  await command('captions')
  await eventually(async () => (await command('status')).captions === true)
  await page.locator('video').evaluate(
    (el) =>
      new Promise((resolve) => {
        el.addEventListener('timeupdate', resolve, { once: true })
      }),
  )
  await flushFrames(page)
  assert.equal(calls.length, 0)
  await page.locator('video').evaluate((el) => {
    el.textTracks[0].mode = 'showing'
  })
  const overlay = page.locator('[data-open-translate=captions] div')
  await overlay.filter({ hasText: 'Live caption' }).waitFor()
  const videoBox = await page.locator('video').boundingBox()
  const translatedBox = await overlay.boundingBox()
  const center = (rect) => rect.x + rect.width / 2
  assert.ok(Math.abs(center(videoBox) - center(translatedBox)) < 1)
  assert.deepEqual(
    calls.map((c) => c.text),
    ['Live caption'],
  )
  await page.locator('video').evaluate((el) => {
    el.textTracks[0].mode = 'disabled'
  })
  await overlay.waitFor({ state: 'detached' })
  await command('captions')
})
test('native HTML5 video fullscreen keeps bilingual captions centered and lets player clicks through', async (t) => {
  const { site, save } = await setup(t)
  await save()
  const { page, command } = await site(
    '<div style="position:relative;width:720px;height:400px;margin:40px auto"><video id="video" muted width="720" height="400" style="display:block;width:720px;height:400px"></video></div><button id="fs" type="button">Fullscreen</button>',
  )
  await page.evaluate(async () => {
    window.videoClicks = 0
    const video = document.querySelector('video')
    video.addEventListener('click', () => {
      window.videoClicks++
    })
    document.querySelector('#fs').addEventListener('click', () => {
      void video.requestFullscreen()
    })
    const canvas = document.createElement('canvas')
    canvas.width = 720
    canvas.height = 400
    const ctx = canvas.getContext('2d')
    video.srcObject = canvas.captureStream(3)
    ctx.fillStyle = '#182430'
    ctx.fillRect(0, 0, 720, 400)
    const track = video.addTextTrack('subtitles', 'English', 'en')
    track.mode = 'showing'
    track.addCue(new VTTCue(0, 60, 'Fullscreen caption'))
    await video.play()
  })
  await command('captions')
  const host = page.locator('[data-open-translate=captions]')
  const overlay = page.locator('[data-open-translate=captions] div')
  await overlay.filter({ hasText: 'Fullscreen caption' }).waitFor()

  // Enter native <video> fullscreen via user gesture
  await page.locator('#fs').click()
  await eventually(() =>
    page.evaluate(() => document.fullscreenElement === document.querySelector('video')),
  )
  await eventually(() =>
    host.evaluate(
      (el) =>
        el.parentElement === document.documentElement &&
        el.getAttribute('popover') === 'manual' &&
        el.matches(':popover-open'),
    ),
  )
  const fsBoxBefore = await overlay.boundingBox()
  assert.ok(fsBoxBefore && fsBoxBefore.width > 0 && fsBoxBefore.height > 0)

  const center = fsBoxBefore.x + fsBoxBefore.width / 2
  assert.ok(Math.abs(center - (await page.evaluate(() => innerWidth)) / 2) < 2)
  await page.mouse.click(center, fsBoxBefore.y + fsBoxBefore.height / 2)
  assert.equal(await page.evaluate(() => window.videoClicks), 1)
  await page.evaluate(() => document.exitFullscreen())
  await eventually(() => page.evaluate(() => document.fullscreenElement === null))
  await eventually(() => host.evaluate((el) => !el.hasAttribute('popover')))
  const windowedVideo = await page.locator('video').boundingBox()
  const windowedCaption = await overlay.boundingBox()
  assert.ok(windowedVideo && windowedCaption)
  const bottom = windowedCaption.y + windowedCaption.height - windowedVideo.y
  assert.ok(Math.abs(bottom / windowedVideo.height - 0.78) < 0.05)
  await command('captions')
})

test('site-specific reading style and custom caption rules respect excluded regions and invisible text', async (t) => {
  const { site, save, calls } = await setup(t)
  await save({
    style: 'line',
    rules: [
      {
        domain: 'reading.example',
        action: 'manual',
        style: 'tint',
        captionSelector: '.cue',
        exclude: '.secret',
      },
    ],
  })
  const { page, command } = await site(`<article><p>Public article</p></article>
 <div class="cue">Custom cue<span style="opacity:0">Only for testing</span><span class="secret">private</span></div>
 <div class="cue" style="display:none">Invisible</div><div class="ytp-caption-segment">Player default</div>`)
  await command('start')
  await page.locator('p ' + tr + ' .tint').waitFor()
  await command('captions')
  await page.locator('[data-open-translate=captions] div').filter({ hasText: 'Custom cue' }).waitFor()
  assert.deepEqual(
    calls.map((c) => c.text),
    ['Public article', 'Custom cue'],
  )
})
test('open web components translate, respond to mutations and restore without crossing exclusion boundaries', async (t) => {
  const { site, save, calls } = await setup(t)
  await save({ rules: [{ domain: 'reading.example', action: 'manual', exclude: '.private' }] })
  const { page, command } = await site(`<main><story-card></story-card><aside><ad-card></ad-card></aside>
 <private-card class="private"></private-card>
 <closed-card></closed-card>
 <secret-card translate="no"></secret-card>
 <hidden-card style="display:none"></hidden-card></main>
 <footer><footer-card></footer-card></footer>
 <script>
 function make(tag,html,mode='open'){
   const root=document.querySelector(tag).attachShadow({mode})
   root.innerHTML=html
   return root
 }
 const story=make('story-card','<article><p>Inside <a href="/next">card</a>.</p><related-card></related-card></article>')
 story.querySelector('related-card').attachShadow({mode:'open'}).innerHTML='<p>Nested component</p>'
 make('private-card','<p>Private field</p>')
 make('closed-card','<p>Closed shadow</p>','closed')
 make('secret-card','<p>Protected text</p>')
 make('ad-card','<p>Advertisement</p>')
 make('footer-card','<p>Footer</p>')
 make('hidden-card','<p>Hidden</p>')
 </script>`)
  const original = await page.locator('story-card').evaluate((card) => card.shadowRoot.innerHTML)
  await command('start')
  const card = page.locator('story-card')
  await eventually(async () => (await card.locator(tr).count()) === 2)
  assert.deepEqual(calls.map((c) => c.text).sort(), ['Inside ⟦0⟧card⟦1⟧.', 'Nested component'])
  await save({ mode: 'only' })
  await eventually(async () => !(await page.locator('story-card article > p > a').isVisible()))
  await command('stop')
  assert.equal(await card.evaluate((el) => el.shadowRoot.innerHTML), original)
  await save({ mode: 'dual' })
  await command('start')
  await card.evaluate((el) => {
    const p = document.createElement('p')
    p.textContent = 'New paragraph'
    el.shadowRoot.append(p)
  })
  await card.locator(tr).filter({ hasText: 'New paragraph' }).waitFor()
  await page.locator('related-card p').evaluate((p) => (p.firstChild.textContent = 'Updated component'))
  await card.locator(tr).filter({ hasText: 'Updated component' }).waitFor()
  assert.equal(calls.length, 4)
  const beforeRemoval = await command('status')
  await card.evaluate((el) => el.remove())
  await eventually(async () => (await command('status')).done === 0)
  const afterRemoval = await command('status')
  assert.equal(beforeRemoval.total - afterRemoval.total, 3)
  await page.locator('hidden-card').evaluate((el) => el.remove())
  await eventually(async () => (await command('status')).total === 0)
})
test('a 1,200 paragraph feed schedules only nearby text and handles a large append', async (t) => {
  const { site, save, calls } = await setup(t)
  await save()
  const { page, command } = await site(
    '<style>p{height:115px;margin:0}</style><main>' +
      Array.from({ length: 1200 }, (_, i) => '<p>Original paragraph ' + i + '</p>').join('') +
      '</main>',
  )
  const initial = await command('start')
  assert.equal(initial.total, 1200)
  await page.locator('p').first().locator(tr).waitFor()
  // Wait for the initial visible batch, including requests queued behind it.
  await eventually(async () => !(await command('status')).busy)
  assert.ok(calls.length <= 15)
  const before = calls.length
  await page.locator('main').evaluate((el) => {
    const fragment = document.createDocumentFragment()
    for (let n = 0; n < 100; n++) {
      const p = document.createElement('p')
      p.textContent = 'Appended paragraph ' + n
      fragment.appendChild(p)
    }
    el.append(fragment)
  })
  await eventually(async () => (await command('status')).total === 1300)
  assert.equal(calls.length, before)
  await page.locator('p').last().scrollIntoViewIfNeeded()
  await page.locator('p').last().locator(tr).waitFor()
  assert.ok(calls.length <= before + 21)
  assert.ok(!calls.some((c) => c.text === 'Original paragraph 600'))
  await command('stop')
  assert.equal(await page.locator(tr).count(), 0)
  assert.equal(await page.locator('p').count(), 1300)
})
test('writing requires explicit replacement, preserves surrounding text and refuses stale drafts', async (t) => {
  const { site, save, calls, stub } = await setup(t)
  await save({ writing: 'fr', floating: false, tripleSpace: true })
  stub((text) => (text === 'world' ? 'monde' : 'Bonsoir'))
  const { page, command } = await site('<main><textarea>Hi world!</textarea></main>')
  const field = page.locator('textarea')
  await field.focus()
  await field.evaluate((el) => {
    el.addEventListener('input', () => {
      el.dataset.count = String(Number(el.dataset.count || 0) + 1)
    })
    el.setSelectionRange(3, 8)
  })
  const replace = async () => {
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
  }
  const controls = page.locator('[data-open-translate=controls]')
  await command('input')
  await eventually(() => calls.length === 1)
  assert.equal(calls[0].text, 'world')
  await page
    .locator('[data-open-translate=controls][data-ot-ready="true"]')
    .waitFor({ state: 'attached' })
  assert.equal(await field.inputValue(), 'Hi world!')
  await replace()
  await eventually(async () => (await field.inputValue()) === 'Hi monde!')
  assert.equal(await field.getAttribute('data-count'), '1')
  await field.fill('Good evening')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Space')
  await eventually(() => calls.length === 2)
  assert.equal(calls[1].text, 'Good evening')
  assert.equal(calls[1].lang, 'fr')
  await page
    .locator('[data-open-translate=controls][data-ot-ready="true"]')
    .waitFor({ state: 'attached' })
  assert.equal(await field.inputValue(), 'Good evening   ')
  await field.evaluate((el) => {
    el.value = 'New draft'
  })
  await replace()
  await flushFrames(page)
  assert.equal(await controls.getAttribute('data-ot-panel'), 'input')
  assert.equal(await field.inputValue(), 'New draft')
})

test('Google minute budget is shared across tabs and resumes without reporting a service error', async (t) => {
  const { app, site, calls, save } = await setup(t)
  await save({ minuteLimits: { google: 100 } })
  const first = await site('<main lang=en><p>First tab example</p></main>')
  const second = await site('<main lang=en><p>Second tab example</p></main>', 'other.example')
  await app.evaluate(() =>
    chrome.storage.session.set({ 'ot.google.starts.v1': Array(99).fill(Date.now() - 57000) }),
  )
  await Promise.all([first.command('start'), second.command('start')])
  await eventually(() => calls.length === 1)
  await eventually(async () => {
    const [a, b] = await Promise.all([first.command('status'), second.command('status')])
    return a.done + b.done === 1
  })
  await eventually(
    async () =>
      (
        await app.evaluate(
          async () => (await chrome.storage.session.get('ot.google.starts.v1'))['ot.google.starts.v1'],
        )
      )?.length === 100,
  )
  assert.equal(calls.length, 1)
  const entries = await app.evaluate(
    async () => (await chrome.storage.session.get('ot.google.starts.v1'))['ot.google.starts.v1'],
  )
  assert.equal(entries.length, 100)
  assert.ok(entries.every(Number.isSafeInteger))
  await eventually(() => calls.length === 2)
  for (const tab of [first, second]) {
    await tab.page.locator(tr).first().waitFor()
    assert.equal((await tab.command('status')).failed, 0)
  }
  assert.deepEqual(calls.map((c) => c.text).sort(), ['First tab example', 'Second tab example'])
})
test('X extension scopes both commands to public posts and restores original nodes without new requests', async (t) => {
  const { save, calls, site, stub } = await setup(t)
  await save({ rules: [{ domain: 'x.com', action: 'manual', include: 'main', exclude: '.skip' }] })
  const html = `<html lang="en"><main>
 <h1>Post</h1><div data-testid="UserName">Public Name</div>
 <div data-testid="UserDescription">Building tools for readers.</div>
 <article data-testid="tweet">
   <div data-testid="User-Name"><a href="/maker">Maker Studio</a> @maker · <time>2h</time></div>
   <div data-testid="tweetText" lang="en"><span>Demo by </span><a href="/maker">@maker</a><span> #NewRelease</span></div>
   <div role="link"><div data-testid="tweetText" lang="en">Go back</div></div>
   <div data-testid="card.wrapper"><div>docs.example</div><h3>Getting started</h3></div>
   <div class="skip"><div data-testid="tweetText">Excluded</div></div>
   <div data-testid="tweetText" hidden>Hidden</div>
   <div data-testid="tweetText" lang="zh">发布啦 @verylongname #OpenSource</div>
   <div data-testid="tweetText"><a href="/alone">@alone</a> #Release</div>
   <div role="group">Share</div>
 </article>
 <section data-testid="twitterArticleReadView"><div data-testid="twitterArticleTitle">Testing translation</div>
 <div data-block="true"><p>Long article paragraph.</p></div></section>
 </main><aside><div data-testid="tweetText">Not included</div></aside></html>`
  const { page, command } = await site(html, 'x.com')
  const before = await page.locator('main').innerHTML()
  const original = await page.locator('article [data-testid=tweetText] a').first().elementHandle()
  stub((text) => (text === 'Go back' ? '转身往回走' : '译文 ' + text))
  await command('start')
  await eventually(async () => (await page.locator(tr).count()) === 6)
  const translated = page.locator('article ' + tr + ' .text')
  assert.equal(await translated.nth(1).innerText(), '转身往回走')
  assert.equal(await translated.first().getAttribute('data-ot-source'), '译自英语')
  assert.equal(await page.locator('[data-testid="card.wrapper"] [data-ot-source]').count(), 0)
  assert.deepEqual(
    calls.map((c) => c.text).sort(),
    [
      'Building tools for readers.',
      'Demo by @OTX0Q #OTX1Q',
      'Go back',
      'Getting started',
      'Testing translation',
      'Long article paragraph.',
    ].sort(),
  )
  assert.equal(await translated.first().innerText(), '译文 Demo by @maker #NewRelease')
  const body = page.locator('article [data-testid=tweetText]').first()
  await save({ mode: 'only' })
  await eventually(async () => (await body.innerText()) === '译文 Demo by @maker #NewRelease')
  assert.ok(await original.isVisible())
  assert.equal(await body.locator(tr).count(), 0)
  assert.equal(await body.getAttribute('data-ot-source'), '译自英语')
  await save({ scale: 130 })
  await body.locator('[data-ot-concealed]').first().waitFor({ state: 'attached' })
  assert.ok(await body.isVisible())
  assert.equal(await body.locator(tr).evaluate((el) => getComputedStyle(el).display), 'inline')
  assert.equal(await body.getAttribute('data-ot-source'), null)
  assert.equal(await body.locator('[data-ot-source]').count(), 1)
  await save({ locale: 'en' })
  await eventually(
    async () =>
      (await body.locator('.text').getAttribute('data-ot-source')) === 'Translated from English',
  )
  assert.equal(await page.locator('[data-testid=User-Name] ' + tr).count(), 0)
  await save({ mode: 'dual', style: 'line' })
  await page
    .locator(tr + ' .line')
    .first()
    .waitFor()
  await command('stop')
  assert.equal(await page.locator('main').innerHTML(), before)
  assert.ok(await original.evaluate((el) => el.isConnected))
  await command('full')
  await eventually(async () => (await page.locator(tr).count()) === 6)
  assert.equal(calls.length, 6)
  await command('stop')
  assert.equal(await page.locator('main').innerHTML(), before)
  await page.evaluate(() => {
    history.pushState({}, '', '/i/chat/123')
    document.querySelector('main').innerHTML =
      '<article><div data-testid="tweetText">Private message</div></article>'
  })
  assert.equal((await command('full')).total, 0)
  await flushFrames(page)
  assert.equal((await command('status')).total, 0)
  assert.equal(calls.length, 6)
})
test('X modern profile in the extension bounds the bio, preserves both lines and leaves badges alone', async (t) => {
  const { site, calls, stub, save } = await setup(t)
  await save()
  const { page, command } = await site(
    '<html lang="en"><main><div><h1>Field Notes</h1><div class="whitespace-pre-wrap text-body" dir="auto">Official Badge</div><span>@field_notes</span></div><div id="bio" class="whitespace-pre-wrap text-body" dir="auto">I write books\nex. spotify, netflix</div><a href="/field_notes/about">Joined June 2023</a></main></html>',
    'x.com',
  )
  await page.evaluate(() => {
    history.pushState({}, '', '/field_notes')
    document
      .querySelector('main')
      .insertAdjacentHTML('beforeend', '<p id="social">Followed by <strong>Jordan Lee</strong></p>')
  })
  const original = await page.locator('main').innerHTML()
  stub((text) => text.replace(/I write books (⟦\d+⟧)/, '我$1写书'))
  await command('start')
  const output = page.locator('#bio ' + tr + ' .text')
  await output.waitFor()
  assert.equal(await output.innerText(), '我写书\n曾任职于 Spotify、Netflix')
  assert.equal(calls.length, 1)
  assert.doesNotMatch(calls[0].text, /Badge|Notes|spotify|netflix|June/i)
  assert.equal(await page.locator('main a').innerText(), '2023年6月加入')
  assert.equal(await page.locator('#social').innerText(), 'Jordan Lee 也关注了此账号')
  await command('stop')
  assert.equal(await page.locator('main').innerHTML(), original)
})

test('Senses stay local for selected words and respect explicit context opt-in and revocation across the extension boundary', async (t) => {
  const { site, save, calls, stub } = await setup(t)
  await save()
  const { page, command } = await site(`<html lang=en><article>
    <p id="cash">They reported a cash deposit at the <b>bank</b>.</p>
    <p id="light">Other paragraph. The sky was <b>light</b> blue. Unrelated sentence.</p>
    <p id="draft" contenteditable=true>Private note <b>light</b></p>
    </article></html>`)
  const select = async (selector) => {
    await page.locator(selector).evaluate((el) => getSelection().selectAllChildren(el))
    await command('selection')
  }
  await select('#cash b')
  await page
    .locator('[data-open-translate=controls][data-ot-ready="true"]')
    .waitFor({ state: 'attached' })
  assert.equal(calls.length, 0)
  await select('#light b')
  await eventually(() => calls.length === 1)
  assert.equal(calls[0].text, 'light')
  await save({ profiles: { google: { selectionContext: true } } })
  stub(() => '天空是⟦0⟧浅⟦1⟧蓝色的。')
  await select('#light b')
  await eventually(() => calls.length === 2)
  assert.equal(calls[1].text, 'The sky was ⟦0⟧light⟦1⟧ blue')
  await page
    .locator('[data-open-translate=controls][data-ot-ready="true"]')
    .waitFor({ state: 'attached' })
  await page.keyboard.press('Escape')
  await page
    .locator('[data-open-translate=controls]:not([data-ot-panel])')
    .waitFor({ state: 'attached' })
  await select('#draft b')
  await flushFrames(page)
  assert.equal(await page.locator('[data-open-translate=controls]').getAttribute('data-ot-panel'), null)
  assert.equal(calls.length, 2)
  await save({ profiles: { google: { selectionContext: false } } })
  await select('#light b')
  await eventually(() => calls.length === 3)
  assert.equal(calls[2].text, 'light')
})
test('Sites preserve native discussion rows, authors and links in an extension install', async (t) => {
  const { site, save, calls } = await setup(t)
  await save({ mode: 'only' })
  const { page, command } = await site(
    '<main><div>Private toolbar</div><div class="markdown-body"><div class="timeline-comment-header">Private name</div><p id="post"><span>Body of the issue.</span></p><code>Private code</code></div></main>',
    'github.com',
  )
  const source = await page.locator('main').innerHTML()
  await page.evaluate(() => (window.post = document.querySelector('#post span').firstChild))
  await command('start')
  await page.locator('#post').filter({ hasText: '译文 Body' }).waitFor()
  assert.equal(
    await page.evaluate(() => window.post === document.querySelector('#post span').firstChild),
    true,
  )
  assert.deepEqual(
    calls.map((r) => r.text),
    ['Body of the issue.'],
  )
  await save({ mode: 'dual' })
  await page.locator('#post ' + tr).waitFor()
  assert.equal(calls.length, 1)
  await command('stop')
  assert.equal(await page.locator('main').innerHTML(), source)
})

test('Microsoft web translation shares its cap between article and video and resumes when the limit is cleared', async (t) => {
  const { app, site, calls, save, ctx } = await setup(t)
  const sent = []
  await ctx.route('https://edge.microsoft.com/translate/translatetext**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const [text] = request.postDataJSON()
    sent.push({ text, method: request.method(), to: url.searchParams.get('to') })
    await route.fulfill({ json: [{ translations: [{ text: '译文 ' + text, to: 'zh-Hans' }] }] })
  })
  await save({ provider: 'bing', minuteLimits: { bing: 1, google: 1 } })
  await app.evaluate(() => chrome.storage.session.set({ 'ot.google.starts.v1': [Date.now()] }))
  const { command, page } = await site(
    '<main lang=en><p>This is a public paragraph.</p><div><video muted playsinline width="320" height="180"></video><span class="dplayer-subtitle">Translate this subtitle.</span></div></main>',
  )
  await page.evaluate(async () => {
    const video = document.querySelector('video')
    const canvas = document.createElement('canvas')
    canvas.width = 16
    canvas.height = 16
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(10)
    const rec = new MediaRecorder(stream)
    const chunks = []
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    const done = new Promise((resolve) => (rec.onstop = resolve))
    rec.start()
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = i % 2 ? '#111' : '#000'
      ctx.fillRect(0, 0, 16, 16)
      await new Promise((r) => setTimeout(r, 80))
    }
    rec.stop()
    await done
    stream.getTracks().forEach((t) => t.stop())
    video.src = URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || 'video/webm' }))
    video.playbackRate = 0.0625
    await video.play()
  })
  await command('start')
  await eventually(() => sent.length === 1)
  await eventually(async () => (await command('status')).captions === true)
  await eventually(
    async () =>
      (await page.locator('p ' + tr).count()) +
        (await page.locator('[data-open-translate=captions] div').count()) >=
      1,
  )
  await flushFrames(page)
  assert.equal(sent.length, 1)
  assert.deepEqual(calls, [])
  assert.equal((await command('status')).captions, true)
  await save({ minuteLimits: { google: 1 } })
  const overlay = page.locator('[data-open-translate=captions] div')
  await overlay.filter({ hasText: '译文 Translate this subtitle.' }).waitFor()
  await page.locator('p ' + tr).waitFor()
  assert.equal(sent.length, 2)
  assert.deepEqual(sent.map((r) => r.text).sort(), [
    'This is a public paragraph.',
    'Translate this subtitle.',
  ])
  assert.ok(sent.every((r) => r.to === 'zh-Hans' && r.method === 'POST'))
  assert.equal(await page.locator('.dplayer-subtitle').textContent(), 'Translate this subtitle.')
  await command('stop')
  await overlay.waitFor({ state: 'detached' })
  assert.equal((await command('status')).captions, false)
  assert.deepEqual(calls, [])
})

test('modal aria-hidden and inert toggles keep translations intact while translate=no, contenteditable and in-flight mutations reconcile cleanly', async (t) => {
  const { site, save, stub, calls } = await setup(t)
  await save({ scope: 'full' })
  let releaseInFlight
  const inFlight = new Promise((resolve) => {
    releaseInFlight = resolve
  })
  stub(async (text) => {
    if (text === 'Before in-flight edit') await inFlight
    return '译:' + text
  })
  const { page, command } = await site(
    '<!doctype html><html lang="en"><body><div id="root"><main><p id="a">First visible paragraph</p><p id="b">Second visible paragraph</p></main></div><div id="modal" hidden><p id="m">Modal dialog message</p></div></body></html>',
  )
  await command('full')
  await page.locator('#a ' + tr).waitFor()
  await page.locator('#b ' + tr).waitFor()
  assert.equal(calls.length, 2)

  // Open modal: toggle aria-hidden and inert on #root and reveal #modal.
  await page.evaluate(() => {
    const root = document.querySelector('#root')
    root.setAttribute('aria-hidden', 'true')
    root.setAttribute('inert', '')
    document.querySelector('#modal').removeAttribute('hidden')
  })
  await page.locator('#m ' + tr).waitFor()
  await eventually(async () => {
    const status = await command('status')
    return !status.busy && status.done === 3
  })
  assert.equal(await page.locator('#a ' + tr).count(), 1)
  assert.equal(await page.locator('#b ' + tr).count(), 1)
  assert.equal(calls.length, 3, 'opening modal must only translate newly visible modal content')

  // Close modal: remove aria-hidden and inert from #root.
  const flushesBeforeClose = (await command('status')).flushes
  await page.evaluate(() => {
    const root = document.querySelector('#root')
    root.removeAttribute('aria-hidden')
    root.removeAttribute('inert')
    document.querySelector('#modal').setAttribute('hidden', '')
  })
  await eventually(async () => {
    const status = await command('status')
    return status.flushes > flushesBeforeClose && !status.busy
  })
  assert.equal(await page.locator('#a ' + tr).count(), 1)
  assert.equal(await page.locator('#b ' + tr).count(), 1)
  assert.equal(calls.length, 3, 'closing modal must trigger zero re-translation requests')

  // Setting translate="no" on #root restores descendant translations.
  await page.evaluate(() => document.querySelector('#root').setAttribute('translate', 'no'))
  await page.locator('#a ' + tr).waitFor({ state: 'detached' })
  assert.equal(await page.locator('#b ' + tr).count(), 0)

  // Removing translate="no" re-translates, then contenteditable="true" restores again.
  await page.evaluate(() => document.querySelector('#root').removeAttribute('translate'))
  await page.locator('#a ' + tr).waitFor()
  await page.evaluate(() => document.querySelector('#root').setAttribute('contenteditable', 'true'))
  await page.locator('#a ' + tr).waitFor({ state: 'detached' })
  assert.equal(await page.locator('#b ' + tr).count(), 0)
  await page.evaluate(() => document.querySelector('#root').removeAttribute('contenteditable'))
  await page.locator('#a ' + tr).waitFor()

  // Mutating a paragraph while its translation is in flight must not paint stale output.
  await page.evaluate(() => {
    const p = document.createElement('p')
    p.id = 'live'
    p.textContent = 'Before in-flight edit'
    document.querySelector('main').append(p)
  })
  await eventually(() => calls.some((c) => c.text === 'Before in-flight edit'))
  await page.evaluate(() => {
    document.querySelector('#live').firstChild.data = 'After in-flight edit'
  })
  releaseInFlight()
  await page
    .locator('#live ' + tr + ' .text')
    .filter({ hasText: '译:After in-flight edit' })
    .waitFor()
  assert.equal(
    await page
      .locator('#live ' + tr + ' .text')
      .filter({ hasText: 'Before in-flight edit' })
      .count(),
    0,
  )
  await command('stop')
})

test('translation-only mode mutates text in place without reparenting so SPA unmounts and edits survive', async (t) => {
  const { site, save } = await setup(t)
  await save({ mode: 'only' })
  const { page, command } = await site(`<main lang="en">
    <p id="simple">  Hello dashboard  </p>
    <p id="edited">Initial status</p>
    <p id="mixed">Status: <strong id="badge">Active</strong> — click <a href="/details">here</a> to view.</p>
    <p id="unmount">Remove <em>this</em> text node safely.</p>
  </main>`)
  await page.evaluate(() => {
    window.__refs = {
      simpleParent: document.querySelector('#simple'),
      simpleText: document.querySelector('#simple').firstChild,
      editedParent: document.querySelector('#edited'),
      editedText: document.querySelector('#edited').firstChild,
      mixedParent: document.querySelector('#mixed'),
      mixedLead: document.querySelector('#mixed').firstChild,
      mixedTail: document.querySelector('#mixed').lastChild,
      unmountParent: document.querySelector('#unmount'),
      unmountLead: document.querySelector('#unmount').firstChild,
      unmountTail: document.querySelector('#unmount').lastChild,
    }
  })
  await command('start')
  await eventually(async () => (await command('status')).done === 4)
  const translated = await page.evaluate(() => {
    const r = window.__refs
    return {
      wrappers: document.querySelectorAll('[data-ot-wrapper]').length,
      simpleHostCount: r.simpleParent.querySelectorAll('[data-open-translate]').length,
      simpleTextData: r.simpleText.data,
      simpleSameParent: r.simpleText.parentNode === r.simpleParent,
      mixedLeadData: r.mixedLead.data,
      mixedTailData: r.mixedTail.data,
      mixedLeadSameParent: r.mixedLead.parentNode === r.mixedParent,
      mixedTailSameParent: r.mixedTail.parentNode === r.mixedParent,
      badgeConcealed: document.querySelector('#badge').getAttribute('data-ot-concealed'),
    }
  })
  assert.equal(translated.wrappers, 0)
  assert.equal(translated.simpleHostCount, 0)
  assert.equal(translated.simpleSameParent, true)
  assert.equal(translated.simpleTextData, '  译文 Hello dashboard  ')
  assert.equal(translated.mixedLeadSameParent, true)
  assert.equal(translated.mixedTailSameParent, true)
  assert.equal(translated.mixedLeadData, '')
  assert.equal(translated.mixedTailData, '')
  assert.equal(translated.badgeConcealed, 'true')

  // Simulate React/Vue unmounting bare text nodes directly from their original parent.
  const unmountError = await page.evaluate(() => {
    const r = window.__refs
    try {
      r.unmountParent.removeChild(r.unmountLead)
      r.unmountParent.removeChild(r.unmountTail)
      return null
    } catch (err) {
      return err.name + ': ' + err.message
    }
  })
  assert.equal(unmountError, null)

  // Simulate framework updating a translated text node before restore.
  await page.evaluate(() => {
    window.__refs.editedText.data = 'Framework updated'
  })
  await command('stop')
  const restored = await page.evaluate(() => {
    const r = window.__refs
    return {
      simpleTextData: r.simpleText.data,
      editedTextData: r.editedText.data,
      mixedLeadData: r.mixedLead.data,
      mixedTailData: r.mixedTail.data,
      concealedCount: document.querySelectorAll('[data-ot-concealed]').length,
    }
  })
  assert.equal(restored.simpleTextData, '  Hello dashboard  ')
  assert.equal(restored.editedTextData, 'Framework updated')
  assert.equal(restored.mixedLeadData, 'Status: ')
  assert.equal(restored.mixedTailData, ' to view.')
  assert.equal(restored.concealedCount, 0)

  // At non-100% scale, bare text nodes must still be cleared in place without wrappers.
  await save({ mode: 'only', scale: 130 })
  await command('start')
  await eventually(async () => (await command('status')).done === 4)
  const scaled = await page.evaluate(() => {
    const r = window.__refs
    return {
      wrappers: document.querySelectorAll('[data-ot-wrapper]').length,
      simpleSameParent: r.simpleText.parentNode === r.simpleParent,
      simpleData: r.simpleText.data,
    }
  })
  assert.equal(scaled.wrappers, 0)
  assert.equal(scaled.simpleSameParent, true)
  assert.equal(scaled.simpleData, '')
  await command('stop')
  assert.equal(await page.evaluate(() => window.__refs.simpleText.data), '  Hello dashboard  ')
})

test('dual mode preserves flex nowrap rows and grid tracks without shifting sibling items', async (t) => {
  const { site, save } = await setup(t)
  await save({ mode: 'dual' })
  const { page, command } = await site(`<style>
    body { margin: 0; font: 16px/1.4 sans-serif; }
    main { width: 520px; }
    #flex-row { display: flex; flex-wrap: nowrap; align-items: center; gap: 8px; width: 420px; }
    #flex-btn { width: 100px; flex: 0 1 100px; }
    #standalone-grid { display: grid; grid-template-columns: 120px 1fr; gap: 8px; width: 420px; }
    #card-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; width: 520px; }
    #nested-grid { display: grid; grid-template-columns: 60px 1fr; gap: 8px; }
    #nested-flex { display: flex; flex-wrap: nowrap; align-items: center; gap: 8px; }
    #nested-btn { width: 72px; flex: 0 1 72px; }
  </style>
  <main lang="en">
    <div id="flex-row">Toolbar status label<button id="flex-btn">Save</button></div>
    <div id="standalone-grid"><span>Field</span>Grid row content here</div>
    <div id="card-grid">
      <div id="nested-grid"><span>ID</span>Nested grid card text</div>
      <div id="nested-flex">Nested flex card text<button id="nested-btn">Open</button></div>
    </div>
  </main>`)
  const beforeHtml = await page.locator('main').innerHTML()
  const before = await page.evaluate(() => {
    const rect = (sel) => {
      const r = document.querySelector(sel).getBoundingClientRect()
      return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width) }
    }
    return {
      flexChildren: document.querySelector('#flex-row').children.length,
      flexBtn: rect('#flex-btn'),
      standaloneGridChildren: document.querySelector('#standalone-grid').children.length,
      cardGridChildren: document.querySelector('#card-grid').children.length,
      card1: rect('#nested-grid'),
      card2: rect('#nested-flex'),
      nestedBtn: rect('#nested-btn'),
    }
  })

  await command('start')
  await eventually(async () => (await page.locator(tr).count()) === 4)

  const after = await page.evaluate(() => {
    const rect = (sel) => {
      const r = document.querySelector(sel).getBoundingClientRect()
      return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width) }
    }
    const flexNext = document.querySelector('#flex-row').nextElementSibling
    const gridNext = document.querySelector('#standalone-grid').nextElementSibling
    const nestedGridHost = document.querySelector('#nested-grid [data-open-translate=translation]')
    const nestedFlexHost = document.querySelector('#nested-flex [data-open-translate=translation]')
    return {
      flexChildren: document.querySelector('#flex-row').children.length,
      flexHostAfter: flexNext?.getAttribute('data-open-translate') === 'translation',
      flexBtn: rect('#flex-btn'),
      standaloneGridChildren: document.querySelector('#standalone-grid').children.length,
      standaloneGridHostAfter: gridNext?.getAttribute('data-open-translate') === 'translation',
      cardGridChildren: document.querySelector('#card-grid').children.length,
      card1: rect('#nested-grid'),
      card2: rect('#nested-flex'),
      nestedGridCol: nestedGridHost ? getComputedStyle(nestedGridHost).gridColumn : null,
      nestedFlexHostTop: nestedFlexHost ? Math.round(nestedFlexHost.getBoundingClientRect().top) : 0,
      nestedBtn: rect('#nested-btn'),
    }
  })

  assert.equal(after.flexChildren, before.flexChildren)
  assert.equal(after.flexHostAfter, true)
  assert.equal(after.flexBtn.width, before.flexBtn.width)
  assert.equal(after.standaloneGridChildren, before.standaloneGridChildren)
  assert.equal(after.standaloneGridHostAfter, true)
  assert.equal(after.cardGridChildren, before.cardGridChildren)
  assert.equal(after.card1.left, before.card1.left)
  assert.equal(after.card2.left, before.card2.left)
  assert.equal(after.card1.width, before.card1.width)
  assert.equal(after.card2.width, before.card2.width)
  assert.equal(after.card1.top, after.card2.top)
  assert.equal(after.nestedGridCol, '1 / -1')
  assert.equal(after.nestedBtn.width, before.nestedBtn.width)
  assert.ok(after.nestedFlexHostTop > after.nestedBtn.top)

  await command('stop')
  assert.equal(await page.locator('main').innerHTML(), beforeHtml)
})

test('richText prevents nested anchor tags when a provider drops a closing marker', async (t) => {
  const { site, save, stub } = await setup(t)
  await save({ mode: 'dual' })
  stub((text) =>
    text.includes('⟦0⟧') ? '访问 ⟦0⟧第一指南 和 ⟦2⟧第二指南⟦3⟧ 获取详情。' : '译文 ' + text,
  )
  const { page, command } = await site(
    '<main lang="en"><p id="links">Visit <a href="/first">first guide</a> and <a href="/second">second guide</a> for details.</p></main>',
  )
  await command('start')
  await page.locator('#links ' + tr).waitFor()
  const result = await page.locator('#links ' + tr).evaluate((host) => {
    const content = host.shadowRoot.querySelector('.text')
    const anchors = Array.from(content.querySelectorAll('a'))
    return {
      nestedAnchors: content.querySelectorAll('a a').length,
      hrefs: anchors.map((a) => new URL(a.href).pathname),
      lastChildIsText: content.lastChild?.nodeType === Node.TEXT_NODE,
    }
  })
  assert.equal(result.nestedAnchors, 0)
  assert.deepEqual(result.hrefs, ['/first', '/second'])
  assert.equal(result.lastChildIsText, true)
})
