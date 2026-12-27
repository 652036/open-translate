import { engines, originPattern } from '../src/shared/catalog.ts'

export function hostPermissions(catalog = engines) {
  return [
    ...new Set(
      Object.values(catalog)
        .filter((e) => e.url && !e.optional && !e.custom)
        .map((e) => originPattern(e.url)),
    ),
  ]
}

export function manifest(version, firefox) {
  const icons = Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icons/${size}.png`]))
  const command = (letter, description) => ({
    suggested_key: { default: `Alt+${letter}`, mac: `MacCtrl+Shift+${letter}` },
    description: '__MSG_' + description + '__',
  })
  return {
    manifest_version: 3,
    name: '__MSG_title__',
    description: '__MSG_description__',
    version,
    default_locale: 'en',
    icons,
    ...(firefox
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'open-translate@652036.github.io',
              strict_min_version: '142.0',
              data_collection_permissions: {
                required: ['websiteContent', 'personalCommunications', 'authenticationInfo'],
              },
            },
          },
        }
      : { minimum_chrome_version: '128' }),
    action: { default_popup: 'popup.html', default_icon: icons, default_title: 'Open Translate' },
    options_ui: { page: 'app.html#settings', open_in_tab: true },
    background: firefox ? { scripts: ['background.js'] } : { service_worker: 'background.js' },
    permissions: ['activeTab', 'storage', 'contextMenus'],
    host_permissions: hostPermissions(),
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    content_scripts: [
      {
        matches: ['https://*/*', 'http://*/*', 'file:///*'],
        js: ['content.js'],
        css: ['content.css'],
        run_at: 'document_idle',
      },
    ],
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none'; base-uri 'none'; img-src 'self' data: blob:",
    },
    commands: {
      toggle: command('A', 'translatePage'),
      full: command('W', 'translateFull'),
      input: command('I', 'translateInput'),
      selection: command('Q', 'translateSelection'),
      captions: { description: '__MSG_toggleCaptions__' },
      screenshot: { description: '__MSG_translateScreenshot__' },
      mode: { description: '__MSG_toggleMode__' },
    },
  }
}
