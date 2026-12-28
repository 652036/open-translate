import type { Lang, Source } from './languages'
import type { Tokenizer } from './quality'

// Only fixed topic IDs can leave the content script. Context is evidence,
// never an instruction, a translation or an extra paragraph for Google.
const clues = {
  analysis:
    /\b(?:analy[sz](?:e[ds]?|ing|is|t)|analytics|dashboards?|data(?:sets?)?|metrics?|statistics|reports?|surveys?|benchmarks?|research(?:es|ed|ing)?|trends?|predictions?|forecasts?|recommendations?|performance|monitoring|tracking)\b/i,
  opinion:
    /\b(?:author|writer|reader|memoir|essay|poem|philosoph\w*|perspective|reflection|wisdom|personal experience|lived experience)\b/i,
  ai: /\b(?:LLMs?|AI|language models?|GPT(?:-?\d+)?|Gemini|ChatGPT|Claude|DeepSeek|neural networks?|inference|fine[- ]tun(?:e|ing)|model weights|tokeni[sz]ers?|transformer models?|system prompts?|AI assistants?|coding agents?|agentic|MCP|machine learning|Neon High)\b/i,
  design:
    /\b(?:aesthetics?|typography|art direction|designers?|visual design|artwork|music|literature|interior design|colour palette|color palette|architecture|curators?)\b/i,
  food: /\b(?:flavou?rs?|delicious|dishes|dish|dessert|kitchen|cook(?:ing|ed)?|salty|sweet|sour|bitter|ingredients?|soup|recipe|sauce|pizza|coffee|wine|cheese|meal|food|tomatoes|onions?|ginger|watermelon|apples|oranges?|peaches|grapes?|berries|bananas?|cakes?|cider|pies?|juice|tasty|restaurant|fruit|eat(?:ing)?|ate|baked|ripe|crisp)\b/i,
  chemistry:
    /\b(?:gas(?:es)?|chemical|noble gases?|isotope|atoms?|atomic|balloons?|periodic table|hydrogen|liquid helium|cryogenic|neon (?:lights?|signs?|lamps?)|spectr(?:um|a))\b/i,
  finance:
    /\b(?:loans?|deposits?|deposited|depositing|withdraw(?:als?|ing)?|withdrew|mortgages?|savings?|lender|banking|robbed|robbery|rob|bank transfer|money|ATM|teller|checking account|account balance|interest rates?|credit card|cash|overdraft|central bank)\b/i,
  river:
    /\b(?:rivers?|riverside|streambed|creek|canal|shoreline|flood(?:ed|ing)?|waters? rose|downstream|upstream|canoe|kayak|water's edge)\b/i,
  network:
    /\b(?:TCP|UDP|HTTPS?|localhost|ethernet|firewalls?|packets?|sockets?|IP address|router|server listens?|listening on|TCP\/IP|port forwarding|nginx)\b/i,
  shipping:
    /\b(?:harbou?rs?|docks?|docked|cargo|ships?|sail(?:ed|ing)?|vessel|maritime|ferry|customs|freight|coastguard)\b/i,
  git: /\b(?:git|github|gitlab|pull requests?|commits?|rebase|checkout|repository|repos?|merge conflict|cherry-pick)\b/i,
  tree: /\b(?:tree|trees|trunk|twig|twigs|bark|leaves|leaf|orchard|oak|pine|maple|pruning)\b/i,
  computing:
    /\b(?:USB|wireless|keyboard|cursor|trackpad|computer|bluetooth|laptop|scroll wheel|right-click|touchpad)\b/i,
  biology:
    /\b(?:rodents?|mice|mousetrap|laboratory rat|cat (?:chased|caught)|hawk caught|timid creature|ran into the hole|paws|fur|cheese|cage|whiskers)\b/i,
  code: /\b(?:programming|debug(?:ging)?|compiler|interpreter|pip install|source code|scripts?|packages?|syntax|function call|software|coding|undocumented feature|patch(?:ed|es)?|regression|crash(?:es|ed)?|stack trace|hotfix)\b/i,
  insects: /\b(?:insects?|beetle|pests?|antennae|wings|crawled|mosquito|stung|bitten|mattress)\b/i,
  snake: /\b(?:reptiles?|snakes?|scales|slither(?:ed|ing)?|constrictor|venom)\b/i,
  database:
    /\b(?:SQL|database|databases|postgres(?:ql)?|mysql|sqlite|primary key|foreign key|schema|query plan|column names?)\b/i,
  furniture: /\b(?:furniture|dining room|chairs?|tablecloth|dinner|kitchen|cutlery|sofa|living room)\b/i,
  music: /\b(?:guitar|drums?|vocals?|melody|jazz|orchestra|violin|chords?|bandmates?)\b/i,
  audio: /\b(?:amplifier|headphones?|speakers?|stereo|frequenc(?:y|ies)|treble|subwoofer|equalizer)\b/i,
  fishing: /\b(?:fish(?:ing|erman)?|angler|bait|lake|fished|rod and reel|lure|catch of the day)\b/i,
  fashion:
    /\b(?:fashion|catwalk|runway show|photoshoot|photo shoot|posing|supermodel|modelling agency|modeling agency)\b/i,
  hardware:
    /\b(?:serial number|SKU|manufacturer|model number|device settings|phone number|product code|year of manufacture)\b/i,
  apple:
    /\b(?:iPhone|MacBook|iPad|iOS|macOS|Apple Watch|AirPods|Cupertino|App Store|WWDC|Tim Cook|Safari browser)\b/i,
  cloud:
    /\b(?:AWS|Azure|GCP|kubernetes|cloud computing|virtual machines?|data cent(?:er|re)s?|on-premises|serverless)\b/i,
  sky: /\b(?:sky|rain(?:ing)?|storm|weather|fog|thunder|lightning|sunset|sunlight)\b/i,
  auth: /\b(?:OAuth|JWT|bearer|access credentials|authentication|authenticate|sign-in|refresh token|API key)\b/i,
  money: /\b(?:crypto|blockchain|ethereum|bitcoin|wallet address|defi|NFTs?|stablecoins?|ERC-20)\b/i,
  sewing: /\b(?:needle|sewing|sew|stitch|yarn|embroidery|fabric|cotton)\b/i,
  social:
    /\b(?:tweet|tweets|retweets?|repl(?:y|ies)|comments?|posted|discussion|forum|timeline|subreddit)\b/i,
  concurrency:
    /\b(?:CPU|multithreading|deadlock|threading|mutex|scheduler|parallelism|worker pool|concurrency|race condition)\b/i,
}
type Topic = keyof typeof clues
type Meaning = Partial<Record<Topic | 'verb', string>>
const senses: Record<string, Meaning> = {
  insights: { ai: '分析结果|分析結果', analysis: '分析结果|分析結果', opinion: '见解|見解' },
  findings: { analysis: '研究结果|研究結果' },
  recommendations: { analysis: '建议|建議' },
  updates: { analysis: '最新进展|最新進展' },
  agent: { ai: 'Agent' },
  agents: { ai: 'Agents' },
  prompt: { ai: 'Prompt' },
  prompts: { ai: 'Prompts' },
  bank: { verb: '指望', finance: '银行|銀行', river: '河岸' },
  port: { verb: '移植', network: '端口|連接埠', shipping: '港口' },
  branch: { git: '分支', tree: '树枝|樹枝', finance: '分行' },
  mouse: { computing: '鼠标|滑鼠', biology: '老鼠' },
  bug: { verb: '烦扰|煩擾', code: '程序错误|程式錯誤', git: '程序错误|程式錯誤', insects: '虫子|蟲子' },
  python: { code: 'Python', snake: '蟒蛇' },
  table: { database: '数据表|資料表', furniture: '桌子' },
  bass: { music: '贝斯|貝斯', audio: '低音', fishing: '鲈鱼|鱸魚' },
  model: { ai: '模型', fashion: '模特', hardware: '型号|型號' },
  apple: { apple: 'Apple', food: '苹果|蘋果', tree: '苹果|蘋果' },
  cloud: { cloud: '云端|雲端', sky: '云|雲' },
  token: { auth: '令牌|權杖', ai: '词元|詞元', money: '代币|代幣' },
  thread: { verb: '穿线|穿線', sewing: '线|線', social: '讨论串|討論串', concurrency: '线程|執行緒' },
  taste: { verb: '尝起来|嚐起來', design: '品味', ai: '品味', food: '味道' },
  helium: { ai: 'Helium', chemistry: '氦气|氦氣' },
  neon: { ai: 'Neon', chemistry: '氖气|氖氣' },
}
const words = new RegExp(`\\b(?:${Object.keys(senses).join('|')})\\b`, 'gi')
const testWord = new RegExp(words.source, 'i')
export function needsSense(text: string, source: Source, target: Lang) {
  return (
    (source === 'en' || source === 'auto') &&
    (target === 'zh-CN' || target === 'zh-TW') &&
    (testWord.test(text) || /\bcooked\b/i.test(text))
  )
}

// Neither a linked address nor an @handle is evidence for the topic.
function clean(input: string) {
  return input.replace(
    /https?:\/\/[^\s⟦⟧<>]+|(?<![\w.+-])[\w.+-]+@[\w.-]+\.\w+|[@#][\w.-]+|⟦\s*\d+\s*⟧/giu,
    ' ',
  )
}
function optionsFor(word: string) {
  return Object.keys(senses[word]).filter((key): key is Topic => key !== 'verb')
}
function topics(input: string, options: Set<Topic>) {
  return Array.from(options).filter((topic) => clues[topic].test(input))
}
function stripMarkerTokens(input: string) {
  return input.replace(/⟦\s*\d+\s*⟧/gu, '')
}
function verbSense(word: string, { before, after }: SelectionFrame) {
  const left = stripMarkerTokens(before)
  const right = stripMarkerTokens(after)
  const hasModal =
    /\b(?:I|we|you|they|can|could|would|will|should|must|may|to|never|please|don't|don’t|cannot|didn't|didn’t|do not)\s*$/i.test(
      left,
    )
  switch (word.toLowerCase()) {
    case 'bank':
      return hasModal && /^\s+on\b/i.test(right)
    case 'thread':
      return (hasModal || !left.trim()) && /^\s+(?:(?:a|the|this|that|my|your)\s+)?needle\b/i.test(right)
    case 'bug':
      return (hasModal || !left.trim()) && /^\s+(?:me|us|him|her|them|you)\b/i.test(right)
    case 'port':
      return (
        hasModal &&
        /^\s+(?:(?:a|the|this|that|my|your|our)\s+)?(?:software|app|library|code|game|project)\b/i.test(
          right,
        )
      )
    case 'taste':
      return (
        !/\b(?:a|the|its|that|this|my|your)\s*$/i.test(left) &&
        /^\s+(?:good|bad|great|sweet|sour|bitter|salty|delicious|the same|like)\b/i.test(right)
      )
    default:
      return false
  }
}
export function senseHints(text: string, context?: string | LocalWindow) {
  if (!context || !testWord.test(text)) return
  if (typeof context !== 'string') {
    const before = stripMarkerTokens(context.before)
    const after = stripMarkerTokens(context.after)
    if (verbSense(text, { before, after })) return ['verb']
    if (text.toLowerCase() === 'bank') {
      if (
        /\b(?:river|creek|canal)\s*$/i.test(before) ||
        /^\s+of (?:the |a )?(?:river|creek|canal)\b/i.test(after)
      )
        return ['river']
      if (
        /^\s+(?:account|teller|loan|robbery|vault|transfer|deposit|approved|closes|opens)\b/i.test(
          after,
        ) ||
        /\b(?:robbed|rob|deposit at|works? (?:in|for)) (?:the |a )?$/i.test(before)
      )
        return ['finance']
    }
  }
  const candidates = new Set<Topic>()
  for (const [word] of clean(text).matchAll(words))
    for (const topic of optionsFor(word.toLowerCase())) candidates.add(topic)
  const evidence = typeof context === 'string' ? context : context.before + ' ' + context.after
  const result = topics(clean(evidence.slice(-480)), candidates)
  if (result.length) return result
  if (typeof context !== 'string' && context.nearby) {
    const broader = topics(clean(context.nearby), candidates)
    if (broader.length) return broader
  }
}

const boundary = /[.!?;\n。！？；]|\b(?:whereas|but|then|while)\b/i
export function selectionWindow(input: string, start: number, end: number) {
  const left = input
    .slice(Math.max(0, start - 200), start)
    .split(boundary)
    .at(-1)!
  const right = input.slice(end, end + 200).split(boundary, 1)[0]
  const nearby = input.slice(Math.max(0, start - 220), start) + ' ' + input.slice(end, end + 220)
  return { before: left, after: right, nearby }
}
export type SelectionFrame = { before: string; after: string }
export type LocalWindow = SelectionFrame & { nearby?: string }
// Sentence boundaries follow punctuation and line breaks. Do not split the
// dots inside an email or URL before they are redacted by the transport.
export function sourceSentence(input: string, start: number, end: number): SelectionFrame {
  const stop = /[。！？；\r\n]|[.!?;](?=\s|$)/u
  return {
    before: input.slice(0, start).split(stop).at(-1)!,
    after: input.slice(end).split(stop, 1)[0],
  }
}
export function literalChemical(input: string, word: string, offset: number) {
  if (!/^(?:Helium|Neon)$/i.test(word)) return false
  const { before, after } = selectionWindow(input, offset, offset + word.length)
  return clues.chemistry.test(before + ' ' + after)
}
// In "a river bank ... the bank approved my loan" a single passage can
// contain two senses. Resolve occurrences independently and abstain on ties.
function decision(
  word: string,
  input: string,
  offset: number,
  hints?: string[],
  aliases?: ReadonlySet<string>,
) {
  const meanings = senses[word.toLowerCase()]
  const choices = new Set(optionsFor(word.toLowerCase()))
  const left = input.slice(Math.max(0, offset - 220), offset)
  const right = input.slice(offset + word.length, offset + word.length + 220)
  const before = left.split(boundary).at(-1)!
  const after = right.split(boundary, 1)[0]
  const clause = before.slice(-92) + ' ' + after.slice(0, 92)
  const pick = (matches: string[]) => {
    const values = new Set(
      matches
        .map((key) => (Object.hasOwn(meanings, key) ? meanings[key as keyof Meaning] : undefined))
        .filter(Boolean),
    )
    if (values.size === 1) return values.values().next().value
  }
  const near = topics(clause, choices)
  if (near.length) return pick(near)
  if (
    choices.has('ai') &&
    aliases?.size &&
    left
      .split(/[.!?;\n]/)
      .at(-1)
      ?.match(/\b[A-Z][a-z]+\b/g)
      ?.some((name) => aliases.has(name))
  )
    return meanings.ai
  const wider = topics(left + ' ' + right, choices)
  if (wider.length) return pick(wider)
  return hints && pick(hints)
}

// A bare noun, a highlighted word, or a short standalone sentence can lose
// the subject when translated separately. Let MT handle verbs, compounds,
// unsupported senses and weak evidence instead of globally replacing words.
export function resolveSenses(
  input: string,
  token: Tokenizer,
  target: Lang,
  hints?: string[],
  aliases?: ReadonlySet<string>,
) {
  if (!testWord.test(input)) return input
  const whole = input
    .replace(/⟦\d+⟧/g, '')
    .trim()
    .replace(/[.!?。！？]+$/, '')
    .toLowerCase()
  return input.replace(words, (word: string, index: number) => {
    const key = word.toLowerCase()
    const prefix = input.slice(Math.max(0, index - 30), index)
    const suffix = input.slice(index + word.length, index + word.length + 30)
    if (/[\w@#/.+-]$/.test(prefix) || /^(?:[-_/.]\w|\.\d)/.test(suffix)) return word
    const isolated = whole === key
    // Product terms are kept in their source spelling by protectTechnical.
    // Here they only participate in local topic extraction, including captions.
    if (/^(?:agents?|prompts?)$/.test(key)) return word
    // The object of a transfer verb is information being communicated.
    // Do not treat countable reports or findings as an ability or a verb.
    if (/^(?:insights|findings|recommendations|updates)$/.test(key)) {
      const delivery =
        /\b(?:giv(?:e[ns]?|ing)|gave|sends?|sent|sending|offers?|offered|share[ds]?|sharing|deliver(?:s|ed|ing)?|provide[ds]?|providing|receiv(?:e[ds]?|ing)|gets?|got|getting|bring(?:s|ing)?|brought|generat(?:e[ds]?|ing)|return(?:s|ed|ing)?)\s+(?:(?:me|us|you|them|her|him|users?|readers?|with|some|new|useful|valuable|daily|weekly|monthly|personalized|actionable|relevant|key|its|their)\s+){0,4}$/i.test(
          input.slice(Math.max(0, index - 78), index),
        )
      if (!isolated && !delivery) return word
      const choice =
        decision(word, input, index, hints, aliases) ??
        (delivery && key === 'insights' ? '见解|見解' : undefined)
      if (!choice) return word
      const [cn, tw] = choice.split('|')
      return token(target === 'zh-TW' ? (tw ?? cn) : cn)
    }
    if (!isolated) {
      if (key === 'taste') {
        if (
          !/\b(?:good|great|excellent|bad|poor|impeccable|amazing|refined|terrible) $/i.test(prefix) ||
          /^\s+of\b/i.test(suffix)
        )
          return word
      } else if (key === 'helium' || key === 'neon') {
        // Leave full model names, chemistry prose, determiner phrases, and adjectival collocations to MT.
        const capitalized = /^[A-Z]/.test(word)
        const hasAlias = !!aliases?.size || !!hints?.includes('model-alias')
        if (
          (!capitalized && !hasAlias) ||
          /\b(?:Gemini|Claude|GPT) $/i.test(prefix) ||
          /\b(?:a|an|the|this|that|these|those|some|any|my|your|its|our|their)\s+$/i.test(prefix) ||
          /^\s+(?:High|Pro|Flash|Ultra)\b/.test(suffix) ||
          /^\s+(?:green|blue|red|pink|orange|yellow|purple|violet|cyan|magenta|white|glow(?:ing)?|light(?:s|ing)?|sign(?:s)?|lamp(?:s)?|tube(?:s)?|color(?:s|ed)?|colour(?:s|ed)?|aesthetic(?:s)?|palette|vibe(?:s)?|style|paint|ink|dye|accent(?:s)?|highlight(?:s)?|border(?:s)?|text|theme|gas(?:es)?|balloon(?:s)?|floating|float(?:s|ed)?|filled|tank(?:s)?|cylinder(?:s)?|atom(?:s)?|isotope(?:s)?|plasma|laser(?:s)?|leak(?:s|ing)?|voice)\b/i.test(
            suffix,
          )
        )
          return word
      } else {
        if (
          !/\b(?:a|an|the|this|that|one|my|your|its|our|their|another|favourite|favorite) $/i.test(
            prefix,
          )
        )
          return word
        if (
          /^\s+[a-z]+/i.test(suffix) &&
          !/^\s+(?:is|was|has|had|will|can|may|must|should|would|and|or|in|by|at|from|on|to|for|with|that|which|itself|too|again|today|here|there|opened|closed|failed|worked|runs|changed|works)\b/i.test(
            suffix,
          )
        )
          return word
      }
    }
    const value = decision(word, input, index, hints, aliases)
    if (!value) return word
    if (!isolated && (key === 'helium' || key === 'neon') && value.includes('气')) return word
    const [cn, tw] = value.split('|')
    return token(target === 'zh-TW' ? (tw ?? cn) : cn)
  })
}
