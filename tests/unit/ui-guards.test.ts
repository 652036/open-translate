import test from 'node:test'
import assert from 'node:assert/strict'
import { h, options, render, type ComponentChildren, type FunctionComponent } from 'preact'
import { useEffect } from 'preact/hooks'
import { build } from 'esbuild'
import { Session } from '../../src/ui/common'
import { Popup, PopupRoot, parseTabUrl } from '../../src/ui/popup'
import { App, type AppPanels } from '../../src/ui/app'
import { Documents } from '../../src/ui/documents'
import { TextPage } from '../../src/ui/text'
import { Files } from '../../src/userscript/files'
import { localTranslate, releaseTranslators } from '../../src/shared/native'
import { defaults, type Settings } from '../../src/shared/settings'
import type { Batch, Config, Message } from '../../src/shared/messages'
import type { DocumentModel } from '../../src/documents/model'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

class FakeNode {
  nodeType: number
  nodeName: string
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  attrs = new Map<string, string>()
  listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  style: Record<string, string> = {}
  offsetHeight = 200
  hidden = false
  disabled = false
  value = ''
  _data = ''
  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }
  get firstChild() {
    return this.childNodes[0] ?? null
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null
  }
  get data() {
    return this._data
  }
  set data(v: string) {
    this._data = String(v)
  }
  get textContent(): string {
    if (this.nodeType === 3) return this._data
    return this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this.childNodes = []
    if (v) this.appendChild(new FakeNode(3, '#text'))
    if (this.childNodes[0]) this.childNodes[0].data = v
  }
  appendChild(child: FakeNode) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  insertBefore(child: FakeNode, ref: FakeNode | null) {
    if (!ref) return this.appendChild(child)
    if (child.parentNode) child.parentNode.removeChild(child)
    const idx = this.childNodes.indexOf(ref)
    child.parentNode = this
    if (idx < 0) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }
  removeChild(child: FakeNode) {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }
  remove() {
    this.parentNode?.removeChild(this)
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value))
    if (name === 'hidden') this.hidden = true
  }
  removeAttribute(name: string) {
    this.attrs.delete(name)
    if (name === 'hidden') this.hidden = false
  }
  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(fn)
  }
  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    this.listeners.get(type)?.delete(fn)
  }
  dispatch(type: string, extra: Record<string, unknown> = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      ...extra,
    }
    for (const fn of this.listeners.get(type) ?? []) fn.call(this, event)
  }
  click() {
    this.dispatch('click')
  }
  find(predicate: (node: FakeNode) => boolean): FakeNode | undefined {
    if (predicate(this)) return this
    for (const child of this.childNodes) {
      const found = child.find(predicate)
      if (found) return found
    }
    return undefined
  }
  findAll(predicate: (node: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
    if (predicate(this)) out.push(this)
    for (const child of this.childNodes) child.findAll(predicate, out)
    return out
  }
}

function makeSession(patch: Partial<Settings> = {}) {
  const s: Settings = { ...defaults('en'), ...patch }
  const config: Config = { settings: s, configured: ['openai'], approved: true }
  return {
    config,
    s,
    t: (_zh: string, en: string) => en,
    save: async () => config,
    reload: async () => config,
    toast: () => {},
    error: () => {},
  }
}

type Env = {
  root: FakeNode
  windowListeners: Map<string, Set<(...args: unknown[]) => void>>
  locationObj: { hash: string; protocol: string; hostname: string; reload: () => void }
  reloadCalls: () => number
  dispatchWindow: (type: string) => void
}

async function withFakeEnv<T>(
  fn: (env: Env) => Promise<T> | T,
  overrides: {
    chrome?: unknown
    confirm?: (message?: string) => boolean
    hash?: string
  } = {},
): Promise<T> {
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevLoc = globalThis.location
  const prevChrome = globalThis.chrome
  const prevConfirm = globalThis.confirm
  const prevInnerWidth = (globalThis as Record<string, unknown>).innerWidth
  const prevRO = (globalThis as Record<string, unknown>).ResizeObserver
  const prevPreRaf = options.requestAnimationFrame

  const docListeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>()
  let reloadCount = 0
  const locationObj = {
    hash: overrides.hash ?? '#text',
    protocol: 'https:',
    hostname: 'example.com',
    reload: () => {
      reloadCount++
    },
  }
  const doc = {
    title: '',
    documentElement: { lang: 'en', dataset: {} as Record<string, string> },
    createElement: (tag: string) => new FakeNode(1, tag.toUpperCase()),
    createElementNS: (_ns: string, tag: string) => new FakeNode(1, tag.toUpperCase()),
    createTextNode: (text: string) => {
      const n = new FakeNode(3, '#text')
      n.data = text
      return n
    },
    getElementById: () => null,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = docListeners.get(type)
      if (!set) {
        set = new Set()
        docListeners.set(type, set)
      }
      set.add(fn)
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      docListeners.get(type)?.delete(fn)
    },
  }
  const win = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    scrollTo: () => {},
    close: () => {},
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = windowListeners.get(type)
      if (!set) {
        set = new Set()
        windowListeners.set(type, set)
      }
      set.add(fn)
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(fn)
    },
  }

  const setGlobal = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })

  setGlobal('document', doc)
  setGlobal('window', win)
  setGlobal('location', locationObj)
  setGlobal('innerWidth', 1280)
  setGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  if (overrides.chrome !== undefined) setGlobal('chrome', overrides.chrome)
  if (overrides.confirm !== undefined) setGlobal('confirm', overrides.confirm)
  options.requestAnimationFrame = (cb) => setTimeout(cb, 0)

  const root = new FakeNode(1, 'DIV')
  try {
    return await fn({
      root,
      windowListeners,
      locationObj,
      reloadCalls: () => reloadCount,
      dispatchWindow: (type: string) => {
        for (const fn of windowListeners.get(type) ?? []) fn({ type })
      },
    })
  } finally {
    render(null, root as unknown as Element)
    await flush()
    options.requestAnimationFrame = prevPreRaf
    const restore = (key: string, prev: unknown) => {
      if (prev === undefined) Reflect.deleteProperty(globalThis, key)
      else setGlobal(key, prev)
    }
    restore('document', prevDoc)
    restore('window', prevWin)
    restore('location', prevLoc)
    restore('chrome', prevChrome)
    restore('confirm', prevConfirm)
    restore('innerWidth', prevInnerWidth)
    restore('ResizeObserver', prevRO)
  }
}

