import assert from 'node:assert/strict'
import test from 'node:test'
import { modelIds, modelRequest } from '../../src/background/models'
import { buildRequest, type Job } from '../../src/background/provider'
import { engine, engineIds, validEndpoint } from '../../src/shared/catalog'
import { boundKey } from '../../src/shared/state'

const key = 'synthetic-model-key'
const job: Job = {
  provider: 'custom',
  key,
  source: 'en',
  target: 'zh-CN',
  tone: 'natural',
  text: 'Private paragraph',
}

test('OpenAI-compatible base and full URLs share a prefix for catalogs and chat, not a credential', () => {
  for (const [address, prefix] of [
    ['https://service.example', 'https://service.example/v1'],
    ['https://service.example/', 'https://service.example/v1'],
    ['https://service.example/v1', 'https://service.example/v1'],
    ['https://service.example/proxy/v1/', 'https://service.example/proxy/v1'],
    ['https://service.example:8123/api/v2', 'https://service.example:8123/api/v2'],
    ['https://service.example/chat/completions', 'https://service.example'],
    ['https://service.example/v1/chat/completions/', 'https://service.example/v1'],
    ['http://[::1]:11434/v1', 'http://[::1]:11434/v1'],
  ]) {
    const spec = modelRequest('custom', address, key)
    assert.equal(spec.url.href, prefix + '/models')
    assert.equal(
      buildRequest({ ...job, profile: { url: address } }).url.href,
      prefix + '/chat/completions',
    )
    const vault = { custom: { url: address, key } }
    assert.equal(boundKey(vault, 'custom', address), key)
    assert.equal(boundKey(vault, 'ollama', address), undefined)
    assert.equal(boundKey(vault, 'custom', address + '/'), undefined)
  }
  const relay = 'https://service.example/special/relay'
  assert.equal(buildRequest({ ...job, profile: { url: relay } }).url.href, relay)
  assert.throws(() => modelRequest('custom', relay, key), /modelsPath/)
})

test('Model discovery uses the provider host and auth without cookies, page data or a request body', () => {
  for (const provider of engineIds) {
    const def = engine(provider)
    if (!def.model) {
      assert.throws(() => modelRequest(provider, def.url, key), /modelsPath/)
      continue
    }
    const { url, init } = modelRequest(provider, def.url, key)
    const chat = buildRequest({ ...job, provider })
    assert.equal(url.origin, chat.url.origin)
    assert.equal(url.pathname.endsWith('/models'), true)
    assert.equal(url.href.includes(key), false)
    assert.equal(init.method, 'GET')
    assert.equal(init.body, undefined)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.ok(!JSON.stringify(init).includes(job.text))
    const name =
      provider === 'gemini' ? 'x-goog-api-key' : provider === 'claude' ? 'x-api-key' : 'Authorization'
    const header = new Headers(init.headers).get(name)
    assert.equal(header, name === 'Authorization' ? 'Bearer ' + key : key)
    assert.equal(header, new Headers(chat.init.headers).get(name))
    if (def.free) {
      assert.equal(new Headers(modelRequest(provider, def.url).init.headers).has(name), false)
    } else assert.throws(() => modelRequest(provider, def.url), /key/)
  }
  const listed = (id: 'gemini' | 'claude' | 'github' | 'deepseek') =>
    modelRequest(id, 'https://ignored.example/v1', key)
  assert.equal(
    listed('gemini').url.href,
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
  )
  assert.equal(listed('claude').url.href, 'https://api.anthropic.com/v1/models?limit=1000')
  assert.equal(listed('github').url.href, 'https://models.github.ai/catalog/models')
  assert.equal(listed('deepseek').url.href, 'https://api.deepseek.com/models')
})

test('Malformed endpoints and extra header lines are rejected before catalog requests', () => {
  assert.throws(() => modelRequest('custom', '', key), /endpoint/)
  for (const url of [
    'service.example/v1',
    'https:///service.example/v1',
    'https://@service.example/v1',
    'https://user:pass@service.example/v1',
    'https://*.example/v1',
    'https://a.example/v1?key=value',
    'https://a.example/v1#fragment',
    'https://a.example\\path/v1',
    'https://a.example/line\nbreak/v1',
    'http://service.example/v1',
    'https://service.example/' + 'x'.repeat(1024) + '/v1',
    'file:///some/path',
  ]) {
    assert.equal(validEndpoint(url), false)
    assert.throws(() => modelRequest('custom', url, key), /endpoint/)
    assert.throws(() => buildRequest({ ...job, profile: { url } }), /endpoint/)
  }
  assert.throws(() => modelRequest('custom', 'https://service.example/v1', key + '\r\nFoo: 1'), /key/)
})

test('Only usable unique model IDs become options, including provider-specific catalogs', () => {
  const data = [
    { id: 'team/model:free' },
    { model: ' local:8b ' },
    { name: 'alpha' },
    'alpha',
    { id: key },
    'prefix-' + key,
    null,
    {},
    '<option>',
    'x'.repeat(129),
    'bad\u202evalue',
    'bad\nname',
  ]
  assert.deepEqual(modelIds('custom', { data, next: 'https://other.example/' }, key), [
    'alpha',
    'local:8b',
    'team/model:free',
  ])
  assert.deepEqual(modelIds('github', [{ id: 'org/id', name: 'Display Name' }]), ['org/id'])
  assert.deepEqual(modelIds('qwenMt', { data: ['qwen-max', 'qwen-mt-test'] }), ['qwen-mt-test'])
  assert.deepEqual(
    modelIds('gemini', {
      models: [
        { name: 'models/flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/invalid/path' },
      ],
    }),
    ['flash'],
  )
  for (const bad of [null, {}, [], { data: [null, 1, ''] }, { error: { message: key } }])
    assert.throws(() => modelIds('custom', bad), /modelsEmpty/)
  assert.equal(
    modelIds(
      'custom',
      Array.from({ length: 2100 }, (_, i) => 'v' + i),
    ).length,
    2000,
  )
})
