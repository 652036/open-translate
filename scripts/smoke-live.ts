import assert from 'node:assert/strict'
import { request } from '../src/background/provider'
import { translateText } from '../src/shared/text'

// Only fixed, synthetic phrases. A failure at one service should not hide
// the results from the others. No user preferences or API keys are loaded.
for (const provider of ['google', 'bing', 'mymemory'] as const) {
  try {
    const job = { source: 'en', target: 'zh-CN', tone: 'natural', provider } as const
    const response = await request({ ...job, text: 'Hello world' })
    console.log(provider, 'Hello world →', response)
    assert.match(response, /\p{Script=Han}/u)
    if (provider === 'mymemory') continue
    const sentence = await translateText(
      'Read ⟦0⟧the guide⟦1⟧ and use ⟦2⟧ to start your app.',
      (text) => request({ ...job, source: 'auto', text }),
      [],
      'zh-CN',
      1700,
    )
    console.log(provider, sentence)
    assert.match(sentence, /⟦0⟧.+⟦1⟧.+⟦2⟧/)
  } catch (err) {
    console.error(provider, err instanceof Error ? err.message : 'request failed')
    process.exitCode = 1
  }
}
