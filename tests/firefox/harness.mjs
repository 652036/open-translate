import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { firefox } from 'playwright'

export const extensionId = 'open-translate@652036.github.io'
export const translation = '[data-open-translate=translation]'

export async function eventually(check, ms = 8000, label = '') {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    last = await check()
    if (last) return last
    await delay(80)
  }
  assert.ok(last, 'Timed out waiting for ' + (label || check.toString().slice(0, 160)))
}

function serializeHeaderValue(header) {
  return header?.value?.value ?? ''
}

function findHeader(headers, name) {
  const lower = name.toLowerCase()
  const match = (headers ?? []).find((h) => h.name.toLowerCase() === lower)
  return match ? serializeHeaderValue(match) : undefined
}

export async function setup(t, options = {}) {
  if (process.env.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS !== '1') {
    throw new Error(
      'Firefox requires opt-in system access for extension-page inspection. See CONTRIBUTING.md for the isolated test command.',
    )
  }
  const profile = await mkdtemp(resolve(tmpdir(), 'open-translate-firefox-'))
  await mkdir('test-results', { recursive: true })
  const uuid = randomUUID()
  const base = `moz-extension://${uuid}/`
  const uuids = JSON.stringify({ [extensionId]: uuid })

  await writeFile(
    resolve(profile, 'user.js'),
    `user_pref("browser.shell.checkDefaultBrowser",false);
user_pref("browser.aboutwelcome.enabled",false);
user_pref("browser.newtabpage.enabled",false);
user_pref("browser.startup.page",0);
user_pref("network.proxy.type",1);
user_pref("network.proxy.http","127.0.0.1");
user_pref("network.proxy.http_port",9);
user_pref("network.proxy.ssl","127.0.0.1");
user_pref("network.proxy.ssl_port",9);
user_pref("network.proxy.no_proxies_on","localhost,127.0.0.1");
user_pref("network.proxy.failover_direct",false);
user_pref("browser.startup.homepage_override.mstone","ignore");
user_pref("extensions.webextensions.uuids",${JSON.stringify(uuids)});
`,
  )

  const routes = new Map()
  let siteCounter = 0
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const entry = routes.get(url.pathname)
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }
    res.writeHead(200, { 'Content-Type': entry.contentType })
    res.end(entry.body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const serverPort = server.address().port

  const child = spawn(process.env.FIREFOX_PATH ?? firefox.executablePath(), [
    '--headless',
    '--no-remote',
    '--profile',
    profile,
    '--remote-debugging-port',
    '0',
    'about:blank',
  ])

  const watchdog = setTimeout(() => child.kill('SIGKILL'), 95000)
  let ws
  let seq = 0
  let installedExtension
  let cleaned = false
  const outstanding = new Map()
  const errors = []
  const calls = []
  const openaiCalls = []
  const unexpectedRequests = []

  let translateStub = (text) => '译文 ' + text
  let openaiStub = () => ({ status: 200, body: { choices: [{ message: { content: '你好，世界！' } }] } })

  function command(method, params = {}) {
    return new Promise((resolvePromise, rejectPromise) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        rejectPromise(new Error('BiDi WebSocket is not open'))
        return
      }
      const id = ++seq
      outstanding.set(id, { resolve: resolvePromise, reject: rejectPromise })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async function handleIntercept(params) {
    const req = params.request
    const url = new URL(req.url)
    try {
      if (url.hostname === 'translate.googleapis.com') {
        const text = url.searchParams.get('q') ?? ''
        const lang = url.searchParams.get('tl') ?? ''
        calls.push({ text, lang, url: url.host })
        const out = await translateStub(text, { url, req })
        if (typeof out === 'number') {
          await command('network.provideResponse', {
            request: req.request,
            statusCode: out,
            reasonPhrase: out === 429 ? 'Too Many Requests' : 'Error',
            headers: [{ name: 'content-type', value: { type: 'string', value: 'application/json' } }],
            body: { type: 'string', value: '{}' },
          })
        } else {
          await command('network.provideResponse', {
            request: req.request,
            statusCode: 200,
            reasonPhrase: 'OK',
            headers: [{ name: 'content-type', value: { type: 'string', value: 'application/json' } }],
            body: { type: 'string', value: JSON.stringify([[[out, text]], null, 'en']) },
          })
        }
        return
      }
      if (url.hostname === 'api.openai.com') {
        const auth = findHeader(req.headers, 'authorization')
        openaiCalls.push({ url: req.url, method: req.method, authorization: auth })
        const out = await openaiStub({ url, req, authorization: auth })
        const status = out.status ?? 200
        await command('network.provideResponse', {
          request: req.request,
          statusCode: status,
          reasonPhrase: status === 200 ? 'OK' : 'Error',
          headers: [{ name: 'content-type', value: { type: 'string', value: 'application/json' } }],
          body: { type: 'string', value: JSON.stringify(out.body ?? {}) },
        })
        return
      }
      unexpectedRequests.push(req.url)
      await command('network.failRequest', { request: req.request })
    } catch (err) {
      errors.push('Intercept handler error: ' + String(err))
      await command('network.failRequest', { request: req.request }).catch(() => {})
    }
  }

  async function cleanup() {
    if (cleaned) return
    cleaned = true
    try {
      if (installedExtension && ws?.readyState === WebSocket.OPEN) {
        await command('webExtension.uninstall', { extension: installedExtension }).catch(() => {})
      }
      if (ws?.readyState === WebSocket.OPEN) {
        await command('session.end').catch(() => {})
      }
    } finally {
      ws?.close()
      server.close()
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        await Promise.race([
          once(child, 'exit'),
          delay(4000, undefined, { ref: false }).then(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
          }),
        ]).catch(() => {})
      }
      clearTimeout(watchdog)
      await rm(profile, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
    }
  }

  t.after(async () => {
    await cleanup()
    if (!options.allowErrors) {
      assert.deepEqual(errors, [], 'Unexpected Firefox page/console errors')
    }
    if (!options.allowUnexpectedRequests) {
      assert.deepEqual(unexpectedRequests, [], 'Unexpected outbound HTTPS requests')
    }
  })

  try {
    const address = await new Promise((resolvePromise, rejectPromise) => {
      let logs = ''
      const timer = setTimeout(
        () => rejectPromise(new Error('Timed out waiting for Firefox BiDi: ' + logs.slice(-1000))),
        20000,
      )
      child.once('exit', () => {
        clearTimeout(timer)
        rejectPromise(new Error('Firefox exited early: ' + logs.slice(-1500)))
      })
      child.once('error', (err) => {
        clearTimeout(timer)
        rejectPromise(err)
      })
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', (chunk) => {
          logs += chunk
          const port = logs.match(
            /WebDriver BiDi listening on ws:\/\/(?:127\.0\.0\.1|localhost):(\d+)/,
          )?.[1]
          if (port) {
            clearTimeout(timer)
            resolvePromise('ws://127.0.0.1:' + port + '/session')
          }
        })
      }
    })

    ws = new WebSocket(address)
    await once(ws, 'open')
    ws.onclose = () => {
      for (const { reject } of outstanding.values()) reject(new Error('Firefox BiDi session closed'))
      outstanding.clear()
    }
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id !== undefined) {
        const pending = outstanding.get(msg.id)
        if (!pending) return
        outstanding.delete(msg.id)
        if (msg.type === 'error') pending.reject(new Error(msg.error + ': ' + msg.message))
        else pending.resolve(msg.result)
        return
      }
      if (msg.type === 'event') {
        if (msg.method === 'log.entryAdded') {
          const entry = msg.params
          const text = String(entry.text ?? '').slice(0, 400)
          if (entry.type === 'javascript') {
            errors.push('JS error: ' + text)
          } else if (
            entry.type === 'console' &&
            entry.level === 'error' &&
            !/favicon|Failed to load resource/i.test(text)
          ) {
            errors.push('Console error: ' + text)
          }
        } else if (msg.method === 'network.beforeRequestSent' && msg.params.isBlocked) {
          void handleIntercept(msg.params)
        }
      }
    }

    const { capabilities } = await command('session.new', {
      capabilities: { alwaysMatch: { browserName: 'firefox' } },
    })
    await command('session.subscribe', {
      events: ['log.entryAdded', 'network.beforeRequestSent'],
    })
    await command('network.addIntercept', {
      phases: ['beforeRequestSent'],
      urlPatterns: [
        { type: 'pattern', protocol: 'https', hostname: 'translate.googleapis.com' },
        { type: 'pattern', protocol: 'https', hostname: 'api.openai.com' },
        { type: 'pattern', protocol: 'https', hostname: 'edge.microsoft.com' },
        { type: 'pattern', protocol: 'https', hostname: 'api.mymemory.translated.net' },
        { type: 'pattern', protocol: 'https', hostname: 'open.bigmodel.cn' },
        { type: 'pattern', protocol: 'https', hostname: 'remote-fixture.example' },
      ],
    })

    const { extension } = await command('webExtension.install', {
      extensionData: { type: 'path', path: resolve('dist/firefox') },
    })
    assert.equal(extension, extensionId)
    installedExtension = extension

    const { contexts } = await command('browsingContext.getTree')
    const bridge = contexts[0].context

    // Keep the initial tab as a persistent extension bridge context so background event page
    // fetch() executes inside a BiDi-tracked browsingContext and is intercepted by network.addIntercept.
    await command('browsingContext.navigate', {
      context: bridge,
      url: base + 'app.html#privacy',
      wait: 'complete',
    })
    await evaluate(
      bridge,
      `(async () => {
        const bg = await browser.runtime.getBackgroundPage();
        const pageFetch = window.fetch.bind(window);
        bg.fetch = (input, init) => {
          if (!init || !init.signal) return pageFetch(input, init);
          const ac = new window.AbortController();
          if (init.signal.aborted) ac.abort();
          else init.signal.addEventListener('abort', () => ac.abort(), { once: true });
          return pageFetch(input, { ...init, signal: ac.signal });
        };
        return true;
      })()`,
    )

    async function openTab(url) {
      const before = new Set((await command('browsingContext.getTree')).contexts.map((c) => c.context))
      const tabId = await callFunction(
        bridge,
        async (rawUrl) => {
          const tab = await browser.tabs.create({ url: JSON.parse(rawUrl), active: true })
          return tab.id
        },
        url,
      )
      const created = await eventually(
        async () => {
          const tree = await command('browsingContext.getTree')
          return tree.contexts.find((c) => !before.has(c.context))
        },
        10000,
        'new tab for ' + url,
      )
      await eventually(
        async () => {
          const tree = await command('browsingContext.getTree')
          const found = tree.contexts.find((c) => c.context === created.context)
          return found && found.url && found.url !== 'about:blank'
        },
        10000,
        'tab navigation to ' + url,
      )
      await eventually(
        () => evaluate(created.context, 'document.readyState === "complete"'),
        10000,
        'document complete for ' + url,
      )
      return { context: created.context, tabId }
    }

    const { context: app } = await openTab(base + 'app.html#text')
    await until(app, '!!document.querySelector("main")')

    async function evaluate(context, expression) {
      const { result, exceptionDetails } = await command('script.evaluate', {
        expression,
        target: { context },
        awaitPromise: true,
        resultOwnership: 'none',
      })
      if (exceptionDetails) {
        throw new Error(exceptionDetails.text || 'Script evaluation failed')
      }
      return deserializeRemoteValue(result)
    }

    async function callFunction(context, fn, ...args) {
      const { result, exceptionDetails } = await command('script.callFunction', {
        functionDeclaration: fn.toString(),
        arguments: args.map((value) => ({ type: 'string', value: JSON.stringify(value) })),
        target: { context },
        awaitPromise: true,
        resultOwnership: 'none',
      })
      if (exceptionDetails) {
        throw new Error(exceptionDetails.text || 'Script callFunction failed')
      }
      return deserializeRemoteValue(result)
    }

    async function until(context, expression, ms = 8000) {
      return eventually(() => evaluate(context, expression), ms, expression)
    }

    async function rpc(type, data) {
      const json = await callFunction(
        bridge,
        async (raw) => {
          const msg = JSON.parse(raw)
          const reply = await browser.runtime.sendMessage(msg)
          return JSON.stringify(reply)
        },
        { type, data },
      )
      const reply = JSON.parse(json)
      if (!reply.ok) throw new Error(reply.error)
      return reply.value
    }

    const save = (patch = {}, approve = true) => rpc('save', { patch, approve })

    if (!options.skipDefaults) {
      await save(
        { locale: 'zh', provider: 'google', target: 'zh-CN', theme: 'light', mode: 'dual', cache: true },
        false,
      )
      await command('browsingContext.reload', { context: app, wait: 'complete' })
      await until(app, '!!document.querySelector(".shell")')
    }

    async function goto(path) {
      const route = path.split('?')[0]
      await command('browsingContext.navigate', {
        context: app,
        url: base + 'app.html#' + path,
        wait: 'complete',
      })
      await until(
        app,
        `!!document.querySelector('nav a[aria-current="page"][href="#' + ${JSON.stringify(route)} + '"]')`,
      )
      await until(app, '!!document.querySelector("main h1")')
    }

    async function site(html, pathname = `/fixture-${++siteCounter}.html`) {
      routes.set(pathname, { contentType: 'text/html; charset=utf-8', body: html })
      const url = `http://127.0.0.1:${serverPort}${pathname}`
      const { context: page, tabId } = await openTab(url)
      await until(page, '!!document.querySelector("[data-open-translate=controls]")')
      const tabCommand = async (action, approved = true) => {
        const json = await callFunction(
          bridge,
          async (raw) => {
            const { tabId: id, action: act, approved: ok } = JSON.parse(raw)
            return JSON.stringify(await browser.tabs.sendMessage(id, { action: act, approved: ok }))
          },
          { tabId, action, approved },
        )
        return JSON.parse(json)
      }
      return { page, url, tabId, command: tabCommand }
    }

    async function openPopup() {
      const { context } = await openTab(base + 'popup.html')
      await until(context, '!!document.querySelector(".popup")')
      return context
    }

    async function keys(context, ...values) {
      const actions = values.flatMap((value) => [
        { type: 'keyDown', value },
        { type: 'keyUp', value },
      ])
      await command('input.performActions', {
        context,
        actions: [{ id: 'keyboard', type: 'key', actions }],
      })
    }

    async function captureScreenshot(context, filePath) {
      const { data } = await command('browsingContext.captureScreenshot', { context })
      await writeFile(filePath, Buffer.from(data, 'base64'))
    }

    return {
      app,
      bridge,
      base,
      capabilities,
      command,
      evaluate,
      callFunction,
      until,
      rpc,
      save,
      goto,
      site,
      openPopup,
      keys,
      captureScreenshot,
      calls,
      openaiCalls,
      errors,
      unexpectedRequests,
      stub: (fn) => {
        translateStub = fn
      },
      onOpenAI: (fn) => {
        openaiStub = fn
      },
    }
  } catch (err) {
    await cleanup()
    throw err
  }
}

function deserializeRemoteValue(remote) {
  if (!remote) return undefined
  switch (remote.type) {
    case 'undefined':
    case 'null':
      return remote.type === 'null' ? null : undefined
    case 'string':
    case 'number':
    case 'boolean':
      return remote.value
    case 'array':
      return (remote.value ?? []).map(deserializeRemoteValue)
    case 'object':
      return Object.fromEntries((remote.value ?? []).map(([k, v]) => [k, deserializeRemoteValue(v)]))
    default:
      return remote.value
  }
}
