import { useEffect, useLayoutEffect, useState } from 'preact/hooks'
import {
  ChevronDown,
  CircleCheck,
  Globe2,
  KeyRound,
  LoaderCircle,
  Monitor,
  SlidersHorizontal,
  Trash2,
  FlaskConical,
} from 'lucide-preact'
import {
  type EngineId,
  type PromptPreset,
  type ReasoningMode,
  DEFAULT_CONCURRENCY,
  DEFAULT_MODEL_TIMEOUT_SEC,
  MAX_CONCURRENCY,
  MAX_GUIDE_LENGTH,
  MAX_TIMEOUT_SEC,
  MAX_TOKENS_LIMIT,
  MIN_CONCURRENCY,
  MIN_TIMEOUT_SEC,
  engine,
  engineIds,
  endpoint,
  isModelEngine,
  supportsPrompt,
  supportsContext,
  supportsSelectionContext,
  webProvider,
} from '../shared/catalog'
import { buildSystemPrompt } from '../shared/prompt'
import { burstLimit, burstMs } from '../background/rate'
import { newGroup, serviceSample } from '../shared/messages'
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
  const [preset, setPreset] = useState<PromptPreset>(profile?.preset ?? 'general')
  const [guide, setGuide] = useState(profile?.guide ?? '')
  const [temperature, setTemperature] = useState(
    profile?.temperature !== undefined ? String(profile.temperature) : '',
  )
  const [topP, setTopP] = useState(profile?.topP !== undefined ? String(profile.topP) : '')
  const [maxTokens, setMaxTokens] = useState(
    profile?.maxTokens !== undefined ? String(profile.maxTokens) : '',
  )
  const [reasoning, setReasoning] = useState<ReasoningMode>(profile?.reasoning ?? 'default')
  const [timeoutSec, setTimeoutSec] = useState(
    profile?.timeoutSec !== undefined ? String(profile.timeoutSec) : '',
  )
  const [concurrency, setConcurrency] = useState(
    profile?.concurrency !== undefined ? String(profile.concurrency) : '',
  )
  const [rpm, setRpm] = useState(profile?.rpm !== undefined ? String(profile.rpm) : '')
  const [advancedOpen, setAdvancedOpen] = useState(false)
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
    setPreset(profile?.preset ?? 'general')
    setGuide(profile?.guide ?? '')
    setTemperature(profile?.temperature !== undefined ? String(profile.temperature) : '')
    setTopP(profile?.topP !== undefined ? String(profile.topP) : '')
    setMaxTokens(profile?.maxTokens !== undefined ? String(profile.maxTokens) : '')
    setReasoning(profile?.reasoning ?? 'default')
    setTimeoutSec(profile?.timeoutSec !== undefined ? String(profile.timeoutSec) : '')
    setConcurrency(profile?.concurrency !== undefined ? String(profile.concurrency) : '')
    setRpm(profile?.rpm !== undefined ? String(profile.rpm) : '')
    setAdvancedOpen(false)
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
  const promptable = supportsPrompt(id)
  const modelEngine = isModelEngine(id)
  const parseFloatRange = (raw: string, min: number, max: number) => {
    const trimmed = raw.trim()
    if (!trimmed) return { value: undefined as number | undefined, valid: true }
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return { value: undefined, valid: false }
    const n = Number(trimmed)
    return Number.isFinite(n) && n >= min && n <= max
      ? { value: Math.round(n * 100) / 100, valid: true }
      : { value: undefined, valid: false }
  }
  const parseIntRange = (raw: string, min: number, max: number) => {
    const trimmed = raw.trim()
    if (!trimmed) return { value: undefined as number | undefined, valid: true }
    if (!/^\d+$/.test(trimmed)) return { value: undefined, valid: false }
    const n = Number(trimmed)
    return Number.isSafeInteger(n) && n >= min && n <= max
      ? { value: n, valid: true }
      : { value: undefined, valid: false }
  }
  const parsedTemp = promptable ? parseFloatRange(temperature, 0, 2) : { value: undefined, valid: true }
  const parsedTopP = promptable ? parseFloatRange(topP, 0, 1) : { value: undefined, valid: true }
  const parsedMaxTokens = promptable
    ? parseIntRange(maxTokens, 1, MAX_TOKENS_LIMIT)
    : { value: undefined, valid: true }
  const parsedTimeout = modelEngine
    ? parseIntRange(timeoutSec, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC)
    : { value: undefined, valid: true }
  const parsedConcurrency = modelEngine
    ? parseIntRange(concurrency, MIN_CONCURRENCY, MAX_CONCURRENCY)
    : { value: undefined, valid: true }
  const parsedRpm = modelEngine
    ? parseIntRange(rpm, 1, Number.MAX_SAFE_INTEGER)
    : { value: undefined, valid: true }
  const fieldErrors = {
    temperature: parsedTemp.valid
      ? ''
      : t('温度需在 0 到 2 之间，或留空使用模型默认。', 'Enter a number from 0 to 2, or leave blank.'),
    topP: parsedTopP.valid
      ? ''
      : t('Top-P 需在 0 到 1 之间，或留空使用模型默认。', 'Enter a number from 0 to 1, or leave blank.'),
    maxTokens: parsedMaxTokens.valid
      ? ''
      : t(
          `最大输出 Token 需为 1 到 ${MAX_TOKENS_LIMIT} 的整数，或留空。`,
          `Enter a whole number from 1 to ${MAX_TOKENS_LIMIT}, or leave blank.`,
        ),
    timeoutSec: parsedTimeout.valid
      ? ''
      : t(
          `超时需为 ${MIN_TIMEOUT_SEC} 到 ${MAX_TIMEOUT_SEC} 秒的整数，或留空默认 ${DEFAULT_MODEL_TIMEOUT_SEC} 秒。`,
          `Enter a whole number from ${MIN_TIMEOUT_SEC} to ${MAX_TIMEOUT_SEC} seconds, or leave blank for ${DEFAULT_MODEL_TIMEOUT_SEC} s.`,
        ),
    concurrency: parsedConcurrency.valid
      ? ''
      : t(
          `并发数需为 ${MIN_CONCURRENCY} 到 ${MAX_CONCURRENCY} 的整数，或留空默认 ${DEFAULT_CONCURRENCY}。`,
          `Enter a whole number from ${MIN_CONCURRENCY} to ${MAX_CONCURRENCY}, or leave blank for ${DEFAULT_CONCURRENCY}.`,
        ),
    rpm: parsedRpm.valid
      ? ''
      : t(
          '每分钟请求上限需为正整数，或留空不限制。',
          'Enter a positive whole number, or leave blank for no limit.',
        ),
  }
  const advancedCount = [
    promptable && temperature.trim(),
    promptable && topP.trim(),
    promptable && maxTokens.trim(),
    promptable && reasoning !== 'default',
    modelEngine && timeoutSec.trim(),
    modelEngine && concurrency.trim(),
    modelEngine && rpm.trim(),
  ].filter(Boolean).length
  const promptPreview = promptable
    ? buildSystemPrompt({
        source: s.source,
        target: s.target,
        tone: s.tone,
        profile: { preset: preset === 'general' ? undefined : preset, guide },
      })
    : ''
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
    const firstAdvancedError =
      fieldErrors.temperature ||
      fieldErrors.topP ||
      fieldErrors.maxTokens ||
      fieldErrors.timeoutSec ||
      fieldErrors.concurrency ||
      fieldErrors.rpm
    if (firstAdvancedError) {
      setAdvancedOpen(true)
      setFailure(firstAdvancedError)
      return
    }
    setFailure('')
    setBusy(true)
    let applied = false
    try {
      if (def.model && !model.trim()) throw new Error('model')
      await grantService(id, address)
      const newProfile = {
        url: def.custom ? address : undefined,
        model: model.trim(),
        region: region.trim(),
        preset: promptable && preset !== 'general' ? preset : undefined,
        guide: promptable ? guide : undefined,
        temperature: promptable ? parsedTemp.value : undefined,
        topP: promptable ? parsedTopP.value : undefined,
        maxTokens: promptable ? parsedMaxTokens.value : undefined,
        reasoning: promptable && reasoning !== 'default' ? reasoning : undefined,
        timeoutSec: modelEngine ? parsedTimeout.value : undefined,
        concurrency: modelEngine ? parsedConcurrency.value : undefined,
        rpm: modelEngine ? parsedRpm.value : undefined,
        context,
        pageContext,
        selectionContext,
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
      applied = true
      setToken(undefined)
      setResult(await testSavedService(saved.settings, newGroup()))
    } catch (e) {
      const detail = serviceError(e, id, s.locale)
      setFailure(
        applied
          ? t('已保存并设为默认服务，测试失败。', 'Saved as the default service. Test failed. ') + detail
          : detail,
      )
    } finally {
      setBusy(false)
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
        {promptable ? (
          <div key="prompt-config" class="stack" style={{ padding: 0, gap: '16px' }}>
            <div class="row">
              <div>
                <h3>{t('领域提示预设', 'Domain preset')}</h3>
                <small>
                  {t(
                    '针对技术文档、文学、口语或字幕追加领域翻译规则。',
                    'Add domain-specific rules for technical docs, literary prose, casual posts, or subtitles.',
                  )}
                </small>
              </div>
              <select
                id="prompt-preset"
                class="control"
                aria-label={t('领域提示预设', 'Domain preset')}
                value={preset}
                disabled={busy}
                onChange={(e) => setPreset(e.currentTarget.value as PromptPreset)}
              >
                <option value="general">{t('通用（默认）', 'General (default)')}</option>
                <option value="technical">{t('技术文档', 'Technical')}</option>
                <option value="literary">{t('文学叙事', 'Literary')}</option>
                <option value="colloquial">{t('口语社交', 'Colloquial')}</option>
                <option value="subtitle">{t('视频字幕', 'Subtitle')}</option>
              </select>
            </div>
            <div class="field">
              <div class="field-head">
                <label for="profile-guide">
                  {t('额外翻译要求（可选）', 'Translation instructions (optional)')}
                </label>
                <span class="field-count">
                  {guide.length} / {MAX_GUIDE_LENGTH}
                </span>
              </div>
              <textarea
                id="profile-guide"
                rows={4}
                maxLength={MAX_GUIDE_LENGTH}
                disabled={busy}
                value={guide}
                onInput={(e) => setGuide(e.currentTarget.value)}
                placeholder={t(
                  '支持多行规则。例如：\n- 保留产品名和 CLI 参数原文\n- 使用简洁的书面表达',
                  'Multi-line instructions supported. For example:\n- Preserve product names and CLI flags\n- Use concise formal wording',
                )}
              />
              <small>
                {t(
                  '仅存储在本机，每次翻译都会发送给此模型。请勿填入隐私信息。',
                  'Saved locally. Every request to this model includes these instructions. Avoid private details.',
                )}
              </small>
            </div>
            <div class="field">
              <span id="prompt-preview-label">
                {t('完整系统提示词预览（只读）', 'Assembled system prompt preview (read-only)')}
              </span>
              <pre
                id="prompt-preview"
                class="prompt-preview"
                tabIndex={0}
                role="region"
                aria-labelledby="prompt-preview-label"
                aria-live="polite"
              >
                {promptPreview}
              </pre>
              <small>
                {t(
                  '核心安全隔离与 ⟦number⟧ 内联标记保护规则由系统自动附加且不可关闭。',
                  'Core untrusted-input isolation and ⟦number⟧ inline marker guardrails are always enforced.',
                )}
              </small>
            </div>
          </div>
        ) : null}
        {modelEngine ? (
          <div key="advanced-model-settings" class="advanced-panel">
            <button
              type="button"
              class="advanced-toggle"
              aria-expanded={advancedOpen}
              aria-controls="advanced-model-body"
              onClick={() => setAdvancedOpen((open) => !open)}
            >
              <span class="advanced-toggle-title">
                <SlidersHorizontal size={15} />
                <span>{t('高级参数与请求节奏', 'Advanced parameters & pacing')}</span>
                {advancedCount > 0 ? (
                  <span key="badge" class="advanced-badge">
                    {advancedCount}
                  </span>
                ) : null}
              </span>
              <ChevronDown size={16} class="advanced-chevron" />
            </button>
            {advancedOpen ? (
              <div key="advanced-body" id="advanced-model-body" class="advanced-body">
                {promptable ? (
                  <>
                    <div class="advanced-section-title">{t('生成参数', 'Inference parameters')}</div>
                    <div class="form-grid">
                      <div class="field">
                        <label for="profile-temperature">{t('温度 (Temperature)', 'Temperature')}</label>
                        <input
                          id="profile-temperature"
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          disabled={busy}
                          value={temperature}
                          placeholder={t('留空使用模型默认 (0–2)', 'Provider default (0–2)')}
                          aria-invalid={Boolean(fieldErrors.temperature)}
                          aria-describedby={fieldErrors.temperature ? 'temp-error' : undefined}
                          onInput={(e) => setTemperature(e.currentTarget.value)}
                        />
                        {fieldErrors.temperature ? (
                          <small key="temp-err" id="temp-error" class="field-error" role="alert">
                            {fieldErrors.temperature}
                          </small>
                        ) : null}
                      </div>
                      <div class="field">
                        <label for="profile-top-p">Top-P</label>
                        <input
                          id="profile-top-p"
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          disabled={busy}
                          value={topP}
                          placeholder={t('留空使用模型默认 (0–1)', 'Provider default (0–1)')}
                          aria-invalid={Boolean(fieldErrors.topP)}
                          aria-describedby={fieldErrors.topP ? 'top-p-error' : undefined}
                          onInput={(e) => setTopP(e.currentTarget.value)}
                        />
                        {fieldErrors.topP ? (
                          <small key="top-p-err" id="top-p-error" class="field-error" role="alert">
                            {fieldErrors.topP}
                          </small>
                        ) : null}
                      </div>
                      <div class="field">
                        <label for="profile-max-tokens">
                          {t('最大输出 Token', 'Max output tokens')}
                        </label>
                        <input
                          id="profile-max-tokens"
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          disabled={busy}
                          value={maxTokens}
                          placeholder={
                            def.kind === 'claude'
                              ? t('留空默认 4096', 'Default 4096')
                              : t('留空使用模型默认', 'Provider default')
                          }
                          aria-invalid={Boolean(fieldErrors.maxTokens)}
                          aria-describedby={fieldErrors.maxTokens ? 'max-tokens-error' : undefined}
                          onInput={(e) => setMaxTokens(e.currentTarget.value)}
                        />
                        {fieldErrors.maxTokens ? (
                          <small
                            key="max-tokens-err"
                            id="max-tokens-error"
                            class="field-error"
                            role="alert"
                          >
                            {fieldErrors.maxTokens}
                          </small>
                        ) : null}
                      </div>
                      <div class="field">
                        <label for="profile-reasoning">{t('推理强度', 'Reasoning mode')}</label>
                        <select
                          id="profile-reasoning"
                          class="control"
                          disabled={busy}
                          value={reasoning}
                          onChange={(e) => setReasoning(e.currentTarget.value as ReasoningMode)}
                        >
                          <option value="default">{t('默认', 'Default')}</option>
                          <option value="off">{t('关闭', 'Off')}</option>
                          <option value="low">{t('低', 'Low')}</option>
                          <option value="medium">{t('中', 'Medium')}</option>
                          <option value="high">{t('高', 'High')}</option>
                        </select>
                      </div>
                    </div>
                  </>
                ) : null}
                <div class="advanced-section-title">{t('超时与请求节奏', 'Timeout & pacing')}</div>
                <div class="form-grid">
                  <div class="field">
                    <label for="profile-timeout">{t('单次超时（秒）', 'Timeout (seconds)')}</label>
                    <input
                      id="profile-timeout"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      disabled={busy}
                      value={timeoutSec}
                      placeholder={t(
                        `默认 ${DEFAULT_MODEL_TIMEOUT_SEC}（${MIN_TIMEOUT_SEC}–${MAX_TIMEOUT_SEC}）`,
                        `Default ${DEFAULT_MODEL_TIMEOUT_SEC} (${MIN_TIMEOUT_SEC}–${MAX_TIMEOUT_SEC})`,
                      )}
                      aria-invalid={Boolean(fieldErrors.timeoutSec)}
                      aria-describedby={fieldErrors.timeoutSec ? 'timeout-error' : undefined}
                      onInput={(e) => setTimeoutSec(e.currentTarget.value)}
                    />
                    {fieldErrors.timeoutSec ? (
                      <small key="timeout-err" id="timeout-error" class="field-error" role="alert">
                        {fieldErrors.timeoutSec}
                      </small>
                    ) : null}
                  </div>
                  <div class="field">
                    <label for="profile-concurrency">{t('最大并发数', 'Concurrency')}</label>
                    <input
                      id="profile-concurrency"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      disabled={busy}
                      value={concurrency}
                      placeholder={t(
                        `默认 ${DEFAULT_CONCURRENCY}（${MIN_CONCURRENCY}–${MAX_CONCURRENCY}）`,
                        `Default ${DEFAULT_CONCURRENCY} (${MIN_CONCURRENCY}–${MAX_CONCURRENCY})`,
                      )}
                      aria-invalid={Boolean(fieldErrors.concurrency)}
                      aria-describedby={fieldErrors.concurrency ? 'concurrency-error' : undefined}
                      onInput={(e) => setConcurrency(e.currentTarget.value)}
                    />
                    {fieldErrors.concurrency ? (
                      <small
                        key="concurrency-err"
                        id="concurrency-error"
                        class="field-error"
                        role="alert"
                      >
                        {fieldErrors.concurrency}
                      </small>
                    ) : null}
                  </div>
                  <div class="field">
                    <label for="profile-rpm">
                      {t('每分钟请求上限 (RPM)', 'Requests per minute (RPM)')}
                    </label>
                    <input
                      id="profile-rpm"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      disabled={busy}
                      value={rpm}
                      placeholder={t('留空不限制每分钟次数', 'Blank for no minute cap')}
                      aria-invalid={Boolean(fieldErrors.rpm)}
                      aria-describedby={fieldErrors.rpm ? 'rpm-error' : undefined}
                      onInput={(e) => setRpm(e.currentTarget.value)}
                    />
                    {fieldErrors.rpm ? (
                      <small key="rpm-err" id="rpm-error" class="field-error" role="alert">
                        {fieldErrors.rpm}
                      </small>
                    ) : null}
                  </div>
                </div>
                <small>
                  {t(
                    '免费模型建议将并发设为 1 并配置 RPM 上限以减少 429 限流；本地或推理模型可将超时调高至 120–300 秒。',
                    'For rate-limited APIs, set concurrency to 1 and add an RPM cap to avoid HTTP 429. For local or reasoning models, raise timeout up to 300 s.',
                  )}
                </small>
              </div>
            ) : null}
          </div>
        ) : null}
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
