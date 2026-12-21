import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const root = new URL('../../', import.meta.url)
const file = (path) => readFileSync(new URL(path, root), 'utf8')
const core = file('src/userscript/updates.js').replace(
  'export function createScriptUpdater',
  'function createScriptUpdater',
)
const base = 'userscript/open-translate'
const header = file(base + '.meta.js')
const field = (key) => header.match(new RegExp('@' + key + '\\s+(.+)'))[1]
const config = {
  key: 'updates',
  version: field('version'),
  name: field('name'),
  namespace: field('namespace'),
  metaURL: field('updateURL'),
  downloadURL: field('downloadURL'),
}
const interval = 12 * 60 * 60 * 1000
const replacement = (version) => header.replace(config.version, version)
const [major, minor] = config.version.split('.').map(Number)
const next = [major, minor + 10, 0].join('.')
const old = '0.0.0'

test('the generated update descriptor is exactly the release header at the pinned main path', () => {
  const script = file(base + '.user.js')
  const pkg = JSON.parse(file('package.json'))
  const lock = JSON.parse(file('package-lock.json'))
  assert.equal(config.version, pkg.version)
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.equal(pkg.repository.url, 'git+' + config.namespace + '.git')
  assert.equal(field('homepageURL'), config.namespace)
  assert.equal(field('supportURL'), pkg.bugs.url)
  assert.equal(field('license'), 'MIT AND ISC AND MPL-2.0 AND Apache-2.0 AND CC0-1.0')
  assert.ok(script.startsWith(header))
  assert.equal(header.split('// ==/UserScript==')[1], '\n')
  assert.ok(header.length < 16384)
  assert.equal(config.namespace, 'https://github.com/652036/open-translate')
  assert.equal(config.metaURL, config.namespace + '/raw/refs/heads/main/' + base + '.meta.js')
  assert.equal(config.downloadURL, config.namespace + '/raw/refs/heads/main/' + base + '.user.js')
  assert.match(header, /@connect\s+github\.com\n/)
  assert.match(header, /@connect\s+raw\.githubusercontent\.com\n/)
  assert.doesNotMatch(header, /token=|@(?:update|download)URL\s+none|@require\s+/i)
})

function fixture() {
  const store = new Map()
  const requests = [],
    alerts = [],
    listeners = [],
    timers = new Map()
  const network = { onLine: true }
  let now = 2_000_000_000_000,
    seq = 0,
    failWrites = false
  const manager = {
    store,
    requests,
    alerts,
    network,
    answer(req) {
      req.onload({ status: 200, responseText: replacement(next) })
    },
    denyStorage() {
      failWrites = true
    },
    tab(frame = false, installed = config.version) {
      const events = {}
      const win = {
        addEventListener: (name, fn) => {
          events[name] = fn
        },
      }
      win.top = frame ? {} : win
      const sandbox = {
        URL,
        window: win,
        document: win,
        navigator: network,
        Date: class extends Date {
          static now() {
            return now
          }
        },
        setTimeout(fn, ms) {
          timers.set(++seq, { at: now + ms, fn })
          return seq
        },
        clearTimeout(id) {
          timers.delete(id)
        },
        GM_getValue: (key, fallback) => store.get(key) ?? fallback,
        GM_setValue(key, val) {
          if (failWrites) throw Error('not permitted')
          const before = store.get(key)
          store.set(key, val)
          for (const listener of listeners) {
            if (listener.sandbox !== sandbox && listener.key === key && before !== val)
              listener.fn(key, before, val, true)
          }
        },
        GM_addValueChangeListener(key, fn) {
          listeners.push({ key, fn, sandbox })
        },
        GM_xmlhttpRequest(options) {
          requests.push(options)
          manager.answer(options)
        },
      }
      const create = vm.runInNewContext(core + '\ncreateScriptUpdater', sandbox)
      const updater = create({ ...config, version: installed })
      updater.start(
        () => {},
        (v) => alerts.push(v),
      )
      return { ...updater, events }
    },
    async advance(ms) {
      const end = now + ms
      for (let guard = 0; guard < 100; guard++) {
        await new Promise((resolve) => setImmediate(resolve))
        const first = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
        if (!first || first[1].at > end) {
          now = end
          return
        }
        now = first[1].at
        timers.delete(first[0])
        first[1].fn()
      }
      throw Error('unexpected timer loop')
    },
    suspend(ms) {
      now += ms
      timers.clear()
    },
  }
  return manager
}

test('twelve-hour clock survives navigation, deduplicates tabs, and alerts only for a new version', async () => {
  const h = fixture()
  const one = h.tab()
  assert.equal(one.state().status, 'idle')
  await h.advance(interval - 1)
  const two = h.tab()
  two.events.pageshow()
  assert.equal(h.requests.length, 0)
  await h.advance(1000)
  assert.equal(h.requests.length, 1)
  const req = h.requests[0]
  assert.equal(req.method, 'GET')
  assert.equal(req.url, config.metaURL)
  assert.equal(req.fetch, true)
  assert.equal(req.redirect, 'follow')
  assert.equal(req.anonymous, true)
  assert.equal(req.data, undefined)
  assert.deepEqual(Object.keys(req.headers), ['Cache-Control'])
  assert.deepEqual(h.alerts, [next])
  assert.equal(two.state().available, next)
  assert.equal(h.tab(false, next).state().available, '')
  await h.advance(interval + 1000)
  assert.equal(h.requests.length, 2)
  assert.deepEqual(h.alerts, [next])
})

