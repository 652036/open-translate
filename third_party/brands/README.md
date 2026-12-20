# 公司和产品名称索引

增强翻译在英语或自动检测译成简繁中文时启用这份本地数据。普通使用者不用维护名单。更新脚本或扩展即可取得相应版本的索引，不会在浏览网页时查询外部词库、运行来源包的代码或下载图标。

[目录](catalog.json)有 5,776 个不区分大小写的候选名称。2,489 个拼写较有辨识度，2,545 个可能有常用含义，另有 742 个可能是名称里的普通单词、地名或人名片段。后两组需要更多语境。名称、标识和商标属于各自权利人。数据不代表厂商认可本项目。

[技术分类](technical.json)另存 LobeHub 的 354 个产品名称标识和 CSpell 的 235 个技术缩写。产品标识是上述索引的子集。识别新的组合名时，程序先检查原句中的产品、专业语境与普通词含义，再分别保护品牌、开发工具后缀或技术角色。大小写和原有的链接、强调标签都会保留。

## 公开数据

| 来源                                                                                 | 快照版本 | 取用范围                           | 许可    |
| ------------------------------------------------------------------------------------ | -------- | ---------------------------------- | ------- |
| [Simple Icons](https://www.npmjs.com/package/simple-icons)                           | 16.41.0  | 品牌标题及部分别名                 | CC0-1.0 |
| [LobeHub Icons](https://www.npmjs.com/package/@lobehub/icons)                        | 6.21.0   | AI 公司和产品的标题                | MIT     |
| [Compromise](https://www.npmjs.com/package/compromise)                               | 14.21.0  | 组织名称，地名和人名用于标注歧义   | MIT     |
| [CSpell Companies](https://www.npmjs.com/package/@cspell/dict-companies)             | 3.2.15   | 公司词表中的候选拼写               | MIT     |
| [CSpell Software Terms](https://www.npmjs.com/package/@cspell/dict-software-terms)   | 5.4.16   | 软件工具候选拼写与计算机缩写       | MIT     |
| [an-array-of-english-words](https://www.npmjs.com/package/an-array-of-english-words) | 2.0.0    | 标注普通词歧义，不分发完整英文词表 | MIT     |

[来源锁定记录](sources.json)包含 npm 包的完整性值、原始条数及生成文件的 SHA-256。[许可与归属](NOTICES.txt)随脚本和扩展分发。构建时会合并、过滤和去重，并用 Node 的英文地区名称补充歧义标注。[匹配逻辑](../../src/shared/brands.ts)使用完整单词边界、最长匹配和局部上下文。短缩写、新产品、部分非拉丁名称可能不在索引内。

## 维护

在仓库根目录执行下列命令。普通构建和验证直接读取快照。刷新和重现需要 Node、npm 和 tar。

- `npm run check:brands` 离线核对快照、格式约束、关键名称及许可校验值。
- `node scripts/brands.mjs --reproduce` 按固定版本与完整性值重新提取并逐文件核对，不改写快照。已有 npm 缓存时可追加 `--offline`。当前快照使用 Node 24 和完整 ICU 数据生成。
- `npm run update:brands` 在制作新版本时从 npm 取最新数据，拒绝不符合预期的包名、许可证、结构及体积。检查数据差异和许可后重新跑 `npm test`、`npm run build:userscript` 和 `npm run verify:all`。

词库来源发生变化时需要审查并随版本分发，运行中的脚本不会远程修改规则。
