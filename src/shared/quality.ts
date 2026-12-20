import type { Lang, Source } from './languages'
import { comparisonNames, protectBrands, protectTechnical, technicalContext } from './brands'
import { literalChemical } from './senses'

export type Tokenizer = (value: string) => string

// An identifier is a destination, even when the browser renders it in several spans.
// Keep hashtags, federated handles and version labels distinct from ordinary prose.
const identifier =
  /(?<![\w.+@-])@[\w-]{1,64}(?:\.[\w-]{1,64}){0,8}(?:@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+){1,8}|\/[\w-]+(?:\.[\w-]+)*)?(?!\w)|(?<![\w&#])#[\p{L}\p{M}\p{N}_]{1,140}(?![\p{L}\p{M}\p{N}_])/gu
const version = /\bv\d+(?:\.\d+){1,4}(?:-(?:alpha|beta|preview|rc|dev|canary)(?:[.-]?\d+)?)?(?!\w)/gi

const model =
  /\b(?:GPT|ChatGPT|Claude|Gemini|Grok|DeepSeek|Llama|Qwen|Mistral|DALL[·-]E)(?:[ -](?:Sonnet|Opus|Haiku))?[ -]?[vVrRoO]?\d+(?:\.\d+){0,3}(?:o|-turbo)?(?:[ -](?:mini|nano|small|medium|large|pro|flash|turbo|lite|preview|instruct|chat|[A-Z][a-z]{2,20})(?!\w))?(?!\w)/g
const namedModel =
  /\b(?:Gemini (?:Helium|Neon|Flash|Ultra|Nano|Pro)|Claude (?:Mythos|Opus|Sonnet|Haiku)|Mythos \d+(?:\.\d+){1,3})(?!\w)/g
const heading =
  / (?:New|How|Release|Model|Update|Review|What|The|And|For|Now|Just|Is|First|With|Pricing|Available|Features|API|Launch|Has|Can|Does|Was|Will|Supports)$/

// Normalise just the acronym before a numeric version. Making the entire
// model pattern case-insensitive would swallow the next ordinary word.
function modelSpelling(text: string) {
  return text.replace(/(?<![\w./-])gpt(?=[ -]?\d+\.\d+\b)/gi, 'GPT')
}

// A short name is evidence of a model only within the same passage as its
// full name. Do not carry names into replies, articles or unrelated posts.
export function modelAliases(input: string) {
  input = modelSpelling(input)
  const names = new Set<string>()
  for (const series of [model, namedModel]) {
    for (const [label] of input.matchAll(series)) {
      const short = label.match(/(?:^|[ -])([A-Z][a-z]{2,20})(?: \d+(?:\.\d+)+)?$/)?.[1]
      if (short && !heading.test(label) && !/^(Pro|Flash|Nano|Ultra|Lite|Mini|Preview)$/.test(short))
        names.add(short)
    }
  }
  return names
}
const device =
  /\b(?:iPhone|iPad|MacBook|Pixel|Galaxy|Xperia|Surface|AirPods|Apple Watch|Vision Pro|Android|iOS|iPadOS|macOS|watchOS|Windows)(?:[ -](?:[A-Z]?\d+(?:\.\d+){0,2}[a-zA-Z]?|Duo|Fold|Flip|Pro|SE|Air|Plus|Max|Ultra|Mini|mini|Series|Studio|XL)){0,4}(?!\w)/g
const software =
  /\b(?:VS Code|Visual Studio Code|GitHub Copilot|GitHub Actions|Apple Vision Pro|WebGPU|WebGL|Three\.js|Node\.js|Next\.js|Vue\.js|React Native|TypeScript|JavaScript|OpenAI|ChatGPT|Docker|GitHub|GitLab|PostgreSQL|PyTorch|TensorFlow|Hugging Face)(?: v?\d+(?:\.\d+){0,3})?(?!\w)/g
const apiName =
  /\b[a-zA-Z]\w{0,63}(?:\.[a-zA-Z_$]\w{0,63}){0,6}\.[a-zA-Z_$]\w{0,63}[A-Z]\w{0,63}\b|\b(?:[a-z]{2,64}[A-Z][a-z]|[A-Z][a-z]{1,64}[A-Z][a-z]{1,64}[A-Z])\w{0,80}\b/g
const reference = /\b(?:PR|MR) #\d{1,12}\b/g
// High-confidence English interface labels. Ambiguous one-word nouns stay with the
// provider. An explicit personal glossary has priority over these local equivalents.
const labels = new Map(
  Object.entries({
    'go back': '返回',
    'back to top': '返回顶部',
    'go to homepage': '返回首页',
    'go home': '返回首页',
    'previous page': '上一页',
    'next page': '下一页',
    'show more': '显示更多',
    'show less': '收起',
    'read more': '阅读全文',
    'learn more': '了解更多',
    'load more': '加载更多',
    'view all': '查看全部',
    'see all': '查看全部',
    'view details': '查看详情',
    'show details': '显示详情',
    'hide details': '隐藏详情',
    'sign in': '登录',
    'sign up': '注册',
    'sign out': '退出登录',
    'log in': '登录',
    'log out': '退出登录',
    'create account': '创建账号',
    'forgot password?': '忘记密码？',
    'reset password': '重置密码',
    'change password': '修改密码',
    'remember me': '记住我',
    'email address': '电子邮箱',
    'save changes': '保存更改',
    'discard changes': '放弃更改',
    'try again': '重试',
    'copy link': '复制链接',
    'copy to clipboard': '复制到剪贴板',
    'open in new tab': '在新标签页中打开',
    'open in a new tab': '在新标签页中打开',
    'view source': '查看源代码',
    'source code': '源代码',
    'release notes': '版本说明',
    'report a bug': '报告问题',
    'new issue': '新建议题',
    'pull request': '拉取请求',
    'pull requests': '拉取请求',
    'new pull request': '新建拉取请求',
    'merge pull request': '合并拉取请求',
    'privacy policy': '隐私政策',
    'terms of service': '服务条款',
    'no results found': '未找到结果',
    'show password': '显示密码',
    'hide password': '隐藏密码',
    'choose file': '选择文件',
    'reply to thread': '回复讨论',
    'show replies': '显示回复',
    'add a comment': '添加评论',
    'send message': '发送消息',
    'follow back': '回关',
    'view profile': '查看个人资料',
    'enable notifications': '开启通知',
    'turn on notifications': '开启通知',
    'two-factor authentication': '双重验证',
    'edit profile': '编辑个人资料',
    'all rights reserved.': '保留所有权利。',
    'coming soon': '即将推出',
  }),
)

export function translateLabel(input: string, source: Source, target: Lang) {
  if (target !== 'zh-CN' || (source !== 'en' && source !== 'auto') || input.length > 64) return
  const trimmed = input.trim()
  const result = labels.get(trimmed.toLowerCase())
  return result && input.replace(trimmed, result)
}

export function protectIdentities(input: string, token: Tokenizer) {
  return input.replace(identifier, (value) => (/^#\d+$/.test(value) ? value : token(value)))
}

export function protectNames(
  input: string,
  token: Tokenizer,
  source: Source,
  target: Lang,
  aliases?: ReadonlySet<string>,
  hints?: string[],
) {
  let text = input.replace(version, token).replace(reference, token)
  if (target !== 'zh-CN' && target !== 'zh-TW') return text
  if (source === 'auto' || source === 'en') {
    if (/\b(?:[PM]R #\d+|[Vv][Ss] ?[Cc]ode|GitHub|IDE|npm|copilot[A-Z]\w*)\b/.test(input)) {
      text = text.replace(/\b(?:GitHub )?[Cc]opilot\b/g, token)
    }
    text = text.replace(
      /\b(typescript|javascript)(?= (?:code|file|project|compiler|types|module)s?\b)/g,
      (lang) => token(lang === 'typescript' ? 'TypeScript' : 'JavaScript'),
    )
    text = text.replace(
      /\b(mobile|desktop) (safari|chrome|firefox|edge)\b/gi,
      (_, edition: string, name: string) => {
        const which =
          edition.toLowerCase() === 'mobile' ? (target === 'zh-CN' ? '移动版' : '行動版') : '桌面版'
        return token(which + ' ' + name[0].toUpperCase() + name.slice(1).toLowerCase())
      },
    )
  }
  text = modelSpelling(text)
    .replace(model, (match) => {
      // A capitalised heading after a model number isn't necessarily a code name.
      const tail = match.match(heading)?.[0] || ''
      return token(match.slice(0, match.length - tail.length)) + tail
    })
    .replace(namedModel, token)
    .replace(device, (value) =>
      /^(?:Surface|Pixel|Galaxy|Windows|Android)$/.test(value) ? value : token(value),
    )
  const english = source === 'auto' || source === 'en'
  const technicalTopic = english && (hints?.includes('ai') || technicalContext(input))
  if (english) text = protectTechnical(text, token, technicalTopic)
  text = text.replace(software, token)
  if (english) text = protectBrands(text, token, technicalTopic, comparisonNames(input))
  text = text.replace(apiName, token)
  if (!aliases?.size) return text
  return text.replace(/\b[A-Z][a-z]{2,20}\b/g, (word, index: number) =>
    aliases.has(word) && !literalChemical(text, word, index) ? token(word) : word,
  )
}

export function isIdentity(text: string) {
  identifier.lastIndex = 0
  return !/^#\d+$/.test(text) && identifier.exec(text)?.[0] === text
}

// Terse demo credits often omit articles, possessives and the subject of "running".
// Make those relations explicit for MT only inside short, separated lists. Keep
// names opaque. Do not interpret ordinary prose, a desktop browser or an OS as a phone.
export function clarifyCredits(input: string, lookup: (key: string) => string) {
  if (input.length > 720 || !/\s[+·|]\s/u.test(input)) return input
  const fields = input.split(/(\s+[+·|]\s+)/u)
  if (fields.length < 5) return input
  return fields
    .map((field, i) => {
      if (i % 2) return field
      const asset = field.match(
        /^(⟦\d+⟧)(?:'s|’s)? official ([\w-]+(?: [\w-]+){0,5}) \(from (?:their|its) (?:web)?site\)$/i,
      )
      if (
        asset &&
        lookup(asset[1])
          .replace(/^(?:⟦\d+⟧)+/u, '')
          .startsWith('@')
      )
        return asset[2] + ' from ' + asset[1] + "'s official website"
      const platform = field.match(/^(⟦\d+⟧) running (?:on|in|via) (⟦\d+⟧)$/i)
      if (platform && /^(?:iPad|iPhone|Pixel|Galaxy|Xperia)\b/.test(lookup(platform[1]))) {
        const browser = lookup(platform[2]).match(/^移动版 (Safari|Chrome|Firefox|Edge)$/)
        if (browser) return 'running in ' + browser[1] + ' on ' + platform[1]
      }
      return field
    })
    .join('')
}
// Normalise the typography of Chinese translations, without walking inside
// opaque URLs, inline code, or glossary entries. Keep paragraph breaks intact.
export function chineseSpacing(text: string) {
  if (!/\p{Script=Han}/u.test(text)) return text
  return text
    .replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '$1')
    .replace(/([（【「『《])[ \t]+/gu, '$1')
    .replace(/(?<![ \t])[ \t]+(?=[，。！？；：）】」』》])/gu, '')
    .replace(/([，。！？；：])[ \t]+(?=\p{Script=Han})/gu, '$1')
    .replace(/(\p{Script=Han})(?=[A-Za-z])/gu, '$1 ')
    .replace(/([A-Za-z])(?=\p{Script=Han})/gu, '$1 ')
}
// Do not let a release credit or a PR number become the subject of a sentence.
// Restrict commit labels to the Conventional Commits prefix syntax.
const changeLabels = new Map(
  Object.entries({
    feat: '新功能',
    fix: '修复',
    perf: '性能优化',
    refactor: '重构',
    docs: '文档',
    chore: '维护',
    ci: '持续集成',
    deps: '依赖更新',
  }),
)
export function changeTitle(input: string, plain: (key: string) => string) {
  let prefix = '',
    body = input,
    suffix = ''
  if (input.length < 640 && !input.includes('\n')) {
    const credit = input.match(/^(⟦\d+⟧)( \([\p{L}\p{M}\d .,'’_-]{1,72}\))?(⟦\d+⟧)?: (.+) (⟦\d+⟧)$/u)
    if (
      credit &&
      plain(credit[1]).startsWith('@') &&
      (!credit[3] || !plain(credit[3])) &&
      /^(PR|MR) #\d+$/.test(plain(credit[5]))
    ) {
      prefix = credit[1] + (credit[2] || '') + (credit[3] || '') + '：'
      body = credit[4]
      suffix = ' ' + credit[5]
      if (/^Revert .+/.test(body)) {
        prefix += '撤销更改：'
        body = body.slice(7)
      }
    }
    const heading = body.match(/^([a-z]{2,8})(\([\w./-]{1,50}\))?(!?): (.+)$/)
    const label = heading && changeLabels.get(heading[1])
    if (heading && label) {
      prefix += label + (heading[2] || '') + heading[3] + '：'
      body = heading[4]
    }
  }
  return { prefix, body, suffix }
}
