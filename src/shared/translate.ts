import type { Settings } from './settings'
import { webProvider } from './catalog'
import { localTranslate } from './native'
import { needsSense, senseHints, type LocalWindow } from './senses'
import { rpc, serviceSample, withNativeGroup, type Batch, type Translation } from './messages'

export async function testSavedService(s: Settings, group: string) {
  const target = s.target === 'en' ? 'zh-CN' : s.target
  if (s.provider === 'native')
    return withNativeGroup(group, (signal) =>
      localTranslate(
        { ...s, glossary: [], enhance: false },
        serviceSample,
        'en',
        target,
        undefined,
        signal,
      ),
    )
  const result = await rpc('translate', {
    provider: s.provider,
    connectionId: s.connectionId,
    source: 'en',
    target,
    text: serviceSample,
    group,
    serviceTest: true,
    workspace: true,
  })
  return result.text
}
export async function translate(...args: Parameters<typeof translateWithSource>) {
  return (await translateWithSource(...args)).text
}
export async function translateWithSource(
  s: Settings,
  text: string,
  group: string,
  options: Partial<
    Pick<
      Batch,
      | 'source'
      | 'target'
      | 'hint'
      | 'previous'
      | 'webPrevious'
      | 'webLabel'
      | 'webBio'
      | 'frame'
      | 'senses'
      | 'realtime'
      | 'workspace'
    >
  > & { localContext?: string | LocalWindow } = {},
): Promise<Translation> {
  const { source = s.source, target = s.target, hint } = options
  if (text.length > 30000) throw new Error('length')
  if (s.provider === 'native')
    return {
      text: await withNativeGroup(group, (signal) =>
        localTranslate(s, text, source, target, hint, signal),
      ),
    }
  return rpc('translate', {
    text,
    group,
    hint,
    realtime: options.realtime,
    workspace: options.workspace,
    previous: s.profiles[s.provider]?.context ? options.previous : undefined,
    webPrevious: s.profiles[s.provider]?.pageContext ? options.webPrevious : undefined,
    webLabel: options.webLabel,
    webBio: options.webBio,
    frame: s.profiles[s.provider]?.selectionContext ? options.frame : undefined,
    senses:
      s.enhance && webProvider(s.provider) && needsSense(text, source, target)
        ? (options.senses ?? senseHints(text, options.localContext ?? options.previous))
        : undefined,
    provider: s.provider,
    connectionId: s.connectionId,
    source,
    target,
  })
}
