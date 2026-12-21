import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { setup, eventually, translation as tr } from './harness.mjs'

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
  stub(async () => {
    await delay(550)
    return '不应出现'
  })
  const { page, command } = await site('<main><p>Pending paragraph</p></main>')
  await command('start')
  await eventually(() => calls.length === 1)
  await command('stop')
  await delay(750)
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
  await delay(250)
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
  const { page } = await site(`<html lang="en"><main><p>Unselected <span class="allowed">Visible
 <span style="display:none">Private draft</span>
 <em style="visibility:hidden">Secret snippet</em>
 <span style="opacity:0">Masked note</span>
 words</span> Ignored</p><div style="opacity:0"><p class="allowed">Hidden subtree</p></div></main></html>`)
  await page.locator('span.allowed ' + tr).waitFor()
  await delay(240)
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
  await page.locator(tr + ' .text').waitFor()
  assert.equal(await page.locator(tr).count(), 1)
  assert.equal(calls.length, 2)
  assert.equal((await command('status')).failed, 0)
})
test('revoking translation access stops pending work and rejects a stale tab and its queued approvals', async (t) => {
  const { site, save, app, calls, rpc, goto, stub } = await setup(t)
  const previous = await save({ rules: [{ domain: 'reading.example', action: 'auto' }] })
  let finish
  const paused = new Promise((resolve) => {
    finish = resolve
  })
  stub(async (text) => {
    await paused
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
  await delay(220)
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
  await delay(400)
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
    await page.keyboard.press('Enter')
  }
  await command('input')
  await eventually(() => calls.length === 1)
  assert.equal(calls[0].text, 'world')
  await delay(180)
  assert.equal(await field.inputValue(), 'Hi world!')
  await replace()
  await eventually(async () => (await field.inputValue()) === 'Hi monde!')
  assert.equal(await field.getAttribute('data-count'), '1')
  await field.fill('Good evening')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Space')
  await eventually(() => calls.length === 2)
  assert.equal(calls[1].text, 'Good evening')
  assert.equal(calls[1].lang, 'fr')
  await delay(180)
  assert.equal(await field.inputValue(), 'Good evening   ')
  await field.evaluate((el) => {
    el.value = 'New draft'
  })
  await replace()
  await delay(150)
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
  await delay(240)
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
  await delay(220)
  assert.equal(calls.length, 6)
})
test('X modern profile in the extension bounds the bio, preserves both lines and leaves badges alone', async (t) => {
  const { site, calls, stub, save } = await setup(t)
  await save()
  const { page, command } = await site(
    '<html lang="en"><main><div><h1>Field Notes</h1><div class="whitespace-pre-wrap text-body" dir="auto">Official Badge</div><span>@field_notes</span></div><div id="bio" class="whitespace-pre-wrap text-body" dir="auto">I write books\nex. spotify, netflix</div><a href="/field_notes/about">Joined June 2023</a></main></html>',
    'x.com',
  )
  await page.evaluate(() => history.pushState({}, '', '/field_notes'))
  const original = await page.locator('main').innerHTML()
  stub((text) => text.replace(/I write books (⟦\d+⟧)/, '我$1写书'))
  await command('start')
  const output = page.locator('#bio ' + tr + ' .text')
  await output.waitFor()
  assert.equal(await output.innerText(), '我写书\n曾任职于 Spotify、Netflix')
  assert.equal(calls.length, 1)
  assert.doesNotMatch(calls[0].text, /Badge|Notes|spotify|netflix|June/i)
  assert.equal(await page.locator('main a').innerText(), '2023年6月加入')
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
  await delay(240)
  assert.equal(calls.length, 0)
  await select('#light b')
  await eventually(() => calls.length === 1)
  assert.equal(calls[0].text, 'light')
  await save({ profiles: { google: { selectionContext: true } } })
  stub(() => '天空是⟦0⟧浅⟦1⟧蓝色的。')
  await select('#light b')
  await eventually(() => calls.length === 2)
  assert.equal(calls[1].text, 'The sky was ⟦0⟧light⟦1⟧ blue')
  await select('#draft b')
  await delay(180)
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
    '<main lang=en><p>This is a public paragraph.</p><div><video></video><span class="dplayer-subtitle">Translate this subtitle.</span></div></main>',
  )
  await command('start')
  await eventually(() => sent.length === 1)
  await delay(340)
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

test('hover and triple-space prompt for consent before approval and run immediately after approval', async (t) => {
  const { site, save, calls, rpc } = await setup(t)
  await save({ hover: true, tripleSpace: true, writing: 'fr', floating: false }, false)
  const { page } = await site(
    '<main><p id="p1">Hover before consent</p><p id="p2">Second paragraph</p><textarea>Draft note</textarea></main>',
  )
  assert.equal((await rpc('config')).approved, false)
  await page.keyboard.down('Alt')
  await page.locator('#p1').hover()
  await delay(420)
  // Repeated mousemove while consent is open must not trigger translation or duplicate prompts.
  await page.locator('#p2').hover()
  await delay(150)
  await page.keyboard.up('Alt')
  assert.equal(calls.length, 0)
  // Consent card focus order after page textarea: textarea (Tab 1), Close (Tab 2), Allow & translate (Tab 3).
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.locator('#p1 ' + tr).waitFor()
  assert.equal((await rpc('config')).approved, true)
  assert.deepEqual(
    calls.map((c) => c.text),
    ['Hover before consent'],
  )

  // Revoke approval and verify triple-space prompts for consent and translates immediately once approved.
  await rpc('revoke')
  await save({ hover: false, tripleSpace: true, writing: 'fr', floating: false }, false)
  assert.equal((await rpc('config')).approved, false)
  const field = page.locator('textarea')
  await field.focus()
  await field.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length))
  for (let i = 0; i < 3; i++) await page.keyboard.press('Space')
  await delay(200)
  assert.equal(calls.length, 1)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await eventually(() => calls.some((c) => c.text === 'Draft note' && c.lang === 'fr'))
  await page.keyboard.press('Enter')
  await eventually(async () => (await field.inputValue()) === '译文 Draft note')
})

