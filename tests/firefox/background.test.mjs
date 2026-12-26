import assert from 'node:assert/strict'
import test from 'node:test'
import { eventually, setup } from './harness.mjs'

test('background RPC persists config, storage.session rate limits and cooldowns, and storage.local access level', async (t) => {
  const { bridge, rpc, save, stub, calls, callFunction } = await setup(t)

  // Verify storage.local.setAccessLevel is callable/supported without error and config persists.
  const storageCheck = await callFunction(bridge, async () => {
    const hasSetAccessLevel = typeof browser.storage.local.setAccessLevel === 'function'
    if (hasSetAccessLevel) {
      await browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    }
    return { hasSetAccessLevel, hasSession: typeof browser.storage.session?.get === 'function' }
  })
  assert.equal(storageCheck.hasSession, true)

  const cfg = await save({ provider: 'google', target: 'zh-CN', style: 'tint' }, true)
  assert.equal(cfg.approved, true)
  assert.equal(cfg.settings.style, 'tint')

  const translated = await rpc('translate', {
    text: 'Session rate limit check',
    provider: 'google',
    source: 'en',
    target: 'zh-CN',
    connectionId: cfg.settings.connectionId,
    group: 'rate-check',
  })
  assert.equal(translated.text, '译文 Session rate limit check')
  assert.equal(calls.length, 1)

  // Verify storage.session recorded Google start timestamp.
  const startsJson = await callFunction(bridge, async () => {
    const data = await browser.storage.session.get('ot.google.starts.v1')
    return JSON.stringify(data['ot.google.starts.v1'] ?? [])
  })
  const starts = JSON.parse(startsJson)
  assert.ok(
    Array.isArray(starts) && starts.length >= 1,
    'Expected ot.google.starts.v1 in storage.session',
  )

  // Return HTTP 429 from BiDi intercept and verify cooldown is recorded in storage.session.
  stub(() => 429)
  await assert.rejects(
    () =>
      rpc('translate', {
        text: 'Trigger rate limit cooldown',
        provider: 'google',
        source: 'en',
        target: 'zh-CN',
        connectionId: cfg.settings.connectionId,
        group: 'rate-limit-429',
      }),
    /http:429/,
  )
  await eventually(async () => {
    const raw = await callFunction(bridge, async () => {
      const data = await browser.storage.session.get('ot.cooldowns.v1')
      return JSON.stringify(data['ot.cooldowns.v1'] ?? {})
    })
    const cooldowns = JSON.parse(raw)
    return typeof cooldowns.google === 'number' && cooldowns.google > Date.now()
  })
})

test('synthetic API key is sent to OpenAI via BiDi intercept and isolated from config and backup', async (t) => {
  const { app, goto, rpc, openaiCalls, callFunction, until, keys } = await setup(t)
  const placeholder = 'test-value-no-real-token'

  await goto('services?engine=openai')
  await until(app, '!!document.querySelector("#api-key")')
  await callFunction(
    app,
    (rawKey) => {
      const key = JSON.parse(rawKey)
      const input = document.querySelector('#api-key')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, key)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    },
    placeholder,
  )
  await until(app, 'document.querySelector("#api-key")?.value?.length > 0')
  // A synthetic click must not save a key. Activate the focused button via WebDriver.
  await callFunction(app, () => {
    const button = document.querySelector('.service-submit button.primary')
    button.click()
    button.focus()
  })
  assert.equal((await rpc('config')).approved, false)
  assert.equal(openaiCalls.length, 0)
  await keys(app, '\ue007')
  await until(app, '(document.querySelector("main")?.textContent ?? "").includes("已设为默认服务")')
  await callFunction(app, () => {
    const buttons = Array.from(document.querySelectorAll('.service-submit button'))
    const testBtn = buttons.find((b) => b.textContent?.trim() === '测试')
    testBtn?.focus()
  })
  await keys(app, '\ue007')

  await until(
    app,
    '(document.querySelector("main")?.textContent ?? "").includes("Hello, world! → 你好，世界！")',
  )
  assert.equal(openaiCalls.length, 1)
  assert.equal(openaiCalls[0].method, 'POST')
  assert.equal(openaiCalls[0].authorization, 'Bearer ' + placeholder)

  // Key must never appear in public config RPC.
  const config = await rpc('config')
  assert.equal(config.approved, true)
  assert.deepEqual(config.configured, ['openai'])
  assert.ok(!JSON.stringify(config).includes(placeholder))

  // Export privacy backup and intercept blob creation to inspect JSON without leaving files behind.
  await goto('privacy')
  const exportedJson = await callFunction(app, async () => {
    let captured = ''
    const originalClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = () => {}
    const origCreate = URL.createObjectURL
    URL.createObjectURL = (blob) => {
      void blob.text().then((text) => {
        captured = text
      })
      return origCreate.call(URL, blob)
    }
    try {
      const buttons = Array.from(document.querySelectorAll('main button'))
      buttons.find((b) => b.textContent?.trim() === '导出')?.click()
      for (let i = 0; i < 40 && !captured; i++) {
        await new Promise((r) => setTimeout(r, 50))
      }
      return captured
    } finally {
      HTMLAnchorElement.prototype.click = originalClick
      URL.createObjectURL = origCreate
    }
  })
  assert.ok(exportedJson.length > 0, 'Expected privacy export JSON')
  assert.ok(!exportedJson.includes(placeholder), 'Synthetic key must not appear in backup')
  assert.equal(JSON.parse(exportedJson).preferences.profiles, undefined)

  // Delete key and verify configured list is cleared.
  await goto('services')
  await callFunction(app, () => {
    window.confirm = () => true
    document.querySelector('button[title="删除密钥"]')?.click()
  })
  await eventually(async () => (await rpc('config')).configured.length === 0)
})

