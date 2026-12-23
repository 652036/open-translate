import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { eventually, setup, translation as tr } from './harness.mjs'

const article = `<!doctype html><html lang="en"><head><title>Firefox reader fixture</title></head><body>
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
<pre>Code snippet</pre>
</main><footer>Footer legal</footer></body></html>`

test('floating control mounts and opens service configuration via keyboard', async (t) => {
  const { command, site, until, keys, calls, captureScreenshot } = await setup(t)
  const { page } = await site(
    '<!doctype html><html lang="en"><body><main><p>Test sentence</p></main></body></html>',
  )

  assert.equal(calls.length, 0)
  const tab = '\ue004'
  const enter = '\ue007'
  await keys(page, tab)
  await until(page, 'document.activeElement?.hasAttribute("data-open-translate")')
  await keys(page, enter)
  await delay(250)
  await captureScreenshot(page, 'test-results/firefox.png')
  await keys(page, tab, tab, tab, enter)

  const workspace = await eventually(async () => {
    const tree = await command('browsingContext.getTree')
    return tree.contexts.find((ctx) => ctx.url.endsWith('/app.html#services'))
  })
  assert.ok(workspace)
  assert.equal(calls.length, 0)
})

test('webpage translation handles consent approval, bilingual and single-view rendering, deduplication, and restore', async (t) => {
  const { site, save, rpc, calls, evaluate, until, keys, captureScreenshot } = await setup(t)
  const { page, url, command: tabCommand } = await site(article)
  const before = await evaluate(page, 'document.body.innerHTML')

  // Before consent approval, nothing is translated and no outbound request is sent.
  assert.equal(calls.length, 0)
  assert.equal((await rpc('config')).approved, false)

  // Approve consent directly from the floating control's consent dialog via keyboard.
  const tab = '\ue004'
  const enter = '\ue007'
  for (let i = 0; i < 6; i++) {
    await keys(page, tab)
    if (await evaluate(page, '!!document.activeElement?.hasAttribute("data-open-translate")')) break
  }
  await until(page, '!!document.activeElement?.hasAttribute("data-open-translate")')
  await keys(page, enter)
  await delay(200)
  // Focus order in consent dialog: close button (1st Tab), "同意并翻译" (2nd Tab).
  await keys(page, tab, tab, enter)

  await eventually(async () => (await tabCommand('status')).done === 4)
  assert.equal((await rpc('config')).approved, true)

  // Deduplication: 4 rendered passages (h1, #rich, #same, #more) with 2 identical paragraphs => 3 requests.
  assert.equal(calls.length, 3)
  assert.ok(calls.some((c) => c.text === 'Read ⟦0⟧the guide⟦1⟧ or run ⟦2⟧ now.'))
  assert.ok(
    !calls.some((c) =>
      /Hidden|Protected|Offscreen|Confidential|已经|navigation|Footer|Code snippet|npm run/i.test(
        c.text,
      ),
    ),
  )

  const richHref = await evaluate(
    page,
    `document.querySelector('#rich ${tr}')?.shadowRoot?.querySelector('a')?.getAttribute('href')`,
  )
  assert.equal(richHref, new URL('/guide', url).href)
  const richCode = await evaluate(
    page,
    `document.querySelector('#rich ${tr}')?.shadowRoot?.querySelector('code')?.textContent`,
  )
  assert.equal(richCode, 'npm run start')
  const sameCount = await evaluate(page, `document.querySelectorAll('#same ${tr}, #more ${tr}').length`)
  assert.equal(sameCount, 2)

  await captureScreenshot(page, 'test-results/firefox-web-bilingual.png')

  // Switch to single-view (translation-only) mode without triggering new translation requests.
  await save({ mode: 'only' })
  await until(page, '!!document.querySelector("[data-ot-concealed]")')
  const onlyState = await evaluate(
    page,
    `(() => {
      const link = document.querySelector('#rich > a');
      const translated = document.querySelector('#rich ${tr}');
      return {
        linkHidden: getComputedStyle(link).display === 'none' || link.getBoundingClientRect().height === 0,
        translatedVisible: translated.getBoundingClientRect().height > 0,
      };
    })()`,
  )
  assert.equal(onlyState.linkHidden, true)
  assert.equal(onlyState.translatedVisible, true)
  assert.equal(calls.length, 3, 'switching to translation-only mode must not trigger new requests')

  // Switch back to bilingual mode with tint style.
  await save({ mode: 'dual', style: 'tint' })
  await until(page, `!!document.querySelector('#rich ${tr}')?.shadowRoot?.querySelector('.tint')`)
  assert.equal(calls.length, 3, 'changing styles must not trigger new requests')

  // Restore original page cleanly.
  await tabCommand('stop')
  await until(page, `document.querySelectorAll('${tr}').length === 0`)
  assert.equal(await evaluate(page, 'document.querySelectorAll("[data-ot-concealed]").length'), 0)
  assert.equal(await evaluate(page, 'document.body.innerHTML'), before)
})
