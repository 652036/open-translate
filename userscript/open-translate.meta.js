// ==UserScript==
// @name         Open Translate · Bilingual web translation
// @name:zh-CN   Open Translate · 开译双语翻译
// @name:zh-TW   Open Translate · 開譯雙語翻譯
// @namespace    https://github.com/652036/open-translate
// @version      0.7.4
// @description  Click to translate the page and available video captions, click again to restore. Text goes to the selected service (Google by default).
// @description:zh-CN  点击侧边悬浮球翻译网页与可读取的视频字幕，再点还原。文字发往所选服务，默认 Google，可选微软翻译。
// @author       Open Translate contributors
// @license      MIT AND ISC AND MPL-2.0 AND Apache-2.0 AND CC0-1.0
// @homepageURL  https://github.com/652036/open-translate
// @supportURL   https://github.com/652036/open-translate/issues
// @icon         data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAFUElEQVR4nO2afUhdZRzHf+cKvsXSdEHLlQpFNNIKZNVkqf1lNnKulz98oalEzea8EYsp0jSGrqS8q42NhW6RMyh0Mmj5l5ut12W1tDZGgUragnS7V0td4D19v48e7/V49d5r3Xnv2Ace7++8CL/PeX7P85x7ztXEC7FWa+yU05ErupYpoifpIg8IdqMFAjsSOieiDVg0vSPcEtNtt9ns2L8oON8zM4mPVei6buUm2kpg1zTNFmm5ed9iIh4Foq2lm6ennUcQxqIFA+gZ7eWpd5uPiokFAhHlJY0oFSvCoAO9UTP1TnMtwjk0tDkidhTbRJcKhEELJGohUSOzzAnMls1xhEEPyqnYKCclwAE7Oe3oZ4gWCtijwmKSObCVQOSO4qO6Ls8hDBmMUtJC8OobqF7QospLrE7RG7Ej5AgLs+RpEeXFHYhz0ZakcP3Dsi0jUxyTkzJ4eVT6hoekd3hYPv/1FxxdPvcm3y6Jt62WxDXxcustqyQ6MkI6v+qVz76/iKNLo2nyvhZZXtyviyTJEmy86245ub0CkWd6lcyQkumDFGNPuCebuIafq7HXM1UHPpbBSyOIFkcT6WYPIP+lqcrOkUo0fzgDGYr0a5dVomz+0N7VI21d3yJaEnvABAxO/PUz/vqPjwJyQ8Ab16XAxORV2dN8QrZkpUnaumTsWUhQC1zoH5Y9TRB4LE0efyRVBv8Yxb7fMYWGS/aGVJxxjQQ4y+Q3vSd3xsWp45xuzZgFmOh3F/rl0y975SbM+X9PXcVeF7ZXCtV6cE0EXmz9QI6d/QaRSGJcvPz0Wi2i+RgCjcc6pQeJL8YLW7KwTiSo5EnABeyTE3JH5avq6qckrJVP+nrli527JBWxO4bA2xAYuTKm1gM2tajhs6D6IBa3eKnb/izOchFwgbrOk1KPxv2U2NbaImW41Xgj72kcdWEIkD+vjMvh9i4pzElXyfec75fG1k7JxjgoeiIdZ7gIuMB9r+9W90S/1b8psVHRsrZyJ5d2bDfgrwuzgPWtFlUmdWXPqOTPY0xUlz6JHknAGS4CKtBy9mt1xQvWPySH8ouwxzUePix9Xjal3I89M7gLECbF5NahhJg8S6m6NBdH5sNzeK43liWQs3+futfhrGO0AfSGWYqYBUjV/o/U1EmKUE7G1OlOwARYNiyfpTDKipgFWEYsHfc7TfYGS2jjg/eo8iIBEzBK5WB+oZpxuBaYvxvwGL8/EHcBDtrD7afU3P8okmX5tCHREfs4js7cbhvlFBABTp0puPr8hyHTYCWUSW/Yq0rK+P5gCDAZJkXMZcNbC44HzkwB7QEKMMGyjCx5Cc0TGxrq0SPDalHj4mYIdGLl5ULG5JmoNwIi4AsHuk/JruNtsjfvKSVpCPjLigmwl+qxwBVgDHCMhJyAmRsCXvBJgKXAG7XlsFwBX55KEJ8ECFdXrrL+shyBMz9clENtXYi8QwE7PmPQvMLFaVNKqrp95h2oL/gqwMWMV5xTrS8PtWZx8MHWaXRBBjb8IjYqSolw0WKJMfYk5UnASHbwEr9KDqtPrs7+ovHB1v/5ZJoLV0pCghKiGKXaRn9Egv89WU+oR4uh9GLDjHq4O/t4fUB8HAdBhAOP15NQRnzBUVKD16m7EYYMcy84EBuvmAYkdHpBXf25V0wksrxkqy76EYRBD2t/wtbUgVDmBEgolJJROjLLPAESzBLm5MkCATJbTjaEwTImHCibrUbZuONRgHBgTznHrOgNKzZXSsSBq84fe9g4YLG9gEUFDCjyj4xnOp3OzaJLki7q5zaBEnIgoXPIasBisXSEy6rTiyVu8C9DahaTBTQqlQAAAABJRU5ErkJggg==
// @match        http://*/*
// @match        https://*/*
// @run-at       document-idle
// @noframes
// @sandbox      DOM
// @inject-into  content
// @updateURL    https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.meta.js
// @downloadURL  https://github.com/652036/open-translate/raw/refs/heads/main/userscript/open-translate.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_listValues
// @grant        GM_saveTab
// @grant        GM_getTabs
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      api-free.deepl.com
// @connect      api.anthropic.com
// @connect      api.cognitive.microsofttranslator.com
// @connect      api.deepl.com
// @connect      api.deepseek.com
// @connect      api.fireworks.ai
// @connect      api.groq.com
// @connect      api.hunyuan.cloud.tencent.com
// @connect      api.minimax.io
// @connect      api.mistral.ai
// @connect      api.moonshot.cn
// @connect      api.mymemory.translated.net
// @connect      api.openai.com
// @connect      api.siliconflow.cn
// @connect      api.together.ai
// @connect      ark.cn-beijing.volces.com
// @connect      dashscope.aliyuncs.com
// @connect      edge.microsoft.com
// @connect      generativelanguage.googleapis.com
// @connect      github.com
// @connect      integrate.api.nvidia.com
// @connect      localhost
// @connect      models.github.ai
// @connect      open.bigmodel.cn
// @connect      openrouter.ai
// @connect      qianfan.baidubce.com
// @connect      raw.githubusercontent.com
// @connect      translate.googleapis.com
// @connect      translation.googleapis.com
// @connect      *
// ==/UserScript==
