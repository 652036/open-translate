import { render } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ChevronLeft, Languages, Settings, X, ArrowRight, Pin, PinOff } from 'lucide-preact'
import { engine } from '../shared/catalog'
import { Session } from '../ui/common'
import { SettingsPage, Sites, Privacy } from '../ui/preferences'
import { Glossary, Library } from '../ui/library'
import { Services } from '../ui/services'
import { TextPage } from '../ui/text'
import { Controller } from './controller'
import { Dock } from './dock'
import { BallPreferences, Hide, More, Quick, type Screen } from './quick'
import { Files } from './files'
import common from '../../public/common.css'
import app from '../../public/app.css'
import mobile from '../../public/responsive.css'
import panel from './panel.css'
import hidden from '../../public/content.css'
import { addSheet } from '../content/style'
import { isDormantFrame, mountPage } from '../content/page'
import { useScriptBridge } from '../shared/platform'
import { ManagerRuntime } from './runtime'
import { SubframeClient } from './frames'

function Popup({ c, screen }: { c: Controller; screen: Screen }) {
  const { t, options } = c
  const dialog = useRef<HTMLDivElement>(null)
  const advanced = !['quick', 'more', 'hide', 'allow', 'ball'].includes(screen)
  const titles = {
    hide: t('隐藏悬浮球', 'Hide button'),
    more: t('更多功能', 'More options'),
    ball: t('悬浮球设置', 'Floating button'),
    quick: 'Open Translate',
    allow: 'Open Translate',
  }
  const title = titles[screen as keyof typeof titles] || 'Open Translate'
  const pinLabel = c.pinned ? t('取消固定', 'Unpin panel') : t('固定面板', 'Pin panel')
  const PinIcon = c.pinned ? PinOff : Pin
  const [height, setHeight] = useState(400)
  const [anchor, setAnchor] = useState(10)
  const center = c.dockCenter
  useLayoutEffect(() => {
    const node = dialog.current
    if (!node) return
    setHeight(node.offsetHeight)
    // Keep the header under the pointer when status text or controls change.
    setAnchor(Math.min(c.height - node.offsetHeight - 10, center - node.offsetHeight / 2))
    const ro = new ResizeObserver(() => setHeight(node.offsetHeight))
    ro.observe(node)
    return () => ro.disconnect()
  }, [screen, center, innerWidth])
  const side = options.side
  const top = Math.max(10, Math.min(c.height - height - 10, anchor))
  const allow = () => {
    const accept = c.prompt
    c.close()
    accept?.()
  }
  return (
    <div
      ref={dialog}
      role="dialog"
      aria-label={title}
      style={{ [side]: c.visible ? '56px' : '12px', top: top + 'px' }}
      class={'ot-dialog ' + (advanced ? 'wide ' : '') + side}
      data-screen={screen}
    >
      <div class="ot-header">
        {screen === 'quick' || screen === 'allow' ? (
          <span class="ot-logo">
            <Languages size={17} />
          </span>
        ) : (
          <button
            class="icon-button"
            title={t('返回', 'Back')}
            aria-label={t('返回', 'Back')}
            onClick={() => c.open('quick')}
          >
            <ChevronLeft size={19} />
          </button>
        )}
        <strong>{title}</strong>
        {screen !== 'allow' && screen !== 'hide' && (
          <button
            class="icon-button ot-pin"
            title={pinLabel}
            aria-label={pinLabel}
            aria-pressed={c.pinned}
            onClick={() => {
              c.pinned = !c.pinned
              c.redraw()
            }}
          >
            <PinIcon size={16} />
          </button>
        )}
        {screen === 'quick' && (
          <button
            class="icon-button"
            title={t('阅读与交互', 'Reading & controls')}
            onClick={() => c.open('settings')}
          >
            <Settings size={17} />
          </button>
        )}
        <button
          class="icon-button"
          aria-label={t('关闭', 'Close')}
          title={t('关闭', 'Close')}
          onClick={c.close}
        >
          <X size={18} />
        </button>
      </div>
      <div class={'ot-body' + (advanced ? ' content' : '')} key={screen}>
        {screen === 'allow' && (
          <div class="ot-consent">
            <p>
              {t('待译文字将发送到 ', 'Text for translation will be sent to ')}
              <strong>{engine(c.s.provider).name}</strong>
              {t('，请勿提交敏感信息。', '. Avoid sensitive text.')}
            </p>
            <button class="primary" onClick={allow}>
              {t('同意并翻译', 'Allow & translate')}
              <ArrowRight size={16} />
            </button>
            <button class="link" onClick={() => c.open('services')}>
              {t('选择服务', 'Choose service')}
            </button>
          </div>
        )}
        {screen === 'quick' && (
          <Quick page={c.page} run={(action) => c.run(action, true)} open={c.open} />
        )}
        {screen === 'hide' && (
          <Hide
            options={options}
            update={c.updateDock}
            close={c.close}
            hideHere={() => {
              c.temporary = true
              c.close()
            }}
          />
        )}
        {screen === 'more' && <More open={c.open} run={(action) => c.run(action)} />}
        {screen === 'ball' && <BallPreferences options={options} update={c.updateDock} />}
        {screen === 'settings' && <SettingsPage />}
        {screen === 'services' && (
          <Services requested={new URLSearchParams(c.query).get('engine') || undefined} />
        )}
        {screen === 'sites' && <Sites />}
        {screen === 'privacy' && <Privacy />}
        {screen === 'library' && <Library />}
        {screen === 'glossary' && <Glossary />}
        {screen === 'text' && <TextPage />}
        {screen === 'documents' && <Files />}
      </div>
    </div>
  )
}