const flush = () => new Promise((r) => setTimeout(r, 15))

test('parseTabUrl and Popup handle malformed http/https tab URLs without crashing', async () => {
  assert.equal(parseTabUrl('https://example.org/docs/guide.pdf')?.hostname, 'example.org')
  assert.equal(parseTabUrl('file:///tmp/demo.pdf')?.protocol, 'file:')
  assert.equal(parseTabUrl('chrome://extensions'), undefined)
  assert.equal(parseTabUrl('http://[::1'), undefined)
  assert.equal(parseTabUrl('https://[invalid'), undefined)
  assert.equal(parseTabUrl('http://'), undefined)
  assert.equal(parseTabUrl(undefined), undefined)

  const fakeChrome = {
    tabs: {
      query: async () => [{ id: 7, url: 'https://[invalid' }],
      sendMessage: async () => ({
        running: false,
        total: 0,
        done: 0,
        failed: 0,
        captions: false,
        blocked: false,
        scope: 'article',
        host: 'fallback.example',
      }),
    },
    runtime: {
      sendMessage: async () => ({ ok: true, value: true }),
      getURL: (p: string) => p,
    },
    i18n: { getUILanguage: () => 'en' },
  }

  await withFakeEnv(
    async ({ root }) => {
      render(h(Session.Provider, { value: makeSession() }, h(Popup, null)), root as unknown as Element)
      await flush()
      assert.match(root.textContent, /fallback\.example/)
      assert.equal(
        root.find((n) => n.attrs.get('role') === 'alert'),
        undefined,
      )
    },
    { chrome: fakeChrome },
  )

  // When content script status is also unavailable, falls back to generic tab label.
  const noStatusChrome = {
    ...fakeChrome,
    tabs: {
      query: async () => [{ id: 8, url: 'http://[::1' }],
      sendMessage: async () => {
        throw new Error('unavailable')
      },
    },
  }
  await withFakeEnv(
    async ({ root }) => {
      render(h(Session.Provider, { value: makeSession() }, h(Popup, null)), root as unknown as Element)
      await flush()
      assert.match(root.textContent, /Current tab/)
      assert.equal(
        root.find((n) => n.attrs.get('role') === 'alert'),
        undefined,
      )
    },
    { chrome: noStatusChrome },
  )
})

