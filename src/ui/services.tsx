import { useEffect, useState } from 'preact/hooks'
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
  originPattern,
  validEndpoint,
  supportsPrompt,
  supportsContext,
  supportsSelectionContext,
  webProvider,
} from '../shared/catalog'
import { burstLimit, burstMs } from '../background/rate'
import { newGroup, translate } from '../shared/messages'
import { explain } from '../shared/errors'
import { supportsNative } from '../shared/native'
import { isUserscript, scrollPanelToTop } from '../shared/platform'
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
  const [token, setToken] = useState('')
  const [failure, setFailure] = useState('')
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  const known = config.configured.includes(id) && url === endpoint(id, profile)
  const native = id === 'native'
  const credentials = !['native', 'google', 'bing', 'mymemory'].includes(id)
  useEffect(() => {
    setMinuteLimit(webProvider(id) ? String(s.minuteLimits[id] ?? '') : '')
  }, [id, s.minuteLimits.google, s.minuteLimits.bing])
  useEffect(() => {
    setURL(endpoint(id, profile))
    setModel(profile?.model ?? def.model ?? '')
    setRegion(profile?.region ?? '')
    setGuide(profile?.guide ?? '')
    setContextual(!!profile?.context)
    setPageContext(!!profile?.pageContext)
    setSelectionContext(!!profile?.selectionContext)
    setToken('')
    setFailure('')
    setResult('')
  }, [id])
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
  async function commit(test: boolean) {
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
    setResult('')
    setBusy(true)
    try {
      if (def.custom || def.optional) {
        if (!validEndpoint(url.trim())) throw new Error('endpoint')
        const granted =
          isUserscript || (await chrome.permissions.request({ origins: [originPattern(url.trim())] }))
        if (!granted) throw new Error('permission')
      }
      const newProfile = {
        url: def.custom ? url.trim() : undefined,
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
        { secret: token.trim() || undefined, approve: true },
      )
      setToken('')
      if (test) {
        const dst = s.target === 'en' ? 'zh-CN' : s.target
        const output = await translate(saved.settings, 'Hello, world!', newGroup(), {
          source: 'en',
          target: dst,
        })
        setResult(output)
      } else toast(t('翻译服务已保存', 'Service saved'))
    } catch (e) {
      setFailure(explain(e, s.locale))
    } finally {
      setBusy(false)
    }
  }
  async function forget() {
    if (!confirm(t('清除此服务保存在本机的密钥？', 'Remove the saved key for this service?'))) return
    try {
      await save({ provider: id }, { secret: '' })
      setToken('')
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
                  '使用自定义域名时，请核对并允许油猴的跨域请求。若被拦截，请只把该主机名添加到脚本头部的 @connect 中。',
                  'Check the custom host before granting the manager access. If blocked, add only that hostname to the script header with @connect.',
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
              autoComplete="off"
              spellcheck={false}
              value={url}
              onInput={(e) => {
                // Unsaved keys must also stay bound to the endpoint shown at entry.
                setToken('')
                setURL(e.currentTarget.value)
              }}
            />
          </label>
        )}
        {def.model && (
          <label class="field">
            {t('模型名称', 'Model')}
            <input
              value={model}
              placeholder={def.model}
              spellcheck={false}
              onInput={(e) => setModel(e.currentTarget.value)}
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
                  onClick={(event) => {
                    if (!event.isTrusted) return
                    const input = window.prompt(
                      t(
                        '仅在可信网站操作。请粘贴密钥，输入内容可见。',
                        'Use a trusted page. Paste your API key. Input is visible.',
                      ) +
                        '\n' +
                        def.name +
                        ' · ' +
                        url,
                    )
                    if (input !== null) setToken(input.trim())
                  }}
                >
                  {token
                    ? t('已填写，保存后生效', 'Entered. Save to apply')
                    : known
                      ? t('更换密钥', 'Change API key')
                      : t('填写密钥', 'Set API key')}
                </button>
              ) : (
                <input
                  id="api-key"
                  type="password"
                  value={token}
                  autoComplete="new-password"
                  spellcheck={false}
                  placeholder={
                    known
                      ? t('已保存在本机，留空保持不变', 'Saved on this device. Leave blank to keep.')
                      : t('填写服务商提供的密钥', 'Enter your provider key')
                  }
                  onInput={(e) => setToken(e.currentTarget.value)}
                />
              )}
              {known && s.provider === id && (
                <button class="icon-button" title={t('删除密钥', 'Remove API key')} onClick={forget}>
                  <Trash2 size={17} />
                </button>
              )}
            </div>
            <small>
              {isUserscript
                ? t(
                    '密钥存放在油猴脚本存储中，未额外加密。仅在可信页面配置。',
                    'Keys are stored by your script manager without additional encryption. Configure on a trusted page.',
                  )
                : t(
                    '密钥保存在本机浏览器的扩展存储中，未加密。请勿在共享设备上保存。',
                    'Stored unencrypted in this browser profile. Avoid saving keys on shared devices.',
                  )}
            </small>
          </div>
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
                    '翻译网页正文、字幕或声音时，附上同一节中紧邻的上一段原文、标题，或上一句字幕与语音，最多 480 字符。会额外发送文本，可能增加费用。',
                    'Include up to 480 extra characters from the preceding paragraph or heading in this section, or the previous subtitle cue or spoken utterance on web pages. This can increase cost.',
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
          <div class="callout">
            <CircleCheck size={18} />
            <span>Hello, world! → {result}</span>
          </div>
        )}
        {failure && (
          <div role="alert" class="warning">
            {failure}
          </div>
        )}
        <div class="foot-row">
          <small>
            {native
              ? t('测试将调用浏览器语言包。', 'Testing uses a browser language pack.')
              : t(
                  '启用后，待译文字会发送到所选服务。测试会发送 “Hello, world!”。',
                  'Translation sends text to this provider. The test sends “Hello, world!”.',
                )}
          </small>
          <div class="button-group">
            <button
              class="secondary"
              disabled={busy || (native && !supportsNative())}
              onClick={() => commit(true)}
            >
              {busy ? <LoaderCircle class="spin" size={16} /> : <FlaskConical size={16} />}
              {t('保存并测试', 'Save & test')}
            </button>
            <button
              class="primary"
              disabled={busy || (native && !supportsNative())}
              onClick={() => commit(false)}
            >
              {t('启用服务', 'Use service')}
            </button>
          </div>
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
