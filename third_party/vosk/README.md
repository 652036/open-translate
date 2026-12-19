# 本机英语听译

本项目使用 [Vosk API](https://github.com/alphacep/vosk-api) 和 [vosk-browser 0.0.8](https://www.npmjs.com/package/vosk-browser/v/0.0.8)。Vosk、该浏览器封装及选用的英语识别模型按 [Apache-2.0](LICENSE) 授权。归属与修改说明也随安装文件分发。

## 代码与模型

[构建脚本](../../scripts/speech-worker.mjs)从锁定的 npm 包中校验并提取包含 WebAssembly 的本地加载器。Open Translate 修改了模块加载和 Emscripten 的函数分派，使用[固定的函数绑定](../../src/content/speech-bindings.js)，无需在运行时拼接和执行 JavaScript 字符串。工作线程和音频处理由本项目实现。油猴版把识别引擎压缩后放进单文件，扩展版仅在确认听译时从自身安装包读取。

[英语识别模型](https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz)由 Vosk 浏览器项目托管。模型数据不在安装包内。原始模型来自 Alpha Cephei 的 [Vosk 模型目录](https://alphacephei.com/vosk/models)。核对过归档中的识别数据，与[原始 ZIP](https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip)中的对应文件一致。运行时只接受下表的浏览器压缩包。

| 文件                                                    | SHA-256                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| `vosk-model-small-en-us-0.15.tar.gz`（41,184,862 字节） | `f0b24bb92a48ca575b6a96500d6b543f0f079c573dfe85bbe16001fc0404e1d8` |
| `vosk-model-small-en-us-0.15.zip`                       | `30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498` |

[模型加载器](../../src/content/speech-engine.ts)拒绝重定向、非预期长度和哈希，复用站点缓存时也重新核对。浏览器可能禁止使用缓存或请求模型，模型服务不可用时会提示失败。音频不上传，识别文字沿用所选翻译服务。具体操作见[使用说明](../../docs/USERSCRIPT.md#只有声音时)和[隐私说明](../../PRIVACY.md)。

## 离线验收

准备通过校验的 `.tar.gz` 和带 flite 过滤器的 ffmpeg。安装依赖与 Playwright 浏览器后，在仓库根目录运行以下命令。第二项验收还需开发者自己提供解压的 Chrome 版 Tampermonkey。

```bash
npm run build
npm run test:speech -- /path/to/vosk-model-small-en-us-0.15.tar.gz
TAMPERMONKEY_PATH=/path/to/manager npm run test:tampermonkey -- --offline-x --speech-pack /path/to/vosk-model-small-en-us-0.15.tar.gz
```

测试仅播放本地合成语音，模型下载与翻译接口都使用本地响应。识别在浏览器中实际运行，中文译文是测试固定值。

## 另一次联网试用

在临时 Chromium 扩展配置中，使用同一段合成英语和已核对的本地模型，仅将转写文字交给 MyMemory。示例没有加载真实用户的网页或音频。

<img src="../../docs/screenshots/speech-live.png" width="320" alt="合成英语经过 Vosk 本机转写后，MyMemory 实际返回的中文与英语同时显示">

示例在普通负载下识别了完整句子。较高负载下也出现过把 city 听成 see 的情况。转写错误会影响后续翻译。播放有现成文字字幕的视频时，优先打开播放器字幕。听译在支持时使用 AudioWorklet 分块，短暂的页面渲染延迟不会直接触发翻译。未确定的单个冠词会等待更多声音。