test('permissions.contains, permissions.request guards, contextMenus, and commands.onCommand work on Firefox MV3', async (t) => {
  const { app, bridge, goto, rpc, save, calls, unexpectedRequests, callFunction, until, keys } =
    await setup(t)

  // 1. Background permissions.contains guard rejects ungranted optional provider without network calls.
  const hasGooglePerm = await callFunction(bridge, async () =>
    browser.permissions.contains({ origins: ['https://translate.googleapis.com/*'] }),
  )
  assert.equal(hasGooglePerm, true)
  const cfg = await rpc('save', {
    patch: {
      provider: 'glm',
      profiles: { glm: { model: 'glm-4.5-flash' } },
    },
    secret: 'test-only-synthetic',
    approve: true,
  })
  // Temporary add-ons in Firefox may auto-grant content_script origins; verify the background
  // permissions.contains check receives the exact provider origin and rejects with 'permission' when ungranted.
  await callFunction(bridge, async () => {
    const bg = await browser.runtime.getBackgroundPage()
    bg.__origContains = bg.browser.permissions.contains.bind(bg.browser.permissions)
    bg.__containsQueries = []
    bg.browser.permissions.contains = async (query) => {
      bg.__containsQueries.push(query)
      return false
    }
  })
  try {
    await assert.rejects(
      () =>
        rpc('translate', {
          text: 'Permission check sentence',
          provider: 'glm',
          source: 'en',
          target: 'zh-CN',
          connectionId: cfg.settings.connectionId,
          group: 'perm-check',
        }),
      /permission/,
    )
  } finally {
    const queriesJson = await callFunction(bridge, async () => {
      const bg = await browser.runtime.getBackgroundPage()
      const queries = bg.__containsQueries ?? []
      if (bg.__origContains) bg.browser.permissions.contains = bg.__origContains
      return JSON.stringify(queries)
    })
    assert.deepEqual(JSON.parse(queriesJson), [{ origins: ['https://open.bigmodel.cn/*'] }])
  }
  assert.equal(calls.length, 0)
  assert.equal(unexpectedRequests.length, 0)

  // 2. UI permissions.request guard in src/ui/services.tsx blocks saving when permission is denied.
  await save({ provider: 'google' }, true)
  await goto('services?engine=glm')
  await until(app, '!!document.querySelector(".foot-row .primary")')
  await callFunction(app, () => {
    window.__requested = []
    window.__originalRequest = browser.permissions.request
    browser.permissions.request = async (req) => {
      window.__requested.push(req)
      return false
    }
    document.querySelector('.service-submit button.primary').focus()
  })
  let parsedServicePerm
  try {
    await keys(app, '\ue007')
    await until(app, '!!document.querySelector("[role=alert]")?.textContent')
    parsedServicePerm = JSON.parse(
      await callFunction(app, () =>
        JSON.stringify({
          requested: window.__requested,
          alert: document.querySelector('[role=alert]')?.textContent.trim() ?? '',
        }),
      ),
    )
  } finally {
    await callFunction(app, () => {
      browser.permissions.request = window.__originalRequest
      delete window.__originalRequest
      delete window.__requested
    })
  }
  assert.deepEqual(parsedServicePerm.requested, [{ origins: ['https://open.bigmodel.cn/*'] }])
  assert.ok(parsedServicePerm.alert.length > 0, 'Expected permission denial alert in services UI')
  assert.equal((await rpc('config')).settings.provider, 'google')

  // 3. Document transfer permissions.request guard in src/documents/index.ts blocks remote fetch when denied.
  const transferToken = await callFunction(bridge, async () => {
    const token = crypto.randomUUID()
    const key = 'file:' + token
    const entry = {
      created: Date.now(),
      item: { kind: 'image', name: 'remote.png', url: 'https://remote-fixture.example/pic.png' },
    }
    await browser.storage.session.set({
      [key]: entry,
      'ot.handoffs.v1': [{ key, created: entry.created, size: JSON.stringify(entry).length }],
    })
    return token
  })
  await goto('documents?import=' + transferToken)
  await until(
    app,
    '(document.querySelector("main")?.textContent ?? "").includes("remote-fixture.example")',
  )
  const docPermReq = await callFunction(app, async () => {
    const requested = []
    const orig = browser.permissions.request
    browser.permissions.request = async (req) => {
      requested.push(req)
      return false
    }
    try {
      const buttons = Array.from(document.querySelectorAll('main button'))
      buttons.find((b) => b.offsetParent !== null && b.classList.contains('primary'))?.click()
      for (let i = 0; i < 40; i++) {
        const visibleAlert = Array.from(document.querySelectorAll('.warning, [role=alert]')).find(
          (el) => el.offsetParent !== null && el.textContent?.trim(),
        )
        if (visibleAlert) break
        await new Promise((r) => setTimeout(r, 50))
      }
      const visibleAlert = Array.from(document.querySelectorAll('.warning, [role=alert]')).find(
        (el) => el.offsetParent !== null && el.textContent?.trim(),
      )
      return JSON.stringify({
        requested,
        alert: visibleAlert?.textContent?.trim() ?? '',
      })
    } finally {
      browser.permissions.request = orig
    }
  })
  const parsedDocPerm = JSON.parse(docPermReq)
  assert.deepEqual(parsedDocPerm.requested, [{ origins: ['https://remote-fixture.example/*'] }])
  assert.ok(parsedDocPerm.alert.length > 0, 'Expected permission denial alert in documents UI')
  assert.equal(unexpectedRequests.length, 0)

  // 4. Verify contextMenus and commands registration in the MV3 background event page.
  const entryPoints = await callFunction(bridge, async () => {
    const bg = await browser.runtime.getBackgroundPage()
    const commands = await browser.commands.getAll()
    const menuIds = ['toggle', 'selection', 'input', 'image', 'screenshot']
    const registeredMenus = []
    for (const id of menuIds) {
      await browser.contextMenus.update(id, {})
      registeredMenus.push(id)
    }
    return JSON.stringify({
      commandNames: commands.map((c) => c.name).sort(),
      toggleShortcut: commands.find((c) => c.name === 'toggle')?.shortcut ?? '',
      registeredMenus,
      hasCommandEvent: typeof bg.browser.commands.onCommand.addListener === 'function',
      hasContextMenuEvent: typeof bg.browser.contextMenus.onClicked.addListener === 'function',
    })
  })
  const parsedEntry = JSON.parse(entryPoints)
  assert.deepEqual(parsedEntry.commandNames, [
    'captions',
    'full',
    'input',
    'screenshot',
    'selection',
    'toggle',
  ])
  assert.equal(parsedEntry.toggleShortcut, 'Alt+A')
  assert.deepEqual(parsedEntry.registeredMenus, ['toggle', 'selection', 'input', 'image', 'screenshot'])
  assert.equal(parsedEntry.hasCommandEvent, true)
  assert.equal(parsedEntry.hasContextMenuEvent, true)
})
