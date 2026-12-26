import { useEffect, useLayoutEffect, useState } from 'preact/hooks'
import {
  Check,
  CircleCheck,
  Eye,
  EyeOff,
  FlaskConical,
  Globe2,
  KeyRound,
  LoaderCircle,
  Monitor,
  Plus,
  Save,
  Search,
  Trash2,
} from 'lucide-preact'
import {
  type CustomEngineId,
  type EngineId,
  type ProfileId,
  customProfileIds,
  endpoint,
  engine,
  engineIds,
  engineOf,
  isCustomEngineId,
  isEngineId,
  profileName,
  resolveEngineId,
  supportsContext,
  supportsPrompt,
  supportsSelectionContext,
  webProvider,
} from '../shared/catalog'
import { burstLimit, burstMs } from '../background/rate'
import { newGroup, serviceSample, testSavedService } from '../shared/messages'
import { explain } from '../shared/errors'
import { supportsNative } from '../shared/native'
import { isUserscript, scriptBridge, scrollPanelToTop } from '../shared/platform'
import { boundKey, type State } from '../shared/state'
import { grantService, ModelPicker, serviceError } from './model-picker'
import { ProviderSelect, Toggle, useSession } from './common'

function makeProfileId(): ProfileId {
  return (
    crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
      '',
    )
  )
}