test('missed checks collapse to a single attempt on restore, including offline and frame behavior', async () => {
  const h = fixture()
  h.tab(true)
  await h.advance(interval * 2)
  assert.equal(h.store.size, 0)
  const tab = h.tab()
  h.suspend(interval * 4)
  h.network.onLine = false
  tab.events.pageshow()
  await h.advance(500)
  assert.equal(h.requests.length, 0)
  h.network.onLine = true
  tab.events.online()
  tab.events.visibilitychange()
  const another = h.tab()
  await h.advance(30000)
  assert.equal(h.requests.length, 1)
  assert.equal(another.state().available, next)
  h.suspend(interval * 3)
  h.tab()
  await h.advance(30000)
  assert.equal(h.requests.length, 2)
})

test('the version comparison is numeric and redirected query strings are never retained', async () => {
  const h = fixture()
  const tab = h.tab()
  for (const [version, available] of [
    [old, ''],
    [config.version, ''],
    [next, next],
  ]) {
    h.answer = (opts) =>
      opts.onload({
        status: 200,
        responseText: replacement(version).replaceAll('\n', '\r\n'),
        finalUrl:
          config.metaURL.replace('github.com', 'raw.githubusercontent.com').replace('/raw/', '/') +
          '?token=temporary',
      })
    const first = tab.check()
    assert.equal(tab.check(), first)
    await h.advance(500)
    await first
    assert.equal(tab.state().available, available)
    assert.equal(tab.state().status, 'checked')
    assert.equal(JSON.stringify([...h.store]).includes('temporary'), false)
    assert.equal(tab.downloadURL, config.downloadURL)
  }
  assert.equal(h.requests.length, 3)
  assert.deepEqual(h.alerts, [])
  await h.advance(interval - 1000)
  assert.equal(h.requests.length, 3)
})

test('manual checks use public metadata without cookies and keep the original install URL', async () => {
  const raw = config.metaURL.replace('github.com', 'raw.githubusercontent.com').replace('/raw/', '/')
  for (const finalUrl of [config.metaURL, raw, raw.replace('/refs/heads/', '/')]) {
    const h = fixture()
    const tab = h.tab()
    h.answer = (req) => req.onload({ status: 200, responseText: replacement(next), finalUrl })
    const pending = tab.check()
    await h.advance(500)
    await pending
    assert.equal(h.requests.length, 1)
    const [req] = h.requests
    assert.equal(req.anonymous, true)
    assert.equal(req.url, config.metaURL)
    assert.equal(req.data, undefined)
    assert.deepEqual(Object.keys(req.headers), ['Cache-Control'])
    assert.equal(tab.state().available, next)
    assert.equal(tab.downloadURL, config.downloadURL)
  }
})

test('no login pages, duplicates, swapped scripts or arbitrary installer URLs, even on HTTP 200', async () => {
  const h = fixture()
  const tab = h.tab()
  const text = replacement(next)
  for (const response of [
    { status: 404 },
    { status: 403 },
    { responseText: '<html>Sign in to GitHub</html>' },
    { responseText: text.replace(config.name, 'Another script') },
    { responseText: text.replace(config.namespace, 'https://wrong.invalid') },
    { responseText: text.replace(config.downloadURL, 'https://wrong.invalid/download.user.js') },
    { responseText: text.replace(config.metaURL, 'https://wrong.invalid/file.meta.js') },
    { responseText: text.replace(next, '9.0.x') },
    { responseText: text.replace(next, next + '\n// @version 99.0.0') },
    { responseText: text + '\nalert(1)' },
    { responseText: text + ' '.repeat(17000) },
    { finalUrl: 'https://github.com/login' },
    { finalUrl: config.metaURL.replace('https://', 'https://example@') },
    { finalUrl: config.metaURL.replace('/main/', '/other/') },
    { finalUrl: 'https://raw.githubusercontent.com.wrong.invalid/stuff' },
    { finalUrl: 'bad URL' },
  ]) {
    h.answer = (opts) => opts.onload({ status: 200, responseText: text, ...response })
    const done = tab.check()
    await h.advance(500)
    await done
    assert.equal(tab.state().available, '')
    assert.equal(tab.state().status, 'error')
  }
  assert.deepEqual(h.alerts, [])
  h.tab()
  const count = h.requests.length
  await h.advance(interval - 1000)
  assert.equal(h.requests.length, count)
  assert.ok(h.requests.every((req) => req.anonymous === true))
})

test('an unanswered request expires, stale callbacks are ignored and failed storage cannot start a request', async () => {
  const h = fixture()
  h.answer = () => {}
  const tab = h.tab()
  await h.advance(interval + 20000)
  assert.equal(h.requests.length, 1)
  assert.equal(tab.state().status, 'error')
  h.requests[0].onload({ status: 200, responseText: replacement(next) })
  await h.advance(1000)
  assert.equal(tab.state().available, '')
  h.denyStorage()
  await h.advance(interval * 2)
  assert.equal(h.requests.length, 1)
})