test('keyboard and touch selections show the quick translate button and open the preview card', async (t) => {
  const { site, save, calls } = await setup(t)
  await save({ selection: true, floating: false })
  const { page } = await site(
    '<main><p id="kb">Keyboard selection words</p><p id="touch">Touch selection phrase</p></main>',
  )
  // Keyboard selection via Shift+ArrowRight extending an initial selection range.
  await page.evaluate(() => {
    const p = document.querySelector('#kb')
    const r = document.createRange()
    r.setStart(p.firstChild, 0)
    r.setEnd(p.firstChild, 1)
    const s = getSelection()
    s.removeAllRanges()
    s.addRange(r)
  })
  await page.keyboard.down('Shift')
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.up('Shift')
  await delay(120)
  // Quick translate button is the only button in the closed overlay root (floating: false).
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await eventually(() => calls.some((c) => c.text === 'Keyboard'))
  await page.keyboard.press('Escape')

  // Touch / selectionchange selection without mouseup.
  await page.evaluate(() => {
    const s = getSelection()
    s.removeAllRanges()
    s.selectAllChildren(document.querySelector('#touch'))
  })
  await delay(260)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await eventually(() => calls.some((c) => c.text === 'Touch selection phrase'))
})

test('bilingual hover restores a single translated paragraph without touching siblings', async (t) => {
  const { site, save } = await setup(t)
  await save({ hover: true, mode: 'dual' })
  const { page, command } = await site(
    '<main><p id="p1">First bilingual paragraph</p><p id="p2">Second bilingual paragraph</p></main>',
  )
  await command('start')
  await page.locator('#p1 ' + tr).waitFor()
  await page.locator('#p2 ' + tr).waitFor()
  await page.keyboard.down('Alt')
  await page.locator('#p1').hover()
  await page.locator('#p1 ' + tr).waitFor({ state: 'detached' })
  await page.keyboard.up('Alt')
  await delay(240)
  assert.equal(await page.locator('#p1 ' + tr).count(), 0)
  assert.equal(await page.locator('#p2 ' + tr).count(), 1)
  // Hovering the restored paragraph again re-translates only that paragraph.
  await page.keyboard.down('Alt')
  await page.locator('#p1').hover()
  await page.locator('#p1 ' + tr).waitFor()
  await page.keyboard.up('Alt')
  assert.equal(await page.locator('#p2 ' + tr).count(), 1)
})

test('open Shadow DOM inputs, non-breaking triple-space and mid-text cursors replace safely without form submit', async (t) => {
  const { site, save, calls } = await setup(t)
  await save({ tripleSpace: true, writing: 'fr', floating: false })
  const { page, command } = await site(`<main>
    <form id="f">
      <input-host></input-host>
      <secret-host></secret-host>
      <protected-host translate="no"></protected-host>
    </form>
    <div id="rich" contenteditable="true">Hello world</div>
  </main>
  <script>
    document.querySelector('#f').addEventListener('submit', (e) => {
      e.preventDefault()
      window.submitted = true
    })
    document.querySelector('input-host').attachShadow({ mode: 'open' }).innerHTML =
      '<input id="s-in" type="text" value="Shadow draft">'
    document.querySelector('secret-host').attachShadow({ mode: 'open' }).innerHTML =
      '<input id="s-pw" type="password" value="TOP_SECRET">'
    document.querySelector('protected-host').attachShadow({ mode: 'open' }).innerHTML =
      '<input id="s-no" type="text" value="NO_TRANSLATE">'
  </script>`)

  // Sensitive and [translate=no] fields inside open Shadow DOM must be excluded.
  await page.locator('secret-host input').focus()
  await command('input')
  await page.locator('protected-host input').focus()
  await command('input')
  await delay(150)
  assert.equal(calls.length, 0)

  // Normal input inside open Shadow DOM is captured and replaced via Enter without submitting form.
  await page.locator('input-host input').focus()
  await command('input')
  await eventually(() => calls.some((c) => c.text === 'Shadow draft' && c.lang === 'fr'))
  await page.keyboard.press('Enter')
  await eventually(
    async () => (await page.locator('input-host input').inputValue()) === '译文 Shadow draft',
  )
  assert.equal(await page.evaluate(() => !!window.submitted), false)

  // Mid-text triple-space in contenteditable (including NBSP inserted by browser) strips spaces before caret.
  await page.locator('#rich').focus()
  await page.evaluate(() => {
    const el = document.querySelector('#rich')
    const r = document.createRange()
    r.setStart(el.firstChild, 5)
    r.collapse(true)
    const s = getSelection()
    s.removeAllRanges()
    s.addRange(r)
  })
  for (let i = 0; i < 3; i++) await page.keyboard.press('Space')
  await eventually(() => calls.some((c) => c.text === 'Hello world' && c.lang === 'fr'))
  await page.keyboard.press('Enter')
  await eventually(async () => (await page.locator('#rich').textContent()) === '译文 Hello world')
  assert.ok(!calls.some((c) => /TOP_SECRET|NO_TRANSLATE/.test(c.text)))
})