export function Services({ requested }: { requested?: string }) {
  const { s, config, t, save, toast, error } = useSession()
  const initial: ProfileId = requested && resolveEngineId(requested, s.profiles) ? requested : s.provider
  const [id, select] = useState<ProfileId>(initial)
  const [draftProfile, setDraftProfile] = useState<{ id: ProfileId; engineId: CustomEngineId }>()
  const isNewDraft = draftProfile?.id === id
  const baseEngine: EngineId = isNewDraft ? draftProfile.engineId : engineOf(id, s.profiles)
  const isCustomNamed = !isEngineId(id)
  const def = engine(baseEngine)
  const profile = isNewDraft ? undefined : s.profiles[id]

  const [name, setName] = useState(profile?.name ?? '')
  const [url, setURL] = useState(endpoint(baseEngine, profile))
  const [model, setModel] = useState(profile?.model ?? def.model ?? '')
  const [region, setRegion] = useState(profile?.region ?? '')
  const [guide, setGuide] = useState(profile?.guide ?? '')
  const [context, setContextual] = useState(!!profile?.context)
  const [pageContext, setPageContext] = useState(!!profile?.pageContext)
  const [selectionContext, setSelectionContext] = useState(!!profile?.selectionContext)
  const [minuteLimit, setMinuteLimit] = useState(webProvider(id) ? String(s.minuteLimits[id] ?? '') : '')
  const [token, setToken] = useState<string>()
  const [savedKey, setSavedKey] = useState('')
  const [savedKeyLoaded, setSavedKeyLoaded] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const [failure, setFailure] = useState('')
  const [result, setResult] = useState('')
  const [action, setAction] = useState<'save' | 'test' | 'activate'>()
  const [loadingModels, setLoadingModels] = useState(false)
  const [search, setSearch] = useState('')

  const busy = action !== undefined
  const address = url.trim()
  const known =
    !isNewDraft && config.configured.includes(id) && address === endpoint(baseEngine, profile)
  const native = baseEngine === 'native'
  const credentials = !['native', 'google', 'bing', 'mymemory'].includes(baseEngine)
  const isDefault = id === s.provider

  const savedName = profile?.name ?? ''
  const savedUrl = endpoint(baseEngine, profile)
  const savedModel = profile?.model ?? def.model ?? ''
  const savedRegion = profile?.region ?? ''
  const savedGuide = profile?.guide ?? ''
  const savedMinute = webProvider(id) ? String(s.minuteLimits[id] ?? '') : ''
  const dirty =
    isNewDraft ||
    (isCustomNamed && name.trim() !== savedName) ||
    (!!def.custom && address !== savedUrl) ||
    (!!def.model && model.trim() !== savedModel) ||
    (baseEngine === 'microsoft' && region.trim() !== savedRegion) ||
    (supportsPrompt(baseEngine) && guide !== savedGuide) ||
    (supportsContext(baseEngine) &&
      (context !== !!profile?.context || pageContext !== !!profile?.pageContext)) ||
    (supportsSelectionContext(baseEngine) && selectionContext !== !!profile?.selectionContext) ||
    (webProvider(id) && minuteLimit !== savedMinute) ||
    (token !== undefined && (token !== '' || known))

  useEffect(() => {
    setMinuteLimit(webProvider(id) ? String(s.minuteLimits[id] ?? '') : '')
  }, [id, s.minuteLimits.google, s.minuteLimits.bing])

  useLayoutEffect(() => {
    setName(profile?.name ?? '')
    setURL(endpoint(baseEngine, profile))
    setModel(profile?.model ?? def.model ?? '')
    setRegion(profile?.region ?? '')
    setGuide(profile?.guide ?? '')
    setContextual(!!profile?.context)
    setPageContext(!!profile?.pageContext)
    setSelectionContext(!!profile?.selectionContext)
    setToken(undefined)
    setSavedKey('')
    setSavedKeyLoaded(false)
    setRevealed(false)
    setFailure('')
    setResult('')
  }, [id])

  useLayoutEffect(() => {
    setSavedKey('')
    setSavedKeyLoaded(false)
    setRevealed(false)
  }, [address, known, s.connectionId])

  async function loadSavedKey() {
    if (isUserscript || !known) return ''
    if (savedKeyLoaded) return savedKey
    const { vault } = await chrome.storage.local.get('vault')
    const found = boundKey(vault as State['vault'], id, address) ?? ''
    setSavedKey(found)
    setSavedKeyLoaded(true)
    return found
  }

  // Never put a userscript key in the page DOM or read extension vault until explicitly needed.
  const credential = (): string | undefined | Promise<string | undefined> => {
    if (token !== undefined) return token.trim() || undefined
    if (!known) return undefined
    if (isUserscript) return scriptBridge().keyFor(id, address)
    if (savedKeyLoaded) return savedKey || undefined
    return loadSavedKey().then((k) => k || undefined)
  }

  async function toggleReveal() {
    if (busy) return
    if (revealed) {
      setRevealed(false)
      return
    }
    if (token === undefined && known && !savedKeyLoaded) {
      try {
        await loadSavedKey()
      } catch {
        setFailure(explain('failed', s.locale))
        return
      }
    }
    setRevealed(true)
  }

  function confirmDiscard() {
    if (!dirty) return true
    return window.confirm(
      t(
        '当前有未保存的更改，切换将丢失这些修改。确定继续？',
        'You have unsaved changes. Switch anyway and discard them?',
      ),
    )
  }

  function selectProfile(nextId: ProfileId) {
    if (nextId === id) return
    if (!confirmDiscard()) return
    setDraftProfile(undefined)
    select(nextId)
  }

  function createCustomProfile(base: CustomEngineId) {
    if (busy) return
    if (!confirmDiscard()) return
    const nextId = makeProfileId()
    setDraftProfile({ id: nextId, engineId: base })
    select(nextId)
    scrollPanelToTop()
  }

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
    if (baseEngine === 'google')
      return t(
        '无需密钥。Google 网页接口可能限流、变更或无法访问。',
        'No key needed. Google may limit, change or disable this unofficial web endpoint.',
      )
    if (baseEngine === 'bing')
      return t(
        '微软翻译使用 Edge 网页接口，无需 Azure 密钥。微软可能限流、变更或停止提供该接口。',
        'Uses the Edge web endpoint without an Azure key. Microsoft may limit, change or disable it.',
      )
    if (baseEngine === 'mymemory')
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
        '请填写完整接口路径。仅支持 HTTPS 或本机回环地址。修改地址会清除本配置保存的旧密钥。',
        'Enter a complete HTTPS or loopback endpoint. Changing the URL removes the previously saved key for this profile.',
      )
    if (baseEngine === 'qwenMt')
      return t(
        '使用千问翻译专用模型。支持自动检测源语言，语言范围以所选模型为准。',
        'Uses the dedicated Qwen-MT API. Language coverage depends on the selected model.',
      )
    if (baseEngine === 'doubao')
      return t(
        '可填写已开通的模型 ID 或火山方舟推理接入点 ID。',
        'Enter an enabled model ID or an Ark inference endpoint ID.',
      )
    if (baseEngine === 'github')
      return t(
        '请使用仅授予 Models 读取权限的令牌，无需代码仓库权限。',
        'Use a token with Models read access only. Repository permissions are unnecessary.',
      )
    if (baseEngine === 'microsoft')
      return t(
        '区域需与 Azure 资源所在区域一致。全局资源可留空。',
        'Match the region of your Azure resource. Leave it blank for global resources.',
      )
    return t(
      '使用自己的 API 密钥。价格、额度和语言支持以服务商为准。',
      'Bring your own API key. Rates, quotas and supported languages depend on the provider.',
    )
  }

  function validateForm() {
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
      return false
    }
    return true
  }

  async function persist(activate: boolean) {
    if (def.model && !model.trim()) throw new Error('model')
    await grantService(baseEngine, address)
    const displayName = isCustomNamed ? name.trim() || def.name : undefined
    const newProfile = {
      ...(isCustomNamed ? { engineId: baseEngine as CustomEngineId, name: displayName } : {}),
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
      webProvider(id) && !profile && !selectionContext ? s.profiles : { ...s.profiles, [id]: newProfile }
    const shouldApprove = activate || (id === s.provider && config.approved)
    const saved = await save(
      { ...(activate ? { provider: id } : {}), profiles, ...limits },
      {
        secret: token?.trim(),
        targetProfileId: id,
        activate,
        ...(shouldApprove ? { approve: true } : {}),
      },
    )
    setDraftProfile(undefined)
    if (displayName) setName(displayName)
    setToken(undefined)
    setSavedKey('')
    setSavedKeyLoaded(false)
    setRevealed(false)
    return saved
  }

  async function handleSave() {
    if (busy || loadingModels) return
    setResult('')
    if (!validateForm()) return
    setFailure('')
    setAction('save')
    try {
      await persist(false)
      toast(t('配置已保存', 'Saved'))
    } catch (e) {
      setFailure(serviceError(e, baseEngine, s.locale))
    } finally {
      setAction(undefined)
    }
  }

  async function handleTest() {
    if (busy || loadingModels) return
    setResult('')
    if (!validateForm()) return
    setFailure('')
    setAction('test')
    try {
      let currentSettings = s
      if (dirty || isNewDraft) {
        const saved = await persist(false)
        currentSettings = saved.settings
      } else {
        await grantService(baseEngine, address)
      }
      setResult(await testSavedService(currentSettings, newGroup(), id))
    } catch (e) {
      setFailure(serviceError(e, baseEngine, s.locale))
    } finally {
      setAction(undefined)
    }
  }

  async function handleActivate() {
    if (busy || loadingModels) return
    setResult('')
    if (!validateForm()) return
    setFailure('')
    setAction('activate')
    try {
      await persist(true)
      toast(t('已设为默认服务', 'Set as default service'))
    } catch (e) {
      setFailure(serviceError(e, baseEngine, s.locale))
    } finally {
      setAction(undefined)
    }
  }

  async function forget() {
    if (!confirm(t('清除此服务保存在本机的密钥？', 'Remove the saved key for this service?'))) return
    try {
      await save({}, { secret: '', targetProfileId: id, activate: false })
      setToken(undefined)
      setSavedKey('')
      setSavedKeyLoaded(false)
      setRevealed(false)
      setResult('')
      toast(t('密钥已移除', 'Key removed'))
    } catch (e) {
      error(e)
    }
  }

  async function removeProfile() {
    if (!isCustomNamed) return
    if (isNewDraft) {
      setDraftProfile(undefined)
      select(baseEngine)
      return
    }
    if (!confirm(t('删除此自定义配置及其保存的密钥？', 'Delete this custom profile and its saved key?')))
      return
    try {
      const rest = { ...s.profiles }
      delete rest[id]
      await save(
        { ...(s.provider === id ? { provider: 'google' } : {}), profiles: rest },
        { targetProfileId: id, activate: false },
      )
      setDraftProfile(undefined)
      select(baseEngine)
      toast(t('配置已删除', 'Profile deleted'))
    } catch (e) {
      error(e)
    }
  }

  const query = search.trim().toLowerCase()
  const matches = (k: ProfileId) => {
    if (!query) return true
    const base = engineOf(k, s.profiles)
    const label = profileName(k, s.profiles).toLowerCase()
    return (
      label.includes(query) ||
      engine(base).name.toLowerCase().includes(query) ||
      k.toLowerCase().includes(query)
    )
  }

  const customIds = customProfileIds(s.profiles)
  const groups = [
    {
      title: t('自定义配置', 'Custom profiles'),
      ids: customIds.filter(matches),
      isCustomGroup: true,
    },
    {
      title: t('免密钥与本地服务', 'No key & local services'),
      ids: engineIds.filter((k) => engine(k).free && matches(k)),
    },
    {
      title: t('专业翻译', 'Translation APIs'),
      ids: engineIds.filter(
        (k) => !engine(k).free && (!engine(k).model || k === 'qwenMt') && matches(k),
      ),
    },
    {
      title: t('AI 翻译', 'AI translation'),
      ids: engineIds.filter((k) => !engine(k).free && engine(k).model && k !== 'qwenMt' && matches(k)),
    },
  ]

  const currentTitle = isCustomNamed ? name.trim() || def.name : def.name

  return (
    <>
      <div class="page-heading">
        <div>
          <h1>{t('翻译服务', 'Translation services')}</h1>
          <p>
            {t(
              '可独立保存、测试或删除任意服务配置；仅在设为默认或切换服务时才会还原已翻译网页。',
              'Save, test, or remove credentials for any service without switching your default provider.',
            )}
          </p>
        </div>
      </div>
      <section class="card stack">
        <div class="row">
          <div>
            <h2>{t('配置服务', 'Service configuration')}</h2>
            <small>
              {t('当前默认', 'Active default')} · {profileName(s.provider, s.profiles)}
            </small>
          </div>
          <ProviderSelect value={isNewDraft ? baseEngine : id} change={selectProfile} disabled={busy} />
        </div>
        <div class="callout">
          {native ? <Monitor size={19} /> : <Globe2 size={19} />}
          <div class="service-callout-body">
            <div class="service-callout-head">
              <b>{currentTitle}</b>
              <div class="button-group">
                {isCustomEngineId(baseEngine) && (
                  <button
                    type="button"
                    class="link"
                    disabled={busy}
                    onClick={() => createCustomProfile(baseEngine)}
                  >
                    <Plus size={14} />
                    {t('新建配置', 'New profile')}
                  </button>
                )}
                {isCustomNamed && (
                  <button type="button" class="link danger-link" disabled={busy} onClick={removeProfile}>
                    <Trash2 size={14} />
                    {isNewDraft ? t('取消新建', 'Cancel') : t('删除配置', 'Delete profile')}
                  </button>
                )}
              </div>
            </div>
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
        {isCustomNamed && (
          <label class="field">
            {t('配置名称', 'Profile name')}
            <input
              type="text"
              disabled={busy}
              maxLength={80}
              autoComplete="off"
              value={name}
              placeholder={def.name}
              onInput={(e) => {
                setName(e.currentTarget.value)
                setFailure('')
              }}
            />
          </label>
        )}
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
                setSavedKey('')
                setSavedKeyLoaded(false)
                setRevealed(false)
                setFailure('')
                setResult('')
                setURL(e.currentTarget.value)
              }}
            />
          </label>
        )}
        {baseEngine === 'microsoft' && (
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
                    const current =
                      (token?.trim() ?? (known ? scriptBridge().keyFor(id, address) : '')) || ''
                    const input = window.prompt(
                      t(
                        '仅在可信网页操作。此处会显示完整密钥，可直接查看或修改。',
                        'Use a trusted page. View or edit the full API key here.',
                      ) +
                        '\n' +
                        currentTitle +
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
                <>
                  <input
                    id="api-key"
                    type={(revealed ? 'text' : 'password') as 'password'}
                    value={token !== undefined ? token : revealed ? savedKey : ''}
                    disabled={busy}
                    maxLength={4096}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellcheck={false}
                    placeholder={
                      known
                        ? t(
                            '已保存密钥（点击显示或输入新密钥替换）',
                            'Saved key (click Show or enter a new key to replace)',
                          )
                        : t('填写服务商提供的密钥', 'Enter your provider key')
                    }
                    onInput={(e) => {
                      setToken(e.currentTarget.value)
                      setFailure('')
                      setResult('')
                    }}
                  />
                  {(known || !!token) && (
                    <button
                      type="button"
                      disabled={busy}
                      class="icon-button"
                      aria-pressed={revealed}
                      aria-label={
                        revealed ? t('隐藏密钥', 'Hide API key') : t('显示密钥', 'Show API key')
                      }
                      title={revealed ? t('隐藏密钥', 'Hide API key') : t('显示密钥', 'Show API key')}
                      onClick={toggleReveal}
                    >
                      {revealed ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  )}
                </>
              )}
              {known && (
                <button
                  type="button"
                  disabled={busy}
                  class="icon-button"
                  title={t('删除密钥', 'Remove API key')}
                  aria-label={t('删除密钥', 'Remove API key')}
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
                    '密钥默认隐藏，点击显示按钮后才会读取。未加密保存在本机，请勿分享包含密钥的截图。',
                    'Hidden by default and not read until you click Show. Stored unencrypted on this device—keep it out of screenshots.',
                  )}
            </small>
          </div>
        )}
        {def.model && (
          <ModelPicker
            id={baseEngine}
            profileId={id}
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
        {def.model && baseEngine !== 'qwenMt' && (
          <div class="row">
            <div>
              <h3>{t('译文风格（全局设置）', 'Tone (global setting)')}</h3>
              <small>
                {t(
                  '全局设置，修改后立即生效。应用于所有大语言模型的提示词。',
                  'Global setting saved immediately. Used in prompts for all language models.',
                )}
              </small>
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
        {supportsPrompt(baseEngine) && (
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
        {supportsContext(baseEngine) && (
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
        {supportsSelectionContext(baseEngine) && (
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
              <b>{t('测试成功', 'Test succeeded')}</b>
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
                  '保存不会切换默认服务。测试会使用浏览器语言包。',
                  'Saving keeps your current default. Test uses the browser language pack.',
                )
              : t(
                  '保存不会切换默认服务；测试会向当前所选服务发送 “Hello, world!” 并可能消耗额度。',
                  'Save keeps your current default. Test sends “Hello, world!” to this service only and may use quota.',
                )}
          </small>
          <div class="button-group">
            <button
              type="button"
              class="secondary"
              aria-busy={action === 'save'}
              disabled={busy || loadingModels}
              onClick={(event) => {
                if (event.isTrusted) void handleSave()
              }}
            >
              {action === 'save' ? <LoaderCircle class="spin" size={16} /> : <Save size={16} />}
              {t('保存', 'Save')}
            </button>
            <button
              type="button"
              class="secondary"
              aria-busy={action === 'test'}
              disabled={busy || loadingModels || (native && !supportsNative())}
              onClick={(event) => {
                if (event.isTrusted) void handleTest()
              }}
            >
              {action === 'test' ? <LoaderCircle class="spin" size={16} /> : <FlaskConical size={16} />}
              {t('测试', 'Test')}
            </button>
            <button
              type="button"
              class="primary"
              aria-busy={action === 'activate'}
              disabled={
                busy ||
                loadingModels ||
                (native && !supportsNative()) ||
                (isDefault && !dirty && config.approved)
              }
              onClick={(event) => {
                if (event.isTrusted) void handleActivate()
              }}
            >
              {action === 'activate' ? <LoaderCircle class="spin" size={16} /> : <Check size={16} />}
              {isDefault && !dirty && config.approved
                ? t('当前默认', 'Default')
                : t('设为默认', 'Set as default')}
            </button>
          </div>
        </div>
      </section>
      <section class="card stack catalog">
        <div class="row">
          <h2>{t('全部服务', 'All services')}</h2>
          <div class="search">
            <Search size={15} />
            <input
              type="search"
              value={search}
              aria-label={t('搜索服务或配置', 'Search services or profiles')}
              placeholder={t('搜索服务或配置', 'Search services or profiles')}
              onInput={(e) => setSearch(e.currentTarget.value)}
            />
          </div>
        </div>
        {groups.map((g) => {
          if (!g.ids.length && !g.isCustomGroup) return null
          return (
            <div key={g.title}>
              <div class="catalog-group-head">
                <small>{g.title}</small>
                {g.isCustomGroup && (
                  <button
                    type="button"
                    class="link"
                    disabled={busy}
                    onClick={() => createCustomProfile('custom')}
                  >
                    <Plus size={14} />
                    {t('新建自定义配置', 'New custom profile')}
                  </button>
                )}
              </div>
              {g.ids.length > 0 ? (
                <div class="chips">
                  {g.ids.map((k) => {
                    const isConfigured = config.configured.includes(k)
                    return (
                      <button
                        type="button"
                        key={k}
                        aria-pressed={id === k}
                        disabled={busy}
                        onClick={() => {
                          selectProfile(k)
                          scrollPanelToTop()
                        }}
                      >
                        {profileName(k, s.profiles)}
                        {isConfigured && (
                          <span
                            class="chip-badge"
                            title={t('已配置密钥', 'Key configured')}
                            aria-label={t('已配置', 'Configured')}
                          >
                            <KeyRound size={11} />
                          </span>
                        )}
                        {k === s.provider && <CircleCheck size={14} />}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <small>
                  {query
                    ? t('没有匹配的自定义配置', 'No matching custom profiles')
                    : t(
                        '可为 OpenAI 兼容接口、Ollama 或 LibreTranslate 创建多个命名配置。',
                        'Create multiple named profiles for OpenAI-compatible relays, Ollama, or LibreTranslate.',
                      )}
                </small>
              )}
            </div>
          )
        })}
      </section>
    </>
  )
}
