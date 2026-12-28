import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { firefox } from 'playwright'

// WebDriver BiDi can load a temporary extension into an isolated Firefox profile.
const profile = await mkdtemp(resolve(tmpdir(), 'open-translate-firefox-'))
await mkdir('test-results', { recursive: true })
const extensionId = 'open-translate@652036.github.io'
await writeFile(
  resolve(profile, 'user.js'),
  `user_pref("browser.shell.checkDefaultBrowser",false);
user_pref("browser.aboutwelcome.enabled",false);
user_pref("browser.newtabpage.enabled",false);
user_pref("browser.startup.page",0);
user_pref("browser.startup.homepage_override.mstone","ignore");
\n`,
)
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end('<!DOCTYPE html><html lang="en"><main><p>Test sentence</p></main></html>')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const child = spawn(process.env.FIREFOX_PATH ?? firefox.executablePath(), [
  '--headless',
  '--no-remote',
  '--profile',
  profile,
  '--remote-debugging-port',
  '0',
  'about:blank',
])
let ws
let seq = 0
const outstanding = new Map()
const watchdog = setTimeout(() => child.kill(), 35000)
function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    outstanding.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(context, expression) {
  const { result, exceptionDetails } = await command('script.evaluate', {
    expression,
    target: { context },
    awaitPromise: true,
  })
  if (exceptionDetails) throw new Error(exceptionDetails.text)
  return result.value
}
async function until(context, expression) {
  for (let i = 0; i < 40; i++) {
    if (await evaluate(context, expression)) return
    await delay(120)
  }
  throw new Error(
    'Did not find ' +
      expression +
      ': ' +
      (await evaluate(context, 'document.body.innerText.slice(0,350)')),
  )
}
try {
  const address = await new Promise((resolve, reject) => {
    let logs = ''
    child.once('exit', () => reject(Error(logs.slice(-1500))))
    child.once('error', reject)
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (data) => {
        logs += data
        const port = logs.match(
          /WebDriver BiDi listening on ws:\/\/(?:127\.0\.0\.1|localhost):(\d+)/,
        )?.[1]
        if (port) resolve('ws://127.0.0.1:' + port + '/session')
      })
  })
  ws = new WebSocket(address)
  await once(ws, 'open')
  ws.onclose = () => {
    for (const { reject } of outstanding.values()) reject(Error('Firefox session closed'))
  }
  ws.onmessage = (event) => {
    const { id, type, result, error, message } = JSON.parse(event.data)
    const pending = outstanding.get(id)
    if (!pending) return
    outstanding.delete(id)
    if (type === 'error') pending.reject(Error(error + ': ' + message))
    else pending.resolve(result)
  }
  const { capabilities } = await command('session.new', {
    capabilities: { alwaysMatch: { browserName: 'firefox' } },
  })
  console.log('Firefox', capabilities.browserVersion)
  const { extension } = await command('webExtension.install', {
    extensionData: { type: 'path', path: resolve(process.env.EXTENSION_PATH ?? 'dist/firefox') },
  })
  assert.equal(extension, extensionId)
  const { contexts } = await command('browsingContext.getTree')
  const { context } = contexts[0]
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  await command('browsingContext.navigate', { context, url, wait: 'complete' })
  await until(context, '!!document.querySelector("[data-open-translate=controls]")')
  console.log('Content script loaded')

  async function keys(...values) {
    const actions = values.flatMap((value) => [
      { type: 'keyDown', value },
      { type: 'keyUp', value },
    ])
    await command('input.performActions', {
      context,
      actions: [{ id: 'keyboard', type: 'key', actions }],
    })
  }
  const tab = '\ue004',
    enter = '\ue007'
  await keys(tab)
  await until(context, 'document.activeElement?.getAttribute("data-ot-focus") === "float"')
  await keys(enter)
  await until(
    context,
    '(() => { const h = document.querySelector("[data-open-translate=controls]"); return h?.getAttribute("data-ot-panel") === "consent" && h?.getAttribute("data-ot-ready") === "true"; })()',
  )
  const { data } = await command('browsingContext.captureScreenshot', { context })
  await writeFile('test-results/firefox.png', Buffer.from(data, 'base64'))
  for (let i = 0; i < 6; i++) {
    if (await evaluate(context, 'document.activeElement?.getAttribute("data-ot-focus") === "services"'))
      break
    await keys(tab)
  }
  await until(context, 'document.activeElement?.getAttribute("data-ot-focus") === "services"')
  await keys(enter)
  let workspace
  for (let i = 0; i < 30 && !workspace; i++) {
    const tree = await command('browsingContext.getTree')
    workspace = tree.contexts.find((t) => t.url.endsWith('/app.html#services'))
    if (!workspace) await delay(160)
  }
  assert.ok(workspace)
  console.log('Service configuration opened from the translation control')
  await command('webExtension.uninstall', { extension })
  await command('session.end')
} finally {
  clearTimeout(watchdog)
  server.close()
  ws?.close()
  if (child.exitCode === null && child.signalCode === null) {
    child.kill()
    await once(child, 'exit')
  }
  await rm(profile, { force: true, recursive: true, maxRetries: 3 })
}
