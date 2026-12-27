import { afterEach, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  NATIVE_IDLE_MS,
  localTranslate,
  releaseTranslators,
  supportsNative,
} from '../../src/shared/native'
import { cancel, newGroup } from '../../src/shared/messages'
import { testSavedService, translateWithSource } from '../../src/shared/translate'
import { defaults } from '../../src/shared/settings'

type MockTranslatorInstance = {
  translate: (text: string) => Promise<string>
  destroy?: () => void
}
type MockOptions = { sourceLanguage: string; targetLanguage: string }
type MockTranslatorApi = {
  availability: (options: MockOptions) => Promise<string>
  create: (options: MockOptions) => Promise<MockTranslatorInstance>
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe('native translator', () => {
  let originalTranslator: PropertyDescriptor | undefined
  let originalUserActivation: PropertyDescriptor | undefined

  const setTranslator = (value: unknown) => {
    Object.defineProperty(globalThis, 'Translator', {
      value,
      writable: true,
      configurable: true,
    })
  }

  const removeTranslator = () => {
    Reflect.deleteProperty(globalThis, 'Translator')
  }

  const setUserActivation = (isActive: boolean) => {
    Object.defineProperty(navigator, 'userActivation', {
      value: { isActive },
      configurable: true,
    })
  }

  beforeEach(() => {
    originalTranslator = Object.getOwnPropertyDescriptor(globalThis, 'Translator')
    originalUserActivation = Object.getOwnPropertyDescriptor(navigator, 'userActivation')
    removeTranslator()
  })

  afterEach(() => {
    releaseTranslators()
    if (originalTranslator) Object.defineProperty(globalThis, 'Translator', originalTranslator)
    else removeTranslator()
    if (originalUserActivation)
      Object.defineProperty(navigator, 'userActivation', originalUserActivation)
    else Reflect.deleteProperty(navigator, 'userActivation')
  })

  test('supportsNative validates Translator shape and required functions', () => {
    assert.equal(supportsNative(), false)

    for (const invalid of [
      undefined,
      null,
      42,
      'Translator',
      true,
      {},
      { availability: async () => 'available' },
      { create: async () => ({ translate: async (s: string) => s }) },
      { availability: 'yes', create: 'yes' },
    ]) {
      setTranslator(invalid)
      assert.equal(supportsNative(), false)
    }

    setTranslator({
      availability: async () => 'available',
      create: async () => ({ translate: async (s: string) => s }),
    })
    assert.equal(supportsNative(), true)

    class NativeTranslatorClass {
      static async availability() {
        return 'available'
      }
      static async create() {
        return { translate: async (s: string) => s }
      }
    }
    setTranslator(NativeTranslatorClass)
    assert.equal(supportsNative(), true)
  })

  test('localTranslate checks availability, maps Chinese codes, short-circuits same language, and caches instances', async () => {
    const settings = { ...defaults(), enhance: false }
    await assert.rejects(() => localTranslate(settings, 'Hello', 'en', 'zh-CN'), /^Error: native$/)

    const seenConfigs: MockOptions[] = []
    let createCalls = 0
    const api: MockTranslatorApi = {
      availability: async (options) => {
        seenConfigs.push(options)
        return 'available'
      },
      create: async () => {
        createCalls++
        return { translate: async (input) => `[tr:${input}]` }
      },
    }
    setTranslator(api)

    assert.equal(await localTranslate(settings, 'Hello', 'en', 'en'), 'Hello')
    assert.equal(createCalls, 0)

    assert.equal(await localTranslate(settings, 'Hello', 'en', 'zh-CN'), '[tr:Hello]')
    assert.equal(await localTranslate(settings, 'World', 'en', 'zh-CN'), '[tr:World]')
    assert.equal(createCalls, 1)
    assert.deepEqual(seenConfigs, [{ sourceLanguage: 'en', targetLanguage: 'zh' }])

    assert.equal(await localTranslate(settings, 'Hello', 'en', 'zh-TW'), '[tr:Hello]')
    assert.equal(createCalls, 2)
    assert.deepEqual(seenConfigs[1], { sourceLanguage: 'en', targetLanguage: 'zh-Hant' })
  })

  test('availability handles unavailable and downloadable states with userActivation', async () => {
    const settings = { ...defaults(), enhance: false }
    let status = 'unavailable'
    let createCalls = 0
    setTranslator({
      availability: async () => status,
      create: async () => {
        createCalls++
        return { translate: async (input: string) => `ok:${input}` }
      },
    })

    await assert.rejects(() => localTranslate(settings, 'Hello', 'en', 'fr'), /^Error: native$/)
    assert.equal(createCalls, 0)

    status = 'downloadable'
    setUserActivation(false)
    await assert.rejects(() => localTranslate(settings, 'Hello', 'en', 'fr'), /^Error: download$/)
    assert.equal(createCalls, 0)

    setUserActivation(true)
    assert.equal(await localTranslate(settings, 'Hello', 'en', 'fr'), 'ok:Hello')
    assert.equal(createCalls, 1)
  })

  test('runtime translate() failure evicts and destroys broken instance so next call recovers', async () => {
    const settings = { ...defaults(), enhance: false }
    let createCalls = 0
    let firstDestroyed = 0
    let secondDestroyed = 0

    setTranslator({
      availability: async () => 'available',
      create: async () => {
        createCalls++
        if (createCalls === 1) {
          return {
            translate: async () => {
              const err = new Error('Model was reclaimed')
              err.name = 'InvalidStateError'
              throw err
            },
            destroy: () => {
              firstDestroyed++
            },
          }
        }
        return {
          translate: async (input: string) => `recovered:${input}`,
          destroy: () => {
            secondDestroyed++
          },
        }
      },
    })

    await assert.rejects(() => localTranslate(settings, 'Hello', 'en', 'ja'), /^Error: native$/)
    await flushMicrotasks()
    assert.equal(createCalls, 1)
    assert.equal(firstDestroyed, 1)

    assert.equal(await localTranslate(settings, 'Hello', 'en', 'ja'), 'recovered:Hello')
    assert.equal(createCalls, 2)
    assert.equal(secondDestroyed, 0)
  })

  test('a synchronous native failure releases the lease and evicts the translator', async () => {
    let destroyed = 0
    let created = 0
    setTranslator({
      availability: async () => 'available',
      create: async () => {
        created++
        return {
          translate: (input: string) => {
            if (created === 1) throw new Error('Translator was disposed')
            return Promise.resolve(input)
          },
          destroy: () => {
            destroyed++
          },
        }
      },
    })
    const settings = { ...defaults(), enhance: false }
    await assert.rejects(localTranslate(settings, 'Hello', 'en', 'ja'), /^Error: native$/)
    assert.equal(destroyed, 1)
    assert.equal(await localTranslate(settings, 'Hi', 'en', 'ja'), 'Hi')
    assert.equal(created, 2)
  })

  test('stale creation rejection after releaseTranslators does not evict a newer live instance', async () => {
    const settings = { ...defaults(), enhance: false }
    const first = deferred<MockTranslatorInstance>()
    let createCalls = 0
    let secondDestroyed = 0

    setTranslator({
      availability: async () => 'available',
      create: () => {
        createCalls++
        if (createCalls === 1) return first.promise
        return Promise.resolve({
          translate: async (input: string) => `v2:${input}`,
          destroy: () => {
            secondDestroyed++
          },
        })
      },
    })

    const pendingFirst = localTranslate(settings, 'First', 'en', 'de')
    await flushMicrotasks()
    assert.equal(createCalls, 1)

    releaseTranslators()

    assert.equal(await localTranslate(settings, 'Second', 'en', 'de'), 'v2:Second')
    assert.equal(createCalls, 2)

    first.reject(new Error('stale create failure'))
    await assert.rejects(() => pendingFirst, /^Error: native$/)
    await flushMicrotasks()

    assert.equal(await localTranslate(settings, 'Third', 'en', 'de'), 'v2:Third')
    assert.equal(createCalls, 2)
    assert.equal(secondDestroyed, 0)
  })

  test('translateText empty and markers errors are preserved without evicting healthy instance', async () => {
    const settings = { ...defaults(), enhance: false }
    let createCalls = 0
    let destroyCalls = 0
    let mode: 'empty' | 'markers' | 'ok' = 'empty'

    setTranslator({
      availability: async () => 'available',
      create: async () => {
        createCalls++
        return {
          translate: async (input: string) => {
            if (mode === 'empty') return '   '
            if (mode === 'markers') return 'unexpected ⟦0⟧ marker'
            return `ok:${input}`
          },
          destroy: () => {
            destroyCalls++
          },
        }
      },
    })

    await assert.rejects(() => localTranslate(settings, 'Hello world', 'en', 'es'), /^Error: empty$/)
    assert.equal(createCalls, 1)
    assert.equal(destroyCalls, 0)

    mode = 'markers'
    await assert.rejects(() => localTranslate(settings, 'Hello world', 'en', 'es'), /^Error: markers$/)
    assert.equal(createCalls, 1)
    assert.equal(destroyCalls, 0)

    mode = 'ok'
    assert.equal(await localTranslate(settings, 'Still healthy', 'en', 'es'), 'ok:Still healthy')
    assert.equal(createCalls, 1)
    assert.equal(destroyCalls, 0)
  })

  test('enhanced auto-detected non-English translation forwards detected src instead of auto', async () => {
    const settings = { ...defaults(), enhance: true }
    const receivedInputs: string[] = []

    setTranslator({
      availability: async () => 'available',
      create: async () => ({
        translate: async (input: string) => {
          receivedInputs.push(input)
          return input
        },
      }),
    })

    // Majority-Japanese text so identify() resolves 'ja'; "mobile chrome" is only masked when source is 'en' or 'auto'.
    const japaneseInput = 'これは日本語の文章で mobile chrome を使っています'
    const jaResult = await localTranslate(settings, japaneseInput, 'auto', 'zh-CN')
    assert.equal(jaResult, japaneseInput)
    assert.equal(receivedInputs[0], japaneseInput)

    // Control: English text with the same phrase gets masked by protectNames().
    const englishInput = 'Use mobile chrome today'
    const enResult = await localTranslate(settings, englishInput, 'auto', 'zh-CN')
    assert.equal(enResult, 'Use 移动版 Chrome today')
    assert.notEqual(receivedInputs[1], englishInput)
  })

  test('releaseTranslators is synchronous, idempotent, and tolerates missing or throwing destroy', async () => {
    const settings = { ...defaults(), enhance: false }
    let destroyed = 0
    let calls = 0

    setTranslator({
      availability: async () => 'available',
      create: async () => {
        calls++
        if (calls === 1) {
          return {
            translate: async (input: string) => input,
            destroy: () => {
              destroyed++
              throw new Error('destroy exploded')
            },
          }
        }
        return { translate: async (input: string) => input }
      },
    })

    await localTranslate(settings, 'One', 'en', 'fr')
    await localTranslate(settings, 'Two', 'en', 'de')

    assert.equal(releaseTranslators(), undefined)
    assert.equal(releaseTranslators(), undefined)
    await flushMicrotasks()
    assert.equal(destroyed, 1)
  })

  test('cancel(group) aborts testSavedService and translateWithSource for native provider and stops further chunks', async () => {
    const settings = {
      ...defaults(),
      provider: 'native' as const,
      source: 'en' as const,
      target: 'zh-CN' as const,
      enhance: false,
    }
    let createCalls = 0
    let destroyCalls = 0
    const translateCalls: string[] = []
    let firstChunkGate = deferred<string>()

    setTranslator({
      availability: async () => 'available',
      create: async () => {
        createCalls++
        return {
          translate: async (input: string) => {
            translateCalls.push(input)
            if (translateCalls.length === 1) return firstChunkGate.promise
            return `ok:${input}`
          },
          destroy: () => {
            destroyCalls++
          },
        }
      },
    })

    // 1. Multi-chunk translateWithSource (> 3,200 bytes) stops before second chunk when group is cancelled.
    const longText = `${'Hello world sentence. '.repeat(180)}\n\n${'Second paragraph sentence. '.repeat(180)}`
    const groupA = newGroup()
    const pendingLong = translateWithSource(settings, longText, groupA)
    await flushMicrotasks()
    assert.equal(translateCalls.length, 1)

    cancel(groupA)
    await assert.rejects(() => pendingLong, /^Error: cancelled$/)
    firstChunkGate.resolve('chunk-1-done')
    await flushMicrotasks()
    assert.equal(translateCalls.length, 1, 'second chunk must not run after cancel(group)')
    assert.equal(destroyCalls, 0, 'caller abort must not evict or destroy healthy cached instance')

    // 2. testSavedService also respects cancel(group) while in flight and reuses healthy instance.
    const testGate = deferred<string>()
    firstChunkGate = testGate
    translateCalls.length = 0
    const groupB = newGroup()
    const pendingTest = testSavedService(settings, groupB)
    await flushMicrotasks()
    assert.equal(translateCalls.length, 1)

    cancel(groupB)
    await assert.rejects(() => pendingTest, /^Error: cancelled$/)
    testGate.resolve('ignored')
    await flushMicrotasks()
    assert.equal(createCalls, 1)
    assert.equal(destroyCalls, 0)

    // Subsequent request on the same healthy cached instance succeeds without recreating.
    const ok = await translateWithSource(settings, 'Fresh request', newGroup())
    assert.equal(ok.text, 'ok:Fresh request')
    assert.equal(createCalls, 1)
    assert.equal(destroyCalls, 0)
  })

  test('pre-aborted signal stops before identify, availability, and create; aborting during availability skips create', async () => {
    const settings = { ...defaults(), enhance: false }
    let availabilityCalls = 0
    let createCalls = 0
    const availabilityGate = deferred<string>()

    setTranslator({
      availability: async () => {
        availabilityCalls++
        return availabilityGate.promise
      },
      create: async () => {
        createCalls++
        return { translate: async (input: string) => input }
      },
    })

    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    await assert.rejects(
      () => localTranslate(settings, 'Hello world', 'auto', 'zh-CN', undefined, alreadyAborted.signal),
      /^Error: cancelled$/,
    )
    assert.equal(availabilityCalls, 0)
    assert.equal(createCalls, 0)

    // Abort while availability is pending (sole caller) -> create must not be called.
    const soleController = new AbortController()
    const solePending = localTranslate(settings, 'Hello', 'en', 'fr', undefined, soleController.signal)
    await flushMicrotasks()
    assert.equal(availabilityCalls, 1)
    assert.equal(createCalls, 0)

    soleController.abort()
    await assert.rejects(() => solePending, /^Error: cancelled$/)
    availabilityGate.resolve('available')
    await flushMicrotasks()
    assert.equal(createCalls, 0, 'api.create must not run when all callers aborted during availability')
  })

  test('aborting one caller does not abort shared api.create or destroy instance for non-aborted sibling', async () => {
    const settings = { ...defaults(), enhance: false }
    let createCalls = 0
    let destroyCalls = 0
    const createGate = deferred<MockTranslatorInstance>()

    setTranslator({
      availability: async () => 'available',
      create: () => {
        createCalls++
        return createGate.promise
      },
    })

    const controllerA = new AbortController()
    const controllerB = new AbortController()
    const callA = localTranslate(settings, 'Alpha', 'en', 'de', undefined, controllerA.signal)
    const callB = localTranslate(settings, 'Beta', 'en', 'de', undefined, controllerB.signal)
    await flushMicrotasks()
    assert.equal(createCalls, 1)

    controllerA.abort()
    await assert.rejects(() => callA, /^Error: cancelled$/)

    createGate.resolve({
      translate: async (input: string) => `tr:${input}`,
      destroy: () => {
        destroyCalls++
      },
    })
    assert.equal(await callB, 'tr:Beta')
    assert.equal(createCalls, 1)
    assert.equal(destroyCalls, 0)
  })

  test('concurrent failure evicts cache immediately for new callers but defers destroy until active siblings settle', async () => {
    const settings = { ...defaults(), enhance: false }
    let createCalls = 0
    let firstDestroyed = 0
    let secondDestroyed = 0
    const siblingGate = deferred<string>()
    const failGate = deferred<string>()

    setTranslator({
      availability: async () => 'available',
      create: async () => {
        createCalls++
        if (createCalls === 1) {
          return {
            translate: async (input: string) => {
              if (input === 'fail') return failGate.promise
              return siblingGate.promise
            },
            destroy: () => {
              firstDestroyed++
            },
          }
        }
        return {
          translate: async (input: string) => `v2:${input}`,
          destroy: () => {
            secondDestroyed++
          },
        }
      },
    })

    const sibling = localTranslate(settings, 'keep', 'en', 'ja')
    const failing = localTranslate(settings, 'fail', 'en', 'ja')
    await flushMicrotasks()
    assert.equal(createCalls, 1)

    // Failing worker triggers eviction immediately, but sibling is still active so destroy() is deferred.
    failGate.reject(new Error('InvalidStateError'))
    await assert.rejects(() => failing, /^Error: native$/)
    await flushMicrotasks()
    assert.equal(firstDestroyed, 0, 'destroy() must be deferred while sibling worker is in flight')

    // New caller immediately creates a fresh instance because broken entry was evicted from active map.
    assert.equal(await localTranslate(settings, 'fresh', 'en', 'ja'), 'v2:fresh')
    assert.equal(createCalls, 2)
    assert.equal(firstDestroyed, 0)
    assert.equal(secondDestroyed, 0)

    // Once active sibling settles, old instance is destroyed exactly once.
    siblingGate.resolve('v1:keep')
    assert.equal(await sibling, 'v1:keep')
    await flushMicrotasks()
    assert.equal(firstDestroyed, 1)
    assert.equal(secondDestroyed, 0)
  })

  test('releaseTranslators defers destroy while a call is in flight and keeps newer instance intact', async () => {
    const settings = { ...defaults(), enhance: false }
    let createCalls = 0
    let firstDestroyed = 0
    let secondDestroyed = 0
    const inFlightGate = deferred<string>()

    setTranslator({
      availability: async () => 'available',
      create: async () => {
        createCalls++
        if (createCalls === 1) {
          return {
            translate: () => inFlightGate.promise,
            destroy: () => {
              firstDestroyed++
            },
          }
        }
        return {
          translate: async (input: string) => `v2:${input}`,
          destroy: () => {
            secondDestroyed++
          },
        }
      },
    })

    const activeCall = localTranslate(settings, 'One', 'en', 'es')
    await flushMicrotasks()
    assert.equal(createCalls, 1)

    releaseTranslators()
    assert.equal(firstDestroyed, 0, 'destroy() must wait until in-flight translate settles')

    assert.equal(await localTranslate(settings, 'Two', 'en', 'es'), 'v2:Two')
    assert.equal(createCalls, 2)
    assert.equal(firstDestroyed, 0)
    assert.equal(secondDestroyed, 0)

    inFlightGate.resolve('v1:One')
    assert.equal(await activeCall, 'v1:One')
    await flushMicrotasks()
    assert.equal(firstDestroyed, 1)
    assert.equal(secondDestroyed, 0)
  })

  test('idle cached TranslatorInstance resets expiry on reuse and destroys automatically after inactivity', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const settings = { ...defaults(), enhance: false }
    let createCalls = 0
    let destroyCalls = 0

    setTranslator({
      availability: async () => 'available',
      create: async () => {
        createCalls++
        return {
          translate: async (input: string) => `v${createCalls}:${input}`,
          destroy: () => {
            destroyCalls++
          },
        }
      },
    })

    assert.equal(await localTranslate(settings, 'First', 'en', 'ko'), 'v1:First')
    assert.equal(createCalls, 1)
    assert.equal(destroyCalls, 0)

    // Advance partway, then reuse -> timer cancels and resets.
    t.mock.timers.tick(NATIVE_IDLE_MS - 1000)
    assert.equal(destroyCalls, 0)
    assert.equal(await localTranslate(settings, 'Second', 'en', 'ko'), 'v1:Second')
    assert.equal(createCalls, 1)

    // Advancing past original deadline does not destroy because reuse reset the timer.
    t.mock.timers.tick(2000)
    assert.equal(destroyCalls, 0)

    // Advancing the remaining idle duration evicts and destroys the cached instance.
    t.mock.timers.tick(NATIVE_IDLE_MS - 2000)
    assert.equal(destroyCalls, 1)

    // Next call creates a fresh instance.
    assert.equal(await localTranslate(settings, 'Third', 'en', 'ko'), 'v2:Third')
    assert.equal(createCalls, 2)
  })
})
