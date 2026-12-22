import { afterEach, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { localTranslate, releaseTranslators, supportsNative } from '../../src/shared/native'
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
})
