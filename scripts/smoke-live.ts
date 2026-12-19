import assert from 'node:assert/strict'
import { request } from '../src/background/provider'
import { translateText } from '../src/shared/text'

for (const provider of ['google', 'mymemory'] as const) {
  const job = { source: 'en', target: 'zh-CN', tone: 'natural', provider } as const
  const response = await request({ ...job, text: 'Hello world' })
  console.log(provider, 'Hello world →', response)
  assert.match(response, /\p{Script=Han}/u)
}
const sentence = await translateText(
  'Read ⟦0⟧the guide⟦1⟧ and use ⟦2⟧ to start your app.',
  (text) => request({ provider: 'google', source: 'auto', target: 'zh-CN', tone: 'natural', text }),
  [],
  'zh-CN',
  1700,
)
console.log('google', sentence)
assert.match(sentence, /⟦0⟧.+⟦1⟧.+⟦2⟧/)
