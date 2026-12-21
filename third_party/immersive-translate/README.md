# 站点规则与许可

开译将沉浸式翻译历史开源版 0.0.41 的 54 组站点规则适配为本项目的 JSON 配置。上游提交为 [6df13da](https://github.com/immersive-translate/old-immersive-translate/tree/6df13da22664bea2f51efe5db64c63aca59c4e79)。

- [specialRules.js.txt](specialRules.js.txt) 是[上游规则文件](https://github.com/immersive-translate/old-immersive-translate/blob/6df13da22664bea2f51efe5db64c63aca59c4e79/src/lib/specialRules.js)的逐字节副本，仅用于离线校验和重新生成规则。
- [sites.json](sites.json) 是 Open Translate 修改后的规则源码。改动包括域名边界和路径匹配、选择器规范化、缩小邮件正文范围，以及移除会误选作者栏的规则。
- 两份规则文件适用 [Mozilla Public License 2.0](LICENSE)。再分发修改后的规则时请保留许可、归属和相应源码。项目自有代码适用 [MIT](../../LICENSE)。

## 离线验证

在项目根目录运行 `npm run check:sites`，核对上游规则、许可证的 SHA-256 和转换结果。`npm run import:sites` 从同一份文本重新生成 JSON。[转换脚本](../../scripts/site-rules.mjs)只解析静态字面量，不执行上游脚本。

浏览器仅使用转换后的数据。扩展的 `THIRD_PARTY_NOTICES.txt` 和油猴脚本末尾包含许可证、归属及修改后的规则源码。
