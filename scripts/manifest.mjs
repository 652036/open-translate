export function manifest(version, firefox) {
  const icons = Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icons/${size}.png`]))
  const command = (key, description) => ({
    suggested_key: { default: key },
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
          sidebar_action: {
            default_panel: 'app.html#text',
            default_title: 'Open Translate',
            default_icon: icons,
          },
        }
      : {
          minimum_chrome_version: '128',
          side_panel: { default_path: 'app.html#text' },
        }),
    action: { default_popup: 'popup.html', default_icon: icons, default_title: 'Open Translate' },
    options_ui: { page: 'app.html#settings', open_in_tab: true },
    background: firefox ? { scripts: ['background.js'] } : { service_worker: 'background.js' },
    permissions: firefox
      ? ['activeTab', 'storage', 'contextMenus']
      : ['activeTab', 'storage', 'contextMenus', 'sidePanel'],
    host_permissions: [
      'https://translate.googleapis.com/*',
      'https://edge.microsoft.com/*',
      'https://api.mymemory.translated.net/*',
      'https://translation.googleapis.com/*',
      'https://api.cognitive.microsofttranslator.com/*',
      'https://api-free.deepl.com/*',
      'https://api.deepl.com/*',
      'https://api.openai.com/*',
      'https://api.deepseek.com/*',
      'https://generativelanguage.googleapis.com/*',
      'https://api.anthropic.com/*',
      'https://dashscope.aliyuncs.com/*',
      'https://api.siliconflow.cn/*',
      'https://api.mistral.ai/*',
      'https://api.groq.com/*',
      'https://openrouter.ai/*',
    ],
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
      toggle: command('Alt+A', 'translatePage'),
      full: command('Alt+W', 'translateFull'),
      input: command('Alt+I', 'translateInput'),
      selection: command('Alt+Q', 'translateSelection'),
      captions: { description: '__MSG_toggleCaptions__' },
      screenshot: { description: '__MSG_translateScreenshot__' },
      sidePanel: { description: '__MSG_toggleSidePanel__' },
    },
  }
}
