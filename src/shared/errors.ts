const labels: Record<string, [string, string]> = {
  speechMedia: [
    '请只播放一个可见的视频或音频，再开启声音翻译。',
    'Play one visible audio or video element, then try again.',
  ],
  speechTrack: [
    '无法读取此音轨。请检查原视频声音、跨域限制或改用播放器字幕。',
    'Audio unavailable. Check the audio track or site restrictions, or try player captions.',
  ],
  speechUnavailable: [
    '当前浏览器或页面不支持本机听译，请尝试双语字幕。',
    'On-device audio translation is unavailable here. Try bilingual captions.',
  ],
  speechModel: [
    '英语识别包下载或校验失败，请检查网络并重试。',
    'Could not download or verify the English model. Check the connection and retry.',
  ],
  speechSlow: [
    '设备暂时跟不上音频，已停止听译。请降低播放速度再试。',
    'Recognition fell behind and stopped. Try a slower playback speed.',
  ],
  speechLanguage: [
    '本机听译目前仅识别英语，请选择英语或自动检测。',
    'Audio input currently supports English. Select English or Detect language.',
  ],
  key: ['请先到「翻译服务」填写 API 密钥。', 'Add an API key in Translation services.'],
  endpoint: [
    '请填写不含账号、查询参数和片段的 HTTPS 地址，或使用本机服务。',
    'Use an HTTPS or loopback URL without credentials, query or fragment.',
  ],
  permission: [
    '请先在翻译服务中授权访问此地址。',
    'Grant access to this endpoint in Translation services.',
  ],
  networkRetry: ['翻译连接暂时中断，将自动重试。', 'Connection interrupted. Retrying automatically.'],
  networkRedirect: [
    '翻译请求跳转到了其他域名，已停止请求。请检查网络或服务地址。',
    'Translation stopped after a cross-origin redirect. Check the network or service URL.',
  ],
  networkSetup: [
    '脚本管理器未能发起请求，请检查服务地址和域名授权。',
    'The userscript manager could not start the request. Check the service URL and host permissions.',
  ],
  network: [
    '连接失败，请检查网络、服务地址或跨域设置。',
    'Connection failed. Check your network, service URL and CORS settings.',
  ],
  model: ['请检查模型名称。', 'Check the model name.'],
  modelsPath: [
    '无法推断模型列表地址。请填写以 /v1 或 /chat/completions 结尾的地址，或手动输入模型。',
    'Use a URL ending in /v1 or /chat/completions, or enter the model manually.',
  ],
  modelsEmpty: [
    '没有找到可选模型。请检查服务权限，或手动输入模型名称。',
    'No models found. Check your access or enter a model manually.',
  ],
  source: ['请指定原文语言。', 'Choose a source language.'],
  response: [
    '服务未返回有效译文，请检查模型和语言。',
    'No valid translation returned. Check the model and languages.',
  ],
  timeout: ['翻译超时，请稍后重试。', 'Translation timed out. Please retry.'],
  empty: ['服务返回了空译文。', 'The service returned empty text.'],
  markers: [
    '译文中的格式标记不完整，已保留原文。',
    'The translation lost formatting markers. Original preserved.',
  ],
  length: ['文本过长，请分段翻译。', 'Text is too long. Split it into shorter passages.'],
  cancelled: ['已停止翻译。', 'Translation stopped.'],
  blocked: ['此站已停用翻译，请先修改站点规则。', 'Translation is disabled by a site rule.'],
  capture: [
    '未能截取当前标签页。请点浏览器工具栏中的扩展图标重新框选，或直接粘贴截图到文件工作台。',
    'Could not capture this tab. Reopen the toolbar popup or paste a screenshot into Files.',
  ],
  unavailable: [
    '此页无法注入扩展。请打开普通网页或刷新后重试。',
    'Open a normal web page or reload this tab to use the extension.',
  ],
  consent: ['请在扩展面板确认所选服务。', 'Confirm the selected service in the popup.'],
  changed: ['设置已变更，请重新翻译。', 'Settings changed. Translate again.'],
  native: [
    '浏览器不支持本地翻译或当前语言对。请更换服务或指定原文语言。',
    'On-device translation is unavailable. Change the service or choose another language pair.',
  ],
  download: [
    '请在工作台选择原文语言，点击翻译以下载浏览器语言包。',
    'Choose the source language and click Translate in the workspace to download the language pack.',
  ],
  invalid: ['格式有误，请检查文件或配置。', 'Invalid file or configuration.'],
  large: ['文件超过处理上限，请拆分后重试。', 'File exceeds processing limits. Try a smaller file.'],
  encrypted: ['暂不支持加密或受 DRM 保护的文件。', 'Encrypted or DRM-protected files are unsupported.'],
  noText: [
    '未找到可翻译的文字，请检查文件或选择正确的识别语言。',
    'No text found. Check the file or OCR language.',
  ],
  ocr: [
    '本地识别失败，请检查图片或识别语言。',
    'Local OCR failed. Check the image or recognition language.',
  ],
  failed: ['处理失败，请重试或检查设置。', 'Operation failed. Retry or check settings.'],
  'http:400': [
    '请求无效，请检查语言和模型设置。',
    'Invalid request. Check languages and model settings.',
  ],
  'http:401': ['密钥无效或已过期。', 'Invalid or expired API key.'],
  'http:403': ['服务拒绝访问，请检查密钥和权限。', 'Access denied. Check API key and permissions.'],
  'http:404': ['未找到服务地址或模型。', 'Service endpoint or model not found.'],
  'http:429': [
    '翻译服务暂时限制了请求，请稍后重试。',
    'The translation service is limiting requests. Try again later.',
  ],
  'http:456': ['本月翻译额度已用完。', 'Translation quota exhausted.'],
}
export function codeOf(err: unknown) {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : 'failed'
  return Object.hasOwn(labels, msg) || /^http:\d{3}$/.test(msg) ? msg : 'failed'
}
export function explain(error: unknown, locale: 'zh' | 'en') {
  const code = codeOf(error)
  if (!labels[code])
    return (locale === 'zh' ? '服务响应异常' : 'Service error') + ' (HTTP ' + code.slice(5) + ')'
  return labels[code][locale === 'zh' ? 0 : 1]
}