test('PopupRoot and userscript overlay ErrorBoundary catch render errors without reloading host page', async () => {
  const session = makeSession()
  const fakeChrome = {
    runtime: {
      sendMessage: async (msg: Message) => {
        if (msg.type === 'config') return { ok: true, value: session.config }
        return { ok: true, value: true }
      },
    },
    storage: {
      onChanged: {
        addListener: () => {},
        removeListener: () => {},
      },
    },
    i18n: { getUILanguage: () => 'en' },
  }

  function Boom(): ComponentChildren {
    throw new Error('popup-render-crash')
  }

  await withFakeEnv(
    async ({ root }) => {
      render(h(PopupRoot, null, h(Boom, null)), root as unknown as Element)
      await flush()
      const alert = root.find((n) => n.attrs.get('role') === 'alert')
      assert.ok(alert, 'PopupRoot should render ErrorBoundary alert fallback')
      assert.match(alert.textContent, /Something went wrong/)
    },
    { chrome: fakeChrome },
  )

  // Bundle src/userscript/index.tsx in-memory to exercise the real userscript App & Popup boundaries.
  const bundled = await build({
    stdin: {
      contents: `
        export { App, Popup } from './src/userscript/index.tsx'
        export { h, render, options } from 'preact'
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'esm',
    loader: { '.css': 'text' },
    jsx: 'automatic',
    jsxImportSource: 'preact',
    define: {
      __OT_SPEECH__: '""',
      __OT_AUDIO_WORKLET__: '""',
      __OT_SCRIPT__: 'true',
      __OT_VERSION__: '"0.6.7"',
      __OT_UPDATE__: JSON.stringify({
        name: 'Open Translate',
        namespace: 'https://example.com',
        version: '0.6.7',
        metaURL: 'https://example.com/meta.js',
        downloadURL: 'https://example.com/user.js',
      }),
    },
  })
  const modUrl =
    'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')

  await withFakeEnv(async ({ root, reloadCalls }) => {
    const userscriptMod = (await import(modUrl)) as {
      App: FunctionComponent<{ c: unknown }>
      h: typeof h
      render: typeof render
      options: typeof options
    }
    const prevBundledRaf = userscriptMod.options.requestAnimationFrame
    userscriptMod.options.requestAnimationFrame = (cb) => setTimeout(cb, 0)
    try {
      let throwPanel = true
      const openedScreens: string[] = []
      let redrawCalls = 0
      const baseSettings = defaults('en')
      const settingsProxy = { ...baseSettings }
      Object.defineProperty(settingsProxy, 'rules', {
        configurable: true,
        get() {
          if (throwPanel) throw new Error('sites-panel-boom')
          return baseSettings.rules
        },
      })
      const controller: Record<string, unknown> = {
        config: { settings: settingsProxy, configured: [], approved: true },
        s: settingsProxy,
        t: (_zh: string, en: string) => en,
        save: async () => controller.config,
        reload: async () => controller.config,
        toast: () => {},
        error: () => {},
        visible: false,
        screen: 'sites',
        query: '',
        pinned: false,
        options: { side: 'right', y: 0.5, hidden: [], tap: 'translate' },
        height: 800,
        dockCenter: 400,
        page: {
          running: false,
          total: 0,
          done: 0,
          failed: 0,
          captions: false,
          blocked: false,
          scope: 'article',
          host: 'example.com',
        },
        open: (screen: string) => {
          openedScreens.push(screen)
          controller.screen = screen
          draw()
        },
        close: () => {
          controller.screen = undefined
          draw()
        },
        run: () => {},
        updateDock: () => {},
        redraw: () => {
          redrawCalls++
          draw()
        },
      }
      const draw = () =>
        userscriptMod.render(
          userscriptMod.h(userscriptMod.App, { c: controller }),
          root as unknown as Element,
        )

      draw()
      await flush()
      const alert = root.find((n) => n.attrs.get('role') === 'alert')
      assert.ok(alert, 'Userscript panel ErrorBoundary should render alert fallback')
      assert.match(alert.textContent, /Something went wrong/)
      // Dialog header stays intact around the panel boundary.
      assert.ok(root.find((n) => n.attrs.get('role') === 'dialog'))

      // Clicking recovery on a non-quick panel returns to 'quick' without calling location.reload().
      throwPanel = false
      const reloadButton = alert.find((n) => n.nodeName === 'BUTTON')
      assert.ok(reloadButton, 'Fallback should render recovery button')
      reloadButton.click()
      await flush()
      assert.equal(reloadCalls(), 0, 'Userscript ErrorBoundary must never call location.reload()')
      assert.deepEqual(openedScreens, ['quick'])
      assert.equal(controller.screen, 'quick')
      assert.equal(
        root.find((n) => n.attrs.get('role') === 'alert'),
        undefined,
      )

      // Test quick-panel crash calls controller.redraw() without location.reload().
      let throwQuick = true
      controller.page = {
        get running() {
          if (throwQuick) throw new Error('quick-boom')
          return false
        },
        total: 0,
        done: 0,
        failed: 0,
        captions: false,
        blocked: false,
        scope: 'article',
        host: 'example.com',
      }
      draw()
      await flush()
      const quickAlert = root.find((n) => n.attrs.get('role') === 'alert')
      assert.ok(quickAlert, 'Quick panel crash should render fallback')
      throwQuick = false
      const beforeRedraw = redrawCalls
      quickAlert.find((n) => n.nodeName === 'BUTTON')!.click()
      await flush()
      assert.equal(reloadCalls(), 0)
      assert.equal(redrawCalls, beforeRedraw + 1)
    } finally {
      userscriptMod.render(null, root as unknown as Element)
      userscriptMod.options.requestAnimationFrame = prevBundledRaf
    }
  })
})

test('Workspace App isolates non-Documents panel crashes, preserves sidebar and Documents session, and clears on switch', async () => {
  const fakeChrome = {
    runtime: {
      getManifest: () => ({ version: '0.6.7' }),
    },
    i18n: { getUILanguage: () => 'en' },
  }

  const siblingPanels = [
    'text',
    'services',
    'settings',
    'sites',
    'privacy',
    'glossary',
    'library',
  ] as const

  for (const failingPanel of siblingPanels) {
    let docMounts = 0
    let docUnmounts = 0

    function StubDocuments({ onSessionChange }: { onSessionChange?: (active: boolean) => void }) {
      useEffect(() => {
        docMounts++
        onSessionChange?.(true)
        return () => {
          docUnmounts++
        }
      }, [])
      return h('div', { 'data-doc-session': 'alive' }, 'Active Document Session')
    }

    function ThrowingPanel() {
      throw new Error(`${failingPanel}-crash`)
    }

    const panels: AppPanels = {
      text: () => h('div', null, 'Text OK'),
      documents: StubDocuments as unknown as typeof Documents,
      services: () => h('div', null, 'Services OK'),
      settings: () => h('div', null, 'Settings OK'),
      sites: () => h('div', null, 'Sites OK'),
      privacy: () => h('div', null, 'Privacy OK'),
      glossary: () => h('div', null, 'Glossary OK'),
      library: () => h('div', null, 'Library OK'),
      [failingPanel]: ThrowingPanel,
    }

    await withFakeEnv(
      async ({ root, locationObj, dispatchWindow, reloadCalls }) => {
        render(
          h(Session.Provider, { value: makeSession() }, h(App, { panels })),
          root as unknown as Element,
        )
        await flush()
        assert.equal(docMounts, 1, `Documents should mount initially (${failingPanel})`)

        // Navigate to the failing panel.
        locationObj.hash = '#' + failingPanel
        dispatchWindow('hashchange')
        await flush()

        // Sidebar navigation and active Documents session remain mounted.
        const sidebar = root.find((n) => n.nodeName === 'ASIDE')
        assert.ok(sidebar, `Sidebar must stay mounted when ${failingPanel} fails`)
        assert.ok(
          root.find((n) => n.attrs.get('data-doc-session') === 'alive'),
          `Active Documents session must stay mounted when ${failingPanel} fails`,
        )
        assert.equal(docMounts, 1)
        assert.equal(docUnmounts, 0)

        const alert = root.find((n) => n.attrs.get('role') === 'alert')
        assert.ok(alert, `Failing panel ${failingPanel} should render ErrorBoundary alert`)

        // Clicking recovery button does not reload the entire workspace page.
        alert.find((n) => n.nodeName === 'BUTTON')!.click()
        await flush()
        assert.equal(
          reloadCalls(),
          0,
          `Panel recovery for ${failingPanel} must not call location.reload()`,
        )

        // Switch to another panel (documents) and confirm the failed panel view is cleared.
        locationObj.hash = '#documents'
        dispatchWindow('hashchange')
        await flush()
        assert.equal(docUnmounts, 0, 'Documents session must remain intact after panel switch')
        const visibleAlerts = root
          .findAll((n) => n.attrs.get('role') === 'alert')
          .filter((node) => {
            let cur: FakeNode | null = node
            while (cur) {
              if (cur.hidden) return false
              cur = cur.parentNode
            }
            return true
          })
        assert.equal(
          visibleAlerts.length,
          0,
          `Switching away from ${failingPanel} must clear the visible failed panel view`,
        )
      },
      { chrome: fakeChrome, hash: '#documents' },
    )
  }
})

test('Documents stops active workers on language change even when confirm is declined and prompts when done === 0', async () => {
  // Case 1: status === 'translate' with done === 0 -> stops immediately and prompts.
  {
    const cancelledGroups: string[] = []
    const translateDeferreds: Array<ReturnType<typeof createDeferred<{ text: string }>>> = []
    let confirmCalls = 0

    const fakeChrome = {
      runtime: {
        sendMessage: async (msg: Message) => {
          if (msg.type === 'cancel') {
            cancelledGroups.push(msg.data as string)
            return { ok: true, value: true }
          }
          if (msg.type === 'translate') {
            const d = createDeferred<{ text: string }>()
            translateDeferreds.push(d)
            return { ok: true, value: await d.promise }
          }
          return { ok: true, value: true }
        },
      },
      i18n: { getUILanguage: () => 'en' },
    }

    await withFakeEnv(
      async ({ root }) => {
        let currentSession = makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' })
        const draw = () =>
          render(
            h(
              Session.Provider,
              { value: currentSession },
              h(Documents, { images: false, active: true }),
            ),
            root as unknown as Element,
          )
        draw()
        await flush()

        // Load a 2-row file via the file input.
        const input = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
        const file = new File(['First line.\n\nSecond line.\n'], 'notes.txt', { type: 'text/plain' })
        input.dispatch('change', { currentTarget: { files: [file], value: 'notes.txt' } })
        await flush()

        // Start translation; workers block with done === 0.
        const translateBtn = root.find(
          (n) => n.nodeName === 'BUTTON' && n.textContent.includes('Translate all'),
        )!
        translateBtn.click()
        await flush()
        assert.ok(translateDeferreds.length >= 1, 'Worker should have started translating')
        assert.match(root.textContent, /0 \/ 2 segments/)

        // Change target language while translating with done === 0 and decline confirm().
        currentSession = makeSession({ provider: 'openai', source: 'en', target: 'ja' })
        draw()
        await flush()

        assert.equal(confirmCalls, 1, 'Should prompt when status === translate even if done === 0')
        assert.equal(cancelledGroups.length, 1, 'Should immediately cancel active translation group')

        // Resolving stale workers afterwards must not write old-language output into UI.
        for (const d of translateDeferreds) d.resolve({ text: '旧语言译文' })
        await flush()
        assert.doesNotMatch(root.textContent, /旧语言译文/)
        assert.match(root.textContent, /Translate all/)
      },
      {
        chrome: fakeChrome,
        confirm: () => {
          confirmCalls++
          return false
        },
      },
    )
  }

  // Case 2: status === 'translate' with done > 0 and user declines confirm() -> stops workers, keeps prior row.
  {
    const cancelledGroups: string[] = []
    const secondDeferred = createDeferred<{ text: string }>()
    let confirmCalls = 0
    let callIndex = 0

    const fakeChrome = {
      runtime: {
        sendMessage: async (msg: Message) => {
          if (msg.type === 'cancel') {
            cancelledGroups.push(msg.data as string)
            return { ok: true, value: true }
          }
          if (msg.type === 'translate') {
            callIndex++
            if (callIndex === 1) return { ok: true, value: { text: '第一行译文' } }
            return { ok: true, value: await secondDeferred.promise }
          }
          return { ok: true, value: true }
        },
      },
      i18n: { getUILanguage: () => 'en' },
    }

    await withFakeEnv(
      async ({ root }) => {
        let currentSession = makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' })
        const draw = () =>
          render(
            h(
              Session.Provider,
              { value: currentSession },
              h(Documents, { images: false, active: true }),
            ),
            root as unknown as Element,
          )
        draw()
        await flush()

        const input = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
        const file = new File(['First line.\n\nSecond line.\n'], 'notes.txt', { type: 'text/plain' })
        input.dispatch('change', { currentTarget: { files: [file], value: 'notes.txt' } })
        await flush()

        root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Translate all'))!.click()
        // Wait past the 130ms render throttle so row 0 flushes into values (done === 1).
        await new Promise((r) => setTimeout(r, 170))

        // Change source language while row 1 is still pending, decline confirm().
        currentSession = makeSession({ provider: 'openai', source: 'fr', target: 'zh-CN' })
        draw()
        await flush()

        assert.equal(confirmCalls, 1)
        assert.equal(
          cancelledGroups.length,
          1,
          'Must cancel active workers even when confirm is declined',
        )

        // Stale row 1 completion must not write into the view.
        secondDeferred.resolve({ text: '过期译文' })
        await flush()
        assert.doesNotMatch(root.textContent, /过期译文/)
      },
      {
        chrome: fakeChrome,
        confirm: () => {
          confirmCalls++
          return false
        },
      },
    )
  }
})

test('Documents passes rows[i - 1].source as previous context when resuming a paused run or retrying failed rows', async () => {
  const seen: Array<{ text: string; previous?: string }> = []
  let failRowTwoOnce = true
  let pauseAfterRowOne = true
  const pauseGate = createDeferred<{ text: string }>()

  const fakeChrome = {
    runtime: {
      sendMessage: async (msg: Message) => {
        if (msg.type === 'cancel') return { ok: true, value: true }
        if (msg.type === 'translate') {
          const batch = msg.data as Batch
          seen.push({ text: batch.text, previous: batch.previous })
          if (batch.text === 'Row one.') return { ok: true, value: { text: '第一行' } }
          if (batch.text === 'Row two.' && pauseAfterRowOne) {
            pauseAfterRowOne = false
            return { ok: true, value: await pauseGate.promise }
          }
          if (batch.text === 'Row two.' && failRowTwoOnce) {
            failRowTwoOnce = false
            return { ok: false, error: 'empty' }
          }
          return { ok: true, value: { text: 'T:' + batch.text } }
        }
        return { ok: true, value: true }
      },
    },
    i18n: { getUILanguage: () => 'en' },
  }

  await withFakeEnv(
    async ({ root }) => {
      render(
        h(
          Session.Provider,
          {
            value: makeSession({
              provider: 'openai',
              source: 'en',
              target: 'zh-CN',
              profiles: { openai: { context: true } },
            }),
          },
          h(Documents, { images: false, active: true }),
        ),
        root as unknown as Element,
      )
      await flush()

      const input = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
      const file = new File(['Row one.\n\nRow two.\n\nRow three.\n'], 'doc.txt', {
        type: 'text/plain',
      })
      input.dispatch('change', { currentTarget: { files: [file], value: 'doc.txt' } })
      await flush()

      // First run: Row one succeeds, Row two pauses, user clicks Stop.
      root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Translate all'))!.click()
      await new Promise((r) => setTimeout(r, 170))
      const stopBtn = root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Stop'))
      assert.ok(stopBtn, 'Stop button should be visible while translating')
      stopBtn.click()
      pauseGate.resolve({ text: 'cancelled-stale' })
      await flush()

      // Resume run: Row one is already translated, Row two fails once with 'empty', Row three succeeds.
      seen.length = 0
      const resumeBtn = root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Resume'))
      assert.ok(resumeBtn, 'Resume button should be visible after pausing with partial progress')
      resumeBtn.click()
      await flush()

      const resumeRowTwo = seen.find((entry) => entry.text === 'Row two.')
      assert.ok(resumeRowTwo, 'Resumed run should translate Row two')
      assert.equal(
        resumeRowTwo.previous,
        'Row one.',
        'Resumed row must receive rows[i - 1].source as previous context',
      )

      // Retry failed row two: only Row two is in work, yet it must still receive Row one as previous.
      seen.length = 0
      const retryBtn = root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Retry'))
      assert.ok(retryBtn, 'Retry button should be visible for failed row')
      retryBtn.click()
      await flush()

      assert.deepEqual(seen, [{ text: 'Row two.', previous: 'Row one.' }])
    },
    { chrome: fakeChrome },
  )
})

test('Userscript Files passes doc.rows[i - 1].source as previous context across skipped rows on resume', async () => {
  const seen: Array<{ text: string; previous?: string }> = []
  let pauseRowTwo = true
  const pauseGate = createDeferred<{ text: string }>()

  const fakeChrome = {
    runtime: {
      sendMessage: async (msg: Message) => {
        if (msg.type === 'cancel') return { ok: true, value: true }
        if (msg.type === 'translate') {
          const batch = msg.data as Batch
          seen.push({ text: batch.text, previous: batch.previous })
          if (batch.text === 'Line A.') return { ok: true, value: { text: '甲' } }
          if (batch.text === 'Line B.' && pauseRowTwo) {
            pauseRowTwo = false
            return { ok: true, value: await pauseGate.promise }
          }
          return { ok: true, value: { text: 'T:' + batch.text } }
        }
        return { ok: true, value: true }
      },
    },
    i18n: { getUILanguage: () => 'en' },
  }

  await withFakeEnv(
    async ({ root }) => {
      render(
        h(
          Session.Provider,
          {
            value: makeSession({
              provider: 'openai',
              source: 'en',
              target: 'zh-CN',
              profiles: { openai: { context: true } },
            }),
          },
          h(Files, null),
        ),
        root as unknown as Element,
      )
      await flush()

      const input = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
      const file = new File(['Line A.\n\nLine B.\n\nLine C.\n'], 'story.txt', {
        type: 'text/plain',
      })
      input.dispatch('change', { currentTarget: { files: [file], value: 'story.txt' } })
      await flush()

      // Translate: Line A succeeds, Line B blocks; wait past 150ms throttle so Line A persists, then Stop.
      const translateBtn = root.find(
        (n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Translate',
      )!
      translateBtn.click()
      await new Promise((r) => setTimeout(r, 180))
      const stopBtn = root.find((n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Stop')
      assert.ok(stopBtn, 'Stop button should be visible while Files is translating')
      stopBtn.click()
      pauseGate.resolve({ text: 'stale' })
      await flush()

      // Continue: Line A is skipped, Line B must still receive previous: 'Line A.' and Line C 'Line B.'.
      seen.length = 0
      const continueBtn = root.find(
        (n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Continue',
      )
      assert.ok(continueBtn, 'Continue button should be visible after stopping with partial progress')
      continueBtn.click()
      await flush()

      assert.deepEqual(seen, [
        { text: 'Line B.', previous: 'Line A.' },
        { text: 'Line C.', previous: 'Line B.' },
      ])
    },
    { chrome: fakeChrome },
  )
})

test('TextPage, Documents, and userscript Files release native translators on provider change and unmount', async () => {
  const originalTranslator = Object.getOwnPropertyDescriptor(globalThis, 'Translator')
  let destroyCalls = 0
  const seedCache = async () => {
    await localTranslate({ ...defaults(), enhance: false }, 'Hello', 'en', 'zh-CN')
  }

  Object.defineProperty(globalThis, 'Translator', {
    value: {
      availability: async () => 'available',
      create: async () => ({
        translate: async (input: string) => `tr:${input}`,
        destroy: () => {
          destroyCalls++
        },
      }),
    },
    writable: true,
    configurable: true,
  })

  try {
    const fakeChrome = {
      runtime: { sendMessage: async () => ({ ok: true, value: true }) },
      i18n: { getUILanguage: () => 'en' },
    }
    const views = [
      { name: 'TextPage', renderView: () => h(TextPage, null) },
      { name: 'Documents', renderView: () => h(Documents, { images: false, active: true }) },
      { name: 'Files', renderView: () => h(Files, null) },
    ]

    for (const view of views) {
      await withFakeEnv(
        async ({ root }) => {
          await seedCache()
          render(
            h(Session.Provider, { value: makeSession({ provider: 'native' }) }, view.renderView()),
            root as unknown as Element,
          )
          await flush()
          assert.equal(destroyCalls, 0, `${view.name} must not release on initial mount`)

          // Switching provider releases cached native translators.
          render(
            h(Session.Provider, { value: makeSession({ provider: 'google' }) }, view.renderView()),
            root as unknown as Element,
          )
          await flush()
          assert.equal(
            destroyCalls,
            1,
            `${view.name} must release native translators on provider change`,
          )

          // Re-seed cache, then unmount -> releases again.
          await seedCache()
          render(null, root as unknown as Element)
          await flush()
          assert.equal(destroyCalls, 2, `${view.name} must release native translators on unmount`)
          destroyCalls = 0
        },
        { chrome: fakeChrome },
      )
    }
  } finally {
    releaseTranslators()
    if (originalTranslator) Object.defineProperty(globalThis, 'Translator', originalTranslator)
    else Reflect.deleteProperty(globalThis, 'Translator')
  }
})

test('Documents fatal error with 3 concurrent workers immediately cancels siblings, preserves fatal error, returns idle, and skips toast', async () => {
  const gates = new Map<string, ReturnType<typeof createDeferred<{ text: string }>>>()
  const cancelledGroups: string[] = []
  const toasts: string[] = []
  let activeGroup = ''

  const fakeChrome = {
    runtime: {
      sendMessage: async (msg: Message) => {
        if (msg.type === 'cancel') {
          const group = msg.data as string
          cancelledGroups.push(group)
          // Simulate background group AbortController rejecting sibling in-flight requests.
          for (const [text, deferred] of gates) {
            if (text !== 'Para 1.') deferred.reject(new Error('cancelled'))
          }
          return { ok: true, value: true }
        }
        if (msg.type === 'translate') {
          const batch = msg.data as Batch
          activeGroup = batch.group
          const deferred = createDeferred<{ text: string }>()
          gates.set(batch.text, deferred)
          try {
            return { ok: true, value: await deferred.promise }
          } catch (err) {
            return { ok: false, error: (err as Error).message }
          }
        }
        return { ok: true, value: true }
      },
    },
    i18n: { getUILanguage: () => 'en' },
  }

  await withFakeEnv(
    async ({ root }) => {
      const session = {
        ...makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' }),
        toast: (msg: string) => toasts.push(msg),
      }
      render(
        h(Session.Provider, { value: session }, h(Documents, { images: false, active: true })),
        root as unknown as Element,
      )
      await flush()

      const input = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
      const file = new File(['Para 1.\n\nPara 2.\n\nPara 3.\n\nPara 4.\n'], 'multi.txt', {
        type: 'text/plain',
      })
      input.dispatch('change', { currentTarget: { files: [file], value: 'multi.txt' } })
      await flush()

      root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Translate all'))!.click()
      await flush()

      // 3 concurrent workers should be active for non-native provider.
      assert.equal(gates.size, 3)

      // First worker fails fatally with http:401.
      gates.get('Para 1.')!.reject(new Error('http:401'))
      await flush()

      assert.deepEqual(cancelledGroups, [activeGroup])
      assert.equal(gates.size, 3, 'Para 4 must not start after fatal error')
      assert.match(root.textContent, /Invalid or expired API key/)
      assert.doesNotMatch(root.textContent, /Translation stopped/)
      // Returned to idle: Translate all button is back, Stop button is gone.
      assert.ok(root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Translate all')))
      assert.equal(
        root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Stop')),
        undefined,
      )
      assert.deepEqual(toasts, [])
    },
    { chrome: fakeChrome },
  )
})

test('Documents clicking Stop within 130ms throttle window preserves buffered rows, enables Resume, and drops stale responses', async () => {
  const rowThreeGate = createDeferred<{ text: string }>()
  const cancelledGroups: string[] = []

  const fakeChrome = {
    runtime: {
      sendMessage: async (msg: Message) => {
        if (msg.type === 'cancel') {
          cancelledGroups.push(msg.data as string)
          return { ok: true, value: true }
        }
        if (msg.type === 'translate') {
          const batch = msg.data as Batch
          if (batch.text === 'Alpha.') return { ok: true, value: { text: '甲译文' } }
          if (batch.text === 'Beta.') return { ok: true, value: { text: '乙译文' } }
          return { ok: true, value: await rowThreeGate.promise }
        }
        return { ok: true, value: true }
      },
    },
    i18n: { getUILanguage: () => 'en' },
  }

  await withFakeEnv(
    async ({ root }) => {
      render(
        h(
          Session.Provider,
          { value: makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' }) },
          h(Documents, { images: false, active: true }),
        ),
        root as unknown as Element,
      )
      await flush()

      const input = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
      const file = new File(['Alpha.\n\nBeta.\n\nGamma.\n'], 'fast.txt', { type: 'text/plain' })
      input.dispatch('change', { currentTarget: { files: [file], value: 'fast.txt' } })
      await flush()

      // Start translation; Alpha and Beta resolve immediately inside the 130ms throttle window, Gamma blocks.
      root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Translate all'))!.click()
      await flush()

      // Click Stop immediately without sleeping past 130ms.
      const stopBtn = root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Stop'))
      assert.ok(stopBtn, 'Stop button should be visible while translating')
      stopBtn.click()
      await flush()

      assert.equal(cancelledGroups.length, 1)
      assert.match(root.textContent, /甲译文/)
      assert.match(root.textContent, /乙译文/)
      assert.ok(
        root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Resume')),
        'Resume button should be visible with preserved progress',
      )

      // Late response after Stop must be dropped.
      rowThreeGate.resolve({ text: '过期丙译文' })
      await flush()
      assert.doesNotMatch(root.textContent, /过期丙译文/)
    },
    { chrome: fakeChrome },
  )
})

test('Userscript Files clicking Stop within 150ms throttle window preserves buffered rows, enables Continue, and drops stale responses', async () => {
  const rowThreeGate = createDeferred<{ text: string }>()
  const cancelledGroups: string[] = []

  const fakeChrome = {
    runtime: {
      sendMessage: async (msg: Message) => {
        if (msg.type === 'cancel') {
          cancelledGroups.push(msg.data as string)
          return { ok: true, value: true }
        }
        if (msg.type === 'translate') {
          const batch = msg.data as Batch
          if (batch.text === 'One.') return { ok: true, value: { text: '一' } }
          if (batch.text === 'Two.') return { ok: true, value: { text: '二' } }
          return { ok: true, value: await rowThreeGate.promise }
        }
        return { ok: true, value: true }
      },
    },
    i18n: { getUILanguage: () => 'en' },
  }

  await withFakeEnv(
    async ({ root }) => {
      render(
        h(
          Session.Provider,
          { value: makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' }) },
          h(Files, null),
        ),
        root as unknown as Element,
      )
      await flush()

      const input = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
      const file = new File(['One.\n\nTwo.\n\nThree.\n'], 'quick.txt', { type: 'text/plain' })
      input.dispatch('change', { currentTarget: { files: [file], value: 'quick.txt' } })
      await flush()

      // Start translation; One and Two resolve immediately inside the 150ms throttle window, Three blocks.
      root.find((n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Translate')!.click()
      await flush()

      // Click Stop immediately without sleeping past 150ms.
      const stopBtn = root.find((n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Stop')
      assert.ok(stopBtn, 'Stop button should be visible while Files is translating')
      stopBtn.click()
      await flush()

      assert.equal(cancelledGroups.length, 1)
      assert.match(root.textContent, /2\/3/, 'Both completed rows must be preserved on Stop')
      assert.ok(
        root.find((n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Continue'),
        'Continue button should be visible after intra-throttle Stop',
      )

      // Late response after Stop must be dropped.
      rowThreeGate.resolve({ text: '过期三' })
      await flush()
      assert.match(root.textContent, /2\/3/)
    },
    { chrome: fakeChrome },
  )
})

test('Documents Close and Files unmount cancel active requests without flushing buffered rows', async () => {
  const docGate = createDeferred<{ text: string }>()
  const fileGate = createDeferred<{ text: string }>()
  const cancelledGroups: string[] = []

  const fakeChrome = {
    runtime: {
      sendMessage: async (msg: Message) => {
        if (msg.type === 'cancel') {
          cancelledGroups.push(msg.data as string)
          return { ok: true, value: true }
        }
        if (msg.type === 'translate') {
          const batch = msg.data as Batch
          if (batch.text === 'D1.') return { ok: true, value: { text: '文档一' } }
          if (batch.text === 'D2.') return { ok: true, value: { text: '文档二' } }
          if (batch.text === 'D3.') return { ok: true, value: await docGate.promise }
          if (batch.text === 'F1.') return { ok: true, value: { text: '文件一' } }
          if (batch.text === 'F2.') return { ok: true, value: { text: '文件二' } }
          return { ok: true, value: await fileGate.promise }
        }
        return { ok: true, value: true }
      },
    },
    i18n: { getUILanguage: () => 'en' },
  }

  await withFakeEnv(
    async ({ root }) => {
      // 1. Documents Close during active run cancels without leaving buffered or late rows.
      render(
        h(
          Session.Provider,
          { value: makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' }) },
          h(Documents, { images: false, active: true }),
        ),
        root as unknown as Element,
      )
      await flush()

      const docInput = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
      docInput.dispatch('change', {
        currentTarget: {
          files: [new File(['D1.\n\nD2.\n\nD3.\n'], 'close.txt', { type: 'text/plain' })],
          value: 'close.txt',
        },
      })
      await flush()
      root.find((n) => n.nodeName === 'BUTTON' && n.textContent.includes('Translate all'))!.click()
      await flush()

      root.find((n) => n.nodeName === 'BUTTON' && n.attrs.get('title') === 'Close file')!.click()
      await flush()
      assert.equal(cancelledGroups.length, 1)
      docGate.resolve({ text: '过期文档三' })
      await flush()
      assert.doesNotMatch(root.textContent, /文档二|过期文档三/)

      // 2. Files unmount during active run cancels cleanly without errors or late writes.
      render(
        h(
          Session.Provider,
          { value: makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' }) },
          h(Files, null),
        ),
        root as unknown as Element,
      )
      await flush()

      const fileInput = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
      fileInput.dispatch('change', {
        currentTarget: {
          files: [new File(['F1.\n\nF2.\n\nF3.\n'], 'unmount.txt', { type: 'text/plain' })],
          value: 'unmount.txt',
        },
      })
      await flush()
      root.find((n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Translate')!.click()
      await flush()

      render(null, root as unknown as Element)
      await flush()
      assert.equal(cancelledGroups.length, 2)
      fileGate.resolve({ text: '过期文件三' })
      await flush()
    },
    { chrome: fakeChrome },
  )
})

test('Userscript Files disposes archive models on replacement, unmount, and post-parse abort', async () => {
  const makeModel = (source: string) => {
    let disposed = 0
    const model: DocumentModel = {
      rows: [{ source }],
      dispose() {
        disposed++
      },
      async serialize() {
        return { content: new Uint8Array(), mime: 'application/octet-stream', extension: 'epub' }
      },
    }
    return { model, disposed: () => disposed }
  }

  await withFakeEnv(async ({ root }) => {
    const first = makeModel('Chapter one.')
    const second = makeModel('Chapter two.')
    const aborted = makeModel('Aborted book.')
    const abortedGate = createDeferred<DocumentModel>()
    let call = 0

    const parseBook = async (): Promise<DocumentModel> => {
      call++
      if (call === 1) return first.model
      if (call === 2) return second.model
      return await abortedGate.promise
    }

    render(
      h(
        Session.Provider,
        { value: makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' }) },
        h(Files, { parseBook }),
      ),
      root as unknown as Element,
    )
    await flush()

    const fileInput = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!
    const pick = (name: string, content = 'zip-bytes') => {
      fileInput.dispatch('change', {
        currentTarget: {
          files: [new File([content], name)],
          value: name,
        },
      })
    }

    // 1. Load first archive model: not disposed while active.
    pick('first.epub')
    await flush()
    assert.equal(first.disposed(), 0)
    assert.match(root.textContent, /first\.epub/)

    // 2. Replace with second archive model: first model is disposed, second stays active.
    pick('second.epub')
    await flush()
    assert.equal(first.disposed(), 1)
    assert.equal(second.disposed(), 0)
    assert.match(root.textContent, /second\.epub/)

    // 3. Abort load after parseBook resolves: aborted model is disposed, active doc stays intact.
    pick('aborted.epub')
    await flush()
    root.find((n) => n.nodeName === 'BUTTON' && n.textContent.trim() === 'Stop')!.click()
    await flush()
    abortedGate.resolve(aborted.model)
    await flush()
    assert.equal(aborted.disposed(), 1)
    assert.equal(second.disposed(), 0)
    assert.match(root.textContent, /second\.epub/)

    // 4. Unmount Files: active archive model is disposed.
    render(null, root as unknown as Element)
    await flush()
    assert.equal(second.disposed(), 1)
  })
})

test('Userscript Files disposes archive model when replaced by plain text and on unmount after post-parse abort', async () => {
  let activeDisposed = 0
  let unmountedDisposed = 0
  const unmountedGate = createDeferred<DocumentModel>()

  const makeModel = (source: string, onDispose: () => void): DocumentModel => ({
    rows: [{ source }],
    dispose: onDispose,
    async serialize() {
      return { content: new Uint8Array(), mime: 'application/octet-stream', extension: 'docx' }
    },
  })

  await withFakeEnv(async ({ root }) => {
    let call = 0
    const parseBook = async (): Promise<DocumentModel> => {
      call++
      if (call === 1) {
        return makeModel('Archive doc.', () => {
          activeDisposed++
        })
      }
      return await unmountedGate.promise
    }

    render(
      h(
        Session.Provider,
        { value: makeSession({ provider: 'openai', source: 'en', target: 'zh-CN' }) },
        h(Files, { parseBook }),
      ),
      root as unknown as Element,
    )
    await flush()

    const fileInput = root.find((n) => n.nodeName === 'INPUT' && n.attrs.get('type') === 'file')!

    // Load archive, then replace with plain text (which omits dispose).
    fileInput.dispatch('change', {
      currentTarget: {
        files: [new File(['docx-bytes'], 'report.docx')],
        value: 'report.docx',
      },
    })
    await flush()
    assert.equal(activeDisposed, 0)

    fileInput.dispatch('change', {
      currentTarget: {
        files: [new File(['Plain text paragraph.'], 'notes.txt', { type: 'text/plain' })],
        value: 'notes.txt',
      },
    })
    await flush()
    assert.equal(activeDisposed, 1)
    assert.match(root.textContent, /notes\.txt/)

    // Start another archive load, unmount before it resolves, then resolve.
    fileInput.dispatch('change', {
      currentTarget: {
        files: [new File(['docx-bytes'], 'late.docx')],
        value: 'late.docx',
      },
    })
    await flush()
    render(null, root as unknown as Element)
    await flush()

    unmountedGate.resolve(
      makeModel('Late archive.', () => {
        unmountedDisposed++
      }),
    )
    await flush()
    assert.equal(unmountedDisposed, 1)
  })
})
