import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { LoaderCircle, RefreshCw } from 'lucide-preact'
import { engine, originPattern, validEndpoint, type EngineId, type ProfileId } from '../shared/catalog'
import { modelIds, modelRequest } from '../background/models'
import { requestJSON } from '../background/provider'
import { managerJSON } from '../userscript/transport'
import { isUserscript } from '../shared/platform'
import { codeOf, explain } from '../shared/errors'
import { useSession } from './common'

export async function grantService(id: EngineId, url: string) {
  const def = engine(id)
  if (!def.custom && !def.optional) return
  if (!validEndpoint(url)) throw new Error('endpoint')
  if (!isUserscript && !(await chrome.permissions.request({ origins: [originPattern(url)] })))
    throw new Error('permission')
}

export function serviceError(error: unknown, id: EngineId, locale: 'zh' | 'en') {
  if (isUserscript && engine(id).custom && codeOf(error) === 'network') {
    return locale === 'zh'
      ? '连接失败。请检查网络、接口地址和油猴的域名授权。若之前拒绝过，请在脚本管理器中重新允许此域名。'
      : 'Connection failed. Check the network, endpoint and domain permission in your script manager. If previously denied, allow this domain again.'
  }
  return explain(error, locale)
}

type Props = {
  id: EngineId
  profileId?: ProfileId
  url: string
  draft?: string
  credential: () => string | undefined | Promise<string | undefined>
  model: string
  change: (value: string) => void
  disabled: boolean
  fetching: boolean
  loading: (value: boolean) => void
}

export function ModelPicker({
  id,
  profileId = id,
  url,
  draft,
  credential,
  model,
  change,
  disabled,
  fetching,
  loading,
}: Props) {
  const { s, t } = useSession()
  const request = useRef<AbortController | null>(null)
  const [models, setModels] = useState<string[]>([])
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [manual, setManual] = useState(true)
  useLayoutEffect(() => {
    setModels([])
    setFilter('')
    setError('')
    setManual(true)
    return () => {
      if (!request.current) return
      request.current.abort()
      request.current = null
      loading(false)
    }
  }, [id, profileId, url, draft, s.connectionId, loading])

  async function load() {
    if (request.current || disabled) return
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    setError('')
    loading(true)
    try {
      if (!validEndpoint(url)) throw new Error('endpoint')
      const key = await credential()
      if (signal.aborted) return
      const spec = modelRequest(id, url, key)
      await grantService(id, url)
      if (signal.aborted) return
      const json = await (isUserscript ? managerJSON : requestJSON)(spec, 45000, signal)
      if (signal.aborted) return
      const list = modelIds(id, json, key)
      setModels(list)
      setFilter('')
      setManual(false)
      const preset = model === engine(id).model && !s.profiles[profileId]?.model
      if (!model || ((preset || model === 'local-model') && !list.includes(model))) {
        change(list.length === 1 ? list[0] : '')
      }
    } catch (e) {
      if (signal.aborted) return
      setError(
        e instanceof Error && ['http:404', 'http:405', 'response'].includes(e.message)
          ? t(
              '服务没有提供可用的模型列表，可以手动输入模型名称。',
              'No model list available. Enter a model manually.',
            )
          : serviceError(e, id, s.locale),
      )
    } finally {
      if (request.current === controller) {
        request.current = null
        loading(false)
      }
    }
  }
  const search = filter.trim().toLowerCase()
  const options = search ? models.filter((v) => v.toLowerCase().includes(search)) : models
  const keepCurrent = !!model && !options.includes(model)
  const pull = t('拉取模型', 'Fetch models')
  const label = t('模型名称', 'Model')
  const pick = t('选择模型', 'Select model')
  return (
    <div class="field model-field">
      <div class="model-actions">
        <label for="service-model">{label}</label>
        <button
          type="button"
          class="secondary model-fetch"
          disabled={disabled || fetching}
          aria-busy={fetching}
          onClick={(e) => {
            if (e.isTrusted) void load()
          }}
        >
          {fetching ? <LoaderCircle class="spin" size={15} /> : <RefreshCw size={15} />}
          {fetching ? t('拉取中', 'Fetching') : pull}
        </button>
      </div>
      {manual ? (
        <input
          id="service-model"
          value={model}
          maxLength={128}
          disabled={disabled || fetching}
          placeholder={engine(id).model}
          spellcheck={false}
          autoComplete="off"
          onInput={(e) => change(e.currentTarget.value)}
        />
      ) : (
        <>
          {models.length > 12 && (
            <input
              type="search"
              value={filter}
              disabled={disabled || fetching}
              aria-label={t('筛选模型', 'Filter models')}
              placeholder={t('搜索模型名称', 'Search models')}
              autoComplete="off"
              spellcheck={false}
              onInput={(e) => setFilter(e.currentTarget.value)}
            />
          )}
          <select
            id="service-model"
            value={options.length ? model : ''}
            disabled={disabled || fetching || !options.length}
            onChange={(e) => {
              change(e.currentTarget.value)
              setFilter('')
            }}
          >
            <option disabled value="">
              {!options.length ? t('没有匹配的模型', 'No matches') : pick}
            </option>
            {keepCurrent && options.length > 0 && (
              <option value={model}>
                {model} · {t('当前', 'Current')}
              </option>
            )}
            {options.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </>
      )}
      {models.length > 0 && (
        <div class="model-actions">
          <small role="status">
            {search
              ? t('匹配 ' + options.length + ' 个模型', options.length + ' matches')
              : t('已获取 ' + models.length + ' 个模型', models.length + ' models available')}
          </small>
          <button
            type="button"
            class="link"
            disabled={disabled || fetching}
            onClick={() => {
              setFilter('')
              setManual(!manual)
            }}
          >
            {manual ? pick : t('手动输入', 'Enter manually')}
          </button>
        </div>
      )}
      {error && (
        <small role="alert" class="warning">
          {error}
        </small>
      )}
    </div>
  )
}
