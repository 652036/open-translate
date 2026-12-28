import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import {
  CircleCheck,
  Globe2,
  KeyRound,
  LoaderCircle,
  Monitor,
  Trash2,
  FlaskConical,
} from 'lucide-preact'
import {
  type EngineId,
  engine,
  engineIds,
  endpoint,
  supportsPrompt,
  supportsContext,
  supportsSelectionContext,
  webProvider,
} from '../shared/catalog'
import { burstLimit, burstMs } from '../background/rate'
import { cancel, newGroup, serviceSample } from '../shared/messages'
import { testSavedService } from '../shared/translate'
import { explain } from '../shared/errors'
import { supportsNative } from '../shared/native'
import { isUserscript, scriptBridge, scrollPanelToTop } from '../shared/platform'
import { boundKey, type State } from '../shared/state'
import { grantService, ModelPicker, serviceError } from './model-picker'
import { ProviderSelect, Toggle, useSession } from './common'

export function Services({ requested }: { requested?: string }) {
  const { s, config, t, save, toast, error } = useSession()
  const initial = engineIds.find((id) => id === requested) ?? s.provider
  const [id, select] = useState<EngineId>(initial)
  const def = engine(id)
  const profile = s.profiles[id]
  const [url, setURL] = useState(endpoint(id, profile))
  const [model, setModel] = useState(profile?.model ?? def.model ?? '')
  const [region, setRegion] = useState(profile?.region ?? '')
  const [guide, setGuide] = useState(profile?.guide ?? '')
  const [context, setContextual] = useState(!!profile?.context)
  const [pageContext, setPageContext] = useState(!!profile?.pageContext)
  const [selectionContext, setSelectionContext] = useState(!!profile?.selectionContext)
  const [minuteLimit, setMinuteLimit] = useState(webProvider(id) ? String(s.minuteLimits[id] ?? '') : '')
  const [token, setToken] = useState<string>()
  const [savedKey, setSavedKey] = useState('')
  const [failure, setFailure] = useState('')
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadingModels, setLoadingModels] = useState(false)
  const mounted = useRef(true)
  const testGroup = useRef<string | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (testGroup.current) {
        cancel(testGroup.current)
        testGroup.current = null
      }
    }
  }, [])
  const address = url.trim()
  const known = config.configured.includes(id) && address === endpoint(id, profile)
  // Never put a userscript key in the page DOM or a public config response.
  const credential = () =>
    token?.trim() ?? (known ? (isUserscript ? scriptBridge().keyFor(id, address) : savedKey) : undefined)
  const native = id === 'native'
  const credentials = !['native', 'google', 'bing', 'mymemory'].includes(id)
  useEffect(() => {
    setMinuteLimit(webProvider(id) ? String(s.minuteLimits[id] ?? '') : '')
  }, [id, s.minuteLimits.google, s.minuteLimits.bing])
  useLayoutEffect(() => {
    setURL(endpoint(id, profile))
    setModel(profile?.model ?? def.model ?? '')
    setRegion(profile?.region ?? '')
    setGuide(profile?.guide ?? '')
    setContextual(!!profile?.context)
    setPageContext(!!profile?.pageContext)
    setSelectionContext(!!profile?.selectionContext)
    setToken(undefined)
    setFailure('')
    setResult('')
  }, [id])
  useLayoutEffect(() => {
    setSavedKey('')
    if (isUserscript || !known) return
    // Only the extension's own services page renders a text input.
    let current = true
    void chrome.storage.local.get('vault').then(
      ({ vault }) => {
        if (current) setSavedKey(boundKey(vault as State['vault'], id, address) ?? '')
      },
      () => {
        if (current) setFailure(explain('failed', s.locale))
      },
    )
    return () => {
      current = false
    }
  }, [id, address, known, s.connectionId])
  const explanation = () => {
    if (native)
      return supportsNative()
        ? t(
            '翻译在本机运行。首次使用某个语言对时，浏览器可能需要下载语言包。',
            'Translation runs on this device. The browser may download a language pack on first use.',
          )
        : t(
            '当前浏览器不支持 Translator API，请使用支持此功能的 Chrome 或其他翻译服务。',
            'This browser does not support the Translator API. Choose a supported version of Chrome or another service.',
          )
    if (id === 'google')
      return t(
        '无需密钥。Google 网页接口可能限流、变更或无法访问。',
        'No key needed. Google may limit, change or disable this unofficial web endpoint.',
      )
    if (id === 'bing')
      return t(
        '微软翻译使用 Edge 网页接口，无需 Azure 密钥。微软可能限流、变更或停止提供该接口。',
        'Uses the Edge web endpoint without an Azure key. Microsoft may limit, change or disable it.',
      )
    if (id === 'mymemory')
      return t(
        '免密钥，有每日免费额度。每次请求最多 500 字节，扩展会自动分段。建议明确选择原文语言。',
        'Free daily quota without a key. Requests are split below 500 bytes. Choose an explicit source language for best results.',
      )
    if (def.custom && def.kind === 'chat')
      return t(
        '可填 HTTPS 根地址、以 /v1 结尾的基础地址或完整的 /chat/completions 接口。本机可用 HTTP。更改地址后请重新填写密钥。',
        'Use an HTTPS root URL, a /v1 base URL or a full /chat/completions endpoint. HTTP works on loopback. Re-enter the key after changing the URL.',
      )
    if (def.custom)
      return t(
        '请填写完整接口路径。仅支持 HTTPS 或本机回环地址。修改地址会清除本服务保存的旧密钥。',
        'Enter a complete HTTPS or loopback endpoint. Changing the URL removes the previously saved key for this service.',
      )
    if (id === 'qwenMt')
      return t(
        '使用千问翻译专用模型。支持自动检测源语言，语言范围以所选模型为准。',
        'Uses the dedicated Qwen-MT API. Language coverage depends on the selected model.',
      )
    if (id === 'doubao')
      return t(
        '可填写已开通的模型 ID 或火山方舟推理接入点 ID。',
        'Enter an enabled model ID or an Ark inference endpoint ID.',
      )
    if (id === 'github')
      return t(
        '请使用仅授予 Models 读取权限的令牌，无需代码仓库权限。',
        'Use a token with Models read access only. Repository permissions are unnecessary.',
      )
    if (id === 'microsoft')
      return t(
        '区域需与 Azure 资源所在区域一致。全局资源可留空。',
        'Match the region of your Azure resource. Leave it blank for global resources.',
      )
    return t(
      '使用自己的 API 密钥。价格、额度和语言支持以服务商为准。',
      'Bring your own API key. Rates, quotas and supported languages depend on the provider.',
    )
  }
  async function saveAndTest() {
    if (busy || loadingModels) return
    setResult('')
    if (
      webProvider(id) &&
      minuteLimit &&
      (!/^[1-9]\d*$/.test(minuteLimit) || !Number.isSafeInteger(Number(minuteLimit)))
    ) {
      setFailure(
        t(
          '每分钟请求上限请填正整数，或留空使用默认值。',
          'Enter a positive whole number or leave the minute limit blank.',
        ),
      )
      return
    }
    setFailure('')
    setBusy(true)
    let group: string | null = null
    let applied = false
    try {
      if (def.model && !model.trim()) throw new Error('model')
      await grantService(id, address)
      if (!mounted.current) return
      const newProfile = {
        url: def.custom ? address : undefined,
        model: model.trim(),
        region: region.trim(),
        context,
        pageContext,
        selectionContext,
        guide,
      }
      const limits = webProvider(id)
        ? { minuteLimits: { ...s.minuteLimits, [id]: minuteLimit ? Number(minuteLimit) : undefined } }
        : {}
      const profiles =
        webProvider(id) && !profile && !selectionContext
          ? s.profiles
          : { ...s.profiles, [id]: newProfile }
      const saved = await save(
        { provider: id, profiles, ...limits },
        { secret: token?.trim(), approve: true },
      )
      if (!mounted.current) return
      applied = true
      setToken(undefined)
      group = newGroup()
      testGroup.current = group
      const output = await testSavedService(saved.settings, group)
      if (!mounted.current || testGroup.current !== group) return
      setResult(output)
    } catch (e) {
      if (!mounted.current || (group && testGroup.current !== group)) return
      const detail = serviceError(e, id, s.locale)
      setFailure(
        applied
          ? t('已保存并设为默认服务，测试失败。', 'Saved as the default service. Test failed. ') + detail
          : detail,
      )
    } finally {
      if (group && testGroup.current === group) testGroup.current = null
      if (mounted.current) setBusy(false)
    }
  }
  async function forget() {
    if (!confirm(t('清除此服务保存在本机的密钥？', 'Remove the saved key for this service?'))) return
    try {
      await save({ provider: id }, { secret: '' })
      setToken(undefined)
      setSavedKey('')
      setResult('')
      toast(t('密钥已移除', 'Key removed'))
    } catch (e) {
      error(e)
    }
  }
  const groups = [
    {
      title: t('免密钥与本地服务', 'No key & local services'),
      ids: engineIds.filter((id) => engine(id).free),
    },
    {
      title: t('专业翻译', 'Translation APIs'),
      ids: engineIds.filter((id) => !engine(id).free && (!engine(id).model || id === 'qwenMt')),
    },
    {
      title: t('AI 翻译', 'AI translation'),
      ids: engineIds.filter((id) => !engine(id).free && engine(id).model && id !== 'qwenMt'),
    },
  ]
  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('翻译服务', 'Translation services')}</h1>
          <p>
            {t(
              '选择文字的处理方式。切换服务后，已翻译的网页会还原。',
              'Choose how text is processed. Switching providers restores translated pages.',
            )}
          </p>
        </div>
      </div>
      <section class="card stack">
        <div class="row">
          <div>
            <h2>{t('配置服务', 'Service configuration')}</h2>
            <small>
              {t('当前使用', 'Active')} · {engine(s.provider).name}
            </small>
          </div>
          <ProviderSelect value={id} change={select} disabled={busy} />
        </div>
        <div class="callout">
          {native ? <Monitor size={19} /> : <Globe2 size={19} />}
          <div>
            <b>{def.name}</b>
            <p>{explanation()}</p>
            {isUserscript && def.custom && (
              <small>
                {t(
                  'Tampermonkey 首次访问新域名时，请核对地址并选「总是允许此域名」。其他管理器可能直接允许所有域名。',
                  'On first use, verify the host and choose “Always allow domain” in Tampermonkey. Other managers may grant access to all domains.',
                )}
              </small>
            )}
            {!native && !def.custom && <small>{new URL(def.url).hostname}</small>}
          </div>
        </div>
        {webProvider(id) && (
          <div class="field">
            <label for="minute-limit">{t('每分钟请求上限', 'Requests per minute')}</label>
            <input
              id="minute-limit"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={minuteLimit}
              disabled={busy}
              placeholder={t('留空，不额外限制每分钟次数', 'Blank for no extra minute limit')}
              onInput={(e) => setMinuteLimit(e.currentTarget.value.trim())}
              aria-describedby="minute-limit-note"
            />
            <small id="minute-limit-note">
              {t(
                `默认每 ${burstMs[id] / 1000} 秒最多 ${burstLimit} 次。填正整数可另设连续 60 秒上限，正文和字幕共享，超出排队。`,
                `Up to ${burstLimit} requests per ${burstMs[id] / 1000} s. Add a positive rolling 60-second limit for text and captions. Extra requests wait.`,
              )}
            </small>
          </div>
        )}
        {def.custom && (
          <label class="field">
            {t('接口地址', 'Endpoint')}
            <input
              type="url"
              disabled={busy}
              maxLength={1024}
              autoComplete="off"
              spellcheck={false}
              value={url}
              onInput={(e) => {
                // Unsaved keys must also stay bound to the endpoint shown at entry.
                setToken(undefined)
                setFailure('')
                setResult('')
                setURL(e.currentTarget.value)
              }}
            />
          </label>
        )}
        {id === 'microsoft' && (
          <label class="field">
            {t('区域', 'Region')}
            <input
              placeholder="eastasia"
              value={region}
              onInput={(e) => setRegion(e.currentTarget.value)}
            />
          </label>
        )}
        {credentials && (
          <div class="field">
            <label for="api-key">API Key {def.free && t('（可选）', '(optional)')}</label>
            <div class="key-input">
              <KeyRound size={17} />
              {isUserscript ? (
                <button
                  type="button"
                  id="api-key"
                  class="link"
                  disabled={busy}
                  onClick={(event) => {
                    if (!event.isTrusted) return
                    const current = credential() ?? ''
                    const input = window.prompt(
                      t(
                        '仅在可信网页操作。此处会显示完整密钥，可直接查看或修改。',
                        'Use a trusted page. View or edit the full API key here.',
                      ) +
                        '\n' +
                        def.name +
                        ' · ' +
                        address,
                      current,
                    )
                    if (input !== null && input.trim() !== current) {
                      setToken(input.trim())
                      setFailure('')
                      setResult('')
                    }
                  }}
                >
                  {token
                    ? t('已填写，保存后生效', 'Entered. Save to apply')
                    : known && token === ''
                      ? t('保存后移除密钥', 'Save to remove key')
                      : known
                        ? t('查看或修改密钥', 'View or edit key')
                        : t('填写密钥', 'Set API key')}
                </button>
              ) : (
                <input
                  id="api-key"
                  type="text"
                  value={token ?? savedKey}
                  disabled={busy}
                  maxLength={4096}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellcheck={false}
                  placeholder={t('填写服务商提供的密钥', 'Enter your provider key')}
                  onInput={(e) => {
                    setToken(e.currentTarget.value)
                    setFailure('')
                    setResult('')
                  }}
                />
              )}
              {known && s.provider === id && (
                <button
                  disabled={busy}
                  class="icon-button"
                  title={t('删除密钥', 'Remove API key')}
                  onClick={forget}
                >
                  <Trash2 size={17} />
                </button>
              )}
            </div>
            <small>
              {isUserscript
                ? t(
                    '点按后在浏览器对话框中显示完整密钥。密钥保存在油猴中，未额外加密。',
                    'Tap to view the full key in a browser dialog. Your script manager stores it without extra encryption.',
                  )
                : t(
                    '密钥在此处以明文显示，未加密保存在本机。请勿分享包含密钥的截图。',
                    'The full key is visible here and stored unencrypted on this device. Keep it out of screenshots.',
                  )}
            </small>
          </div>
        )}
        {def.model && (
          <ModelPicker
            id={id}
            url={address}
            draft={token}
            credential={credential}
            loading={setLoadingModels}
            fetching={loadingModels}
            model={model}
            change={(value) => {
              setModel(value)
              setResult('')
              setFailure('')
            }}
            disabled={busy}
          />
        )}
        {def.model && id !== 'qwenMt' && (
          <div class="row">
            <div>
              <h3>{t('译文风格', 'Tone')}</h3>
              <small>{t('应用于大语言模型的提示词。', 'Used in model translation prompts.')}</small>
            </div>
            <select
              class="control"
              aria-label={t('译文风格', 'Tone')}
              value={s.tone}
              onChange={(e) => save({ tone: e.currentTarget.value as typeof s.tone }).catch(error)}
            >
              <option value="natural">{t('自然流畅', 'Natural')}</option>
              <option value="academic">{t('学术严谨', 'Academic')}</option>
              <option value="concise">{t('简洁', 'Concise')}</option>
              <option value="literal">{t('直译', 'Literal')}</option>
            </select>
          </div>
        )}
        {supportsPrompt(id) && (
          <label class="field">
            {t('额外翻译要求（可选）', 'Translation instructions (optional)')}
            <input
              maxLength={500}
              value={guide}
              onInput={(e) => setGuide(e.currentTarget.value)}
              placeholder={t(
                '例如，保留产品名，使用简洁的书面表达',
                'For example, preserve product names and use formal language',
              )}
            />
            <small>
              {t(
                '仅存储在本机，每次翻译都会发送给此模型。请勿填入隐私信息。',
                'Saved locally. Every request to this model includes these instructions. Avoid private details.',
              )}
            </small>
          </label>
        )}
        {supportsContext(id) && (
          <>
            <div class="row">
              <div>
                <h3>{t('参考上一段', 'Previous paragraph context')}</h3>
                <small>
                  {t(
                    '仅在文本和文件工作台中，附上本次所选范围内的上一段，最多 480 字符。可能增加费用。',
                    'Include up to 480 characters from the previous selected segment in Text and Files only. This can increase cost.',
                  )}
                </small>
              </div>
              <Toggle
                checked={context}
                label={t('参考上一段', 'Previous paragraph context')}
                onChange={setContextual}
              />
            </div>
            <div class="row">
              <div>
                <h3>{t('网页上下文', 'Web page context')}</h3>
                <small>
                  {t(
                    '翻译网页正文时，附上同一节中紧邻且已提交翻译的上一段原文或标题，最多 480 字符。会额外发送文本，可能增加费用。',
                    'Include up to 480 extra characters from the preceding paragraph or heading already submitted in this section. This can increase cost.',
                  )}
                </small>
              </div>
              <Toggle
                checked={pageContext}
                label={t('网页上下文', 'Web page context')}
                onChange={setPageContext}
              />
            </div>
          </>
        )}
        {supportsSelectionContext(id) && (
          <div class="row">
            <div>
              <h3>{t('划词参考原句', 'Selection context')}</h3>
              <small>
                {t(
                  '翻译选中的短语时，额外向此服务发送同一句中前后各最多 120 个字符。默认关闭。',
                  'For short selections, send up to 120 extra characters on each side from the same sentence. Off by default.',
                )}
              </small>
            </div>
            <Toggle
              checked={selectionContext}
              label={t('划词参考原句', 'Selection context')}
              onChange={setSelectionContext}
            />
          </div>
        )}
        {result && (
          <div class="callout" role="status">
            <CircleCheck size={18} />
            <div>
              <b>{t('已保存并设为默认服务', 'Saved as the default service')}</b>
              <p>
                {serviceSample} → {result}
              </p>
            </div>
          </div>
        )}
        {failure && (
          <div role="alert" class="warning">
            {failure}
          </div>
        )}
        <div class="foot-row service-submit">
          <small>
            {native
              ? t(
                  '保存即设为默认服务，并用浏览器语言包测试。',
                  'Save as default and test using the browser language pack.',
                )
              : t(
                  '保存即设为默认翻译服务，并发送 “Hello, world!” 测试。测试可能消耗额度。',
                  'Save as the default translation service and send “Hello, world!” to test it. This may use quota.',
                )}
          </small>
          <button
            type="button"
            class="primary"
            aria-busy={busy}
            disabled={busy || loadingModels || (native && !supportsNative())}
            onClick={(event) => {
              if (event.isTrusted) void saveAndTest()
            }}
          >
            {busy ? <LoaderCircle class="spin" size={16} /> : <FlaskConical size={16} />}
            {t('保存并测试', 'Save & test')}
          </button>
        </div>
      </section>
      <section class="card stack catalog">
        <h2>{t('全部服务', 'All services')}</h2>
        {groups.map((g) => (
          <div key={g.title}>
            <small>{g.title}</small>
            <div class="chips">
              {g.ids.map((k) => (
                <button
                  key={k}
                  aria-pressed={id === k}
                  disabled={busy}
                  onClick={() => {
                    select(k)
                    scrollPanelToTop()
                  }}
                >
                  {engine(k).name}
                  {k === s.provider && <CircleCheck size={14} />}
                </button>
              ))}
            </div>
          </div>
        ))}
      </section>
    </>
  )
}