function App({ c }: { c: Controller }) {
  const { t, save, toast, error, reload, config, s } = c
  return (
    <Session.Provider value={{ config, s, t, save, reload, toast, error }}>
      <div class="ot-app" data-theme={s.theme} lang={s.locale === 'zh' ? 'zh-CN' : 'en'} dir="ltr">
        {c.visible && (
          <Dock
            options={c.options}
            page={c.page}
            update={c.updateDock}
            close={c.close}
            panel={c.open}
            toggle={() => c.run('toggle', true)}
            height={c.height}
            center={c.dockCenter}
            opened={!!c.screen}
          />
        )}
        {c.screen && <Popup c={c} screen={c.screen} />}
        {c.notice && (
          <div class={'ot-notice' + (c.notice.error ? ' danger' : '')} role="status">
            {c.notice.text}
          </div>
        )}
      </div>
    </Session.Provider>
  )
}

async function mountSubframe() {
  if (
    !document.body ||
    document.querySelector('[data-open-translate="controls"],[data-open-translate="userscript"]')
  )
    return
  const runtime = new ManagerRuntime()
  useScriptBridge({
    send: (message) => runtime.send(message),
    navigate: () => {},
    scroll: () => {},
  })
  let client: SubframeClient | undefined
  const action = await mountPage({
    externalControl: true,
    requestConsent: () => client?.requestConsent(),
    changed: (state) => client?.reportStatus(state),
  })
  if (!action) return
  addSheet(document, hidden)
  runtime.onChange = () => {
    void action('settings')
      .then((s) => client?.reportStatus(s))
      .catch(() => {})
  }
  client = new SubframeClient({
    onWelcome: (msg) => {
      runtime.setTopContext(msg.topHost, msg.topBlocked)
      void action('settings')
        .then(async (s) => {
          if (msg.running && !s.blocked && runtime.config.approved) {
            const next = await action(msg.scope === 'full' ? 'full' : 'start', {
              refresh: true,
              broadcast: true,
            })
            client?.reportStatus(next)
          } else if (msg.captions && !s.blocked && runtime.config.approved) {
            const next = await action('captions', {
              refresh: true,
              enable: true,
              broadcast: true,
            })
            client?.reportStatus(next)
          } else {
            client?.reportStatus(s)
          }
        })
        .catch(() => {})
    },
    onAction: (msg) => {
      runtime.setTopContext(msg.topHost, msg.topBlocked)
      void action(msg.action, {
        refresh: true,
        enable: msg.enable,
        broadcast: true,
      })
        .then((s) => client?.reportStatus(s))
        .catch(() => {})
    },
  })
  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted || e.defaultPrevented || e.isComposing || e.repeat) return
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.getModifierState('AltGraph')) return
      if (e.code === 'KeyA' || e.code === 'KeyW') {
        e.preventDefault()
        e.stopPropagation()
        client?.requestAction(e.code === 'KeyW' ? 'full' : 'toggle')
      } else if (e.code === 'KeyQ' || e.code === 'KeyI') {
        e.preventDefault()
        e.stopPropagation()
        void action(e.code === 'KeyQ' ? 'selection' : 'input', true).catch(() => {})
      }
    },
    true,
  )
}

async function main() {
  if (!document.body || !/^https?:$/.test(location.protocol)) return
  if (window !== window.top) {
    if (isDormantFrame()) {
      const wake = () => {
        if (isDormantFrame()) return
        window.removeEventListener('resize', wake)
        void mountSubframe().catch(() => {})
      }
      window.addEventListener('resize', wake, { passive: true })
      return
    }
    await mountSubframe()
    return
  }
  if (document.querySelector('[data-open-translate="controls"],[data-open-translate="userscript"]'))
    return
  const host = document.createElement('div')
  host.setAttribute('data-open-translate', 'userscript')
  host.setAttribute('translate', 'no')
  host.dataset.otVersion = __OT_VERSION__
  const root = host.attachShadow({ mode: 'closed' })
  const mount = document.createElement('div')
  addSheet(root, [common.replaceAll(':root', '.ot-app'), app, mobile, panel].join('\n'))
  root.append(mount)
  document.documentElement.append(host)
  const controller = new Controller(host, root)
  if (!(await controller.mount())) {
    host.remove()
    return
  }
  addSheet(document, hidden)
  // Suppress composed keyboard events from reaching page shortcuts while typing in the panel.
  for (const type of ['keydown', 'keyup', 'keypress', 'input', 'paste', 'copy', 'click']) {
    root.addEventListener(type, (e) => e.stopPropagation())
  }
  controller.redraw = () => render(<App c={controller} />, mount)
  controller.redraw()
}
void main().catch(() => console.warn('[Open Translate] Unable to load. Check userscript permissions.'))
