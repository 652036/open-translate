import catalog from '../../third_party/brands/catalog.json'
import technical from '../../third_party/brands/technical.json'
import type { Tokenizer } from './quality'

// The index is built lazily once per translation context. Match complete names
// longest first. A name in the catalogue is a candidate, not a translation.
type Entry = { id: string; name: string; ambiguous: boolean; fragment: boolean }
const index = new Map<string, Entry[]>()
function candidates(first: string) {
  if (!index.size) {
    for (const [group, names] of Object.entries(catalog)) {
      for (const name of names) {
        const id = name.toLowerCase()
        const start = id.match(/^\w+/)![0]
        const list = index.get(start) ?? []
        list.push({ id, name, ambiguous: group !== 'distinctive', fragment: group === 'fragments' })
        index.set(start, list)
      }
    }
    for (const list of index.values()) list.sort((a, b) => b.name.length - a.name.length)
  }
  return index.get(first.toLowerCase())
}

const organizationBefore =
  /\b(?:boycott(?:ing|ed)?|acquir(?:e|es|ed|ing)|sue[ds]?|suing|join(?:ed|ing)?|invest(?:s|ed|ing)? in|work(?:s|ed|ing)? (?:at|for)|partner(?:s|ed|ing)? with|(?:founder|CEO|CTO|shares|employees|investors|engineers) (?:at|of)|IPO (?:before|after))\s+$/i
const organizationAfter =
  /^\s+(?:IPOs?|go(?:es|ing)? public|went public|stocks?|shares?|investors?|shareholders?|market cap|valuation|revenue|earnings|founders?|co-?founders?|CEO|CTO|CFO|employees?|engineers?|spokesperson|announc(?:es|ed|ing)|launch(?:es|ed|ing)|unveil(?:s|ed|ing)|rais(?:es|ed|ing) \$|acquir(?:es|ed|ing)|releas(?:es|ed|ing)|report(?:s|ed) earnings|fil(?:es|ed) for|is hiring|hires?|joins?|sues|Inc|Corp|LLC|Ltd)\b/i
const productAfter =
  /^\s+(?:Pro|AI|Enterprise|API|CLI|SDK|IDE|LLM|chatbot|assistant|platform|apps?|browsers?|extensions?|plugins?|subscriptions?|pricing|accounts?|servers?|dashboard|models?|search engine|website|updates?|v?\d+\.\d+)\b/i
const productBefore =
  /\b(?:using|use[sd]?|tr(?:y|ied)|install(?:ed|ing)?|download(?:ed|ing)?|subscrib(?:e|ed) to|switch(?:ed|ing)? to|powered by|built (?:with|on)|integrat(?:e|es|ed) with|sign(?:ed)? (?:in|up) (?:to|with))\s+$/i
const aiProviders = /^(?:anthropic|perplexity|claude|gemini|mistral|grok|copilot|cursor|sora|codex)$/
const familiarCompany = /^(?:google|facebook|twitter|amazon|nvidia|tesla|meta|youtube|apple)$/
const products = new Set(technical.products)
const acronyms = new Set(technical.acronyms)
const technology =
  /\b(?:AI|GenAI|LLMs?|GPT|MCP|RAG|APIs?|(?:S|A)DKs?|CLI|IDE|GPU|CPU|NLP|VLMs?|OCR|SaaS|DevOps|chatbots?|neural networks?|language models?|fine-tuning|inference|tool calls?|system prompts?|coding agents?|machine learning|software development|open[- ]source|command[- ]line|source code|code generation|runtime|npm|pip install|typescript|Node\.js|sandbox|debugging|workflow automation|runtime environments?|code samples?|software libraries|package managers?|function calls?|server[- ]side|client[- ]side|orchestration|code execution|toolsets?|deployments?)\b/i
const initialism = /^(?:LLM|GPT|MCP|RAG|API|SDK|ADK|CLI|IDE|GPU|CPU|NLP|VLM|OCR|A2A)s?$/
const technicalRole =
  /\b(?:build(?:ing)?|creat(?:e[ds]?|ing)|define|evaluate|deploy(?:ing)?|develop|debug|orchestrate|configure|run|train|coding|autonomous|agentic|multi|remote|voice|code|workflow)[ -](?:(?:new|your|a|an|the|custom|first|own|local|text|realtime|voice|sandbox|software|AI) ){0,3}agents?\b|\bagents?-to-agent\b/i
const technicalRoleTitle =
  /^\s+(?:SDK|ADK|CLI|MCP|Tools?|Mode|Protocol|Platform|Development|Runtime|Engine|Framework|Orchestration|Logic|Config(?:uration)?|Builder|Skills|Toolkit)\b/i
const languageUse =
  /\b(?:framework|packages?|scripts?|interpreters?|runtimes?|libraries|library|modules?|functions?|programming|code|developers?|applications?|dependencies|versions?|examples?|tools?|pip|[23]\.\d+)\b/i
const ordinaryAgent =
  /\b(?:travel|insurance|estate|literary|special|federal|FBI|CIA|secret|talent|sports|free|sales|border|customs|patrol|rental|ticket|booking|shipping|chemical|cleaning|binding|causative|infectious|nerve|oxidizing|biological|law enforcement|undercover|recruitment|intelligence|field|covert|foreign|user)[ -]$/i
const nonProduct =
  /\b(?:zodiac|horoscopes?|astrolog\w*|constellations?|star sign|sun sign|moon sign|rising sign|air sign|planetary|born under|Mercury in|Taurus|Sagittarius|Capricorn)\b/i
const productAction =
  /\b(?:ask(?:s|ed|ing)?|gave|giv(?:e[sn]?|ing)|tell|told|call(?:s|ed|ing)?|prompt(?:ed|ing)?|quer(?:y|ied)|test(?:ed|ing)?|compare[ds]?|using|use[sd]?|try|tried|install(?:ed)?|switch(?:ed)? to|build with|integrat(?:e|ed|ing) with)\s*$/i
const productPredicate =
  /^\s+(?:(?:just|now|also|already|proactively|automatically|can|will|has)\s+){0,3}(?:answer|respond|repl(?:y|ie)|generat|summari[sz]|remind|send|sent|notif|support|integrat|writ|creat|suggest|recommend|reason|help|search|analy[sz]|translat)\w*\b/i
const promptVerbBefore =
  /\b(?:to|will|won['’]t|would|wouldn['’]t|may|might|can|can['’]t|cannot|could|couldn['’]t|should|shouldn['’]t|must|do|don['’]t|does|doesn['’]t|did|didn['’]t|please|let|helps?|never|often|always|automatically|immediately|also)\s+$/i
const promptVerbObject =
  /^\s+(?:me|you|him|her|them|us|it|someone|everyone|anyone|users?|developers?|devs?|engineers?|admins?|customers?|people|clients?|operators?|reviewers?|maintainers?|contributors?|callers?|readers?|visitors?|teams?|a|an|the|this|that|these|those|my|your|our|their|his|its|each|every|some|any|another|⟦\d+⟧)(?!\w)/i
const promptAdjectiveAfter =
  /^\s+(?:reply|replies|response|responses|action|payment|attention|arrival|delivery|service|assistance|support|fix|fixes|patch|patches|update|updates|review|reviews|resolution|turnaround|feedback|notification|notice|refund|answer|release|rollout|recovery|handling|escalation|investigation|follow[- ]up|triage|mitigation)\b/i
const promptNounBefore =
  /(?:\b(?:a|an|the|this|that|these|those|my|your|our|their|his|her|its|some|any|many|few|several|multiple|more|most|all|both|each|every|no|other|another|same|different|various|extra|additional|single|one|two|three|four|five|six|seven|eight|nine|ten|\d+|system|user|assistant|developer|custom|default|initial|base|root|meta|raw|full|final|original|exact|new|old|next|previous|first|last|good|better|best|bad|short|long|simple|complex|clear|detailed|structured|reusable|saved|shared|built[- ]in|builtin|predefined|dynamic|static|hardcoded|inline|multiline|text|image|voice|video|coding|chat|AI|LLM|GPT|few[- ]shot|zero[- ]shot|one[- ]shot|multi[- ]turn|follow[- ]up|natural[- ]language|English|Chinese|markdown|JSON|XML|command|shell|terminal|input|eval|with|of|for|about|from|into|without|using|via|through|write|writing|read|reading|edit|editing|save|saving|load|loading|store|storing|share|sharing|send|sending|pass|passing|run|running|test|testing|compare|comparing|generate|generating|optimi[sz](?:e|ing)|craft|crafting|design|designing|manage|managing|cache|caching|evaluate|evaluating|chain|chaining|parse|parsing|refine|refining|tune|tuning|improve|improving|reuse|reusing)|['’]s)\s+$/i
const promptCompoundAfter =
  /^\s+(?:engineering|injection|templates?|cach(?:e|ing)|tuning|tokens?|chaining|compression|optimi[sz](?:ation|er)|eval(?:uation)?s?|versioning|management|library|libraries|gallery|guide|builder|editor|history|files?|guard|shield|design|format|length|window|pack|kit|mode|studio)\b/i

function neighborhood(text: string, start: number, end: number) {
  const left = text
    .slice(Math.max(0, start - 130), start)
    .split(/[.!?;\n]/)
    .at(-1)!
  const right = text.slice(end, end + 130).split(/[.!?;\n]/, 1)[0]
  return (left + ' ' + right).replace(/⟦\d+⟧/gu, ' ')
}
export function technicalContext(text: string) {
  if (
    technology.test(text) ||
    technicalRole.test(text) ||
    (/\bagents? (?:passed|ran|wrote|generated|failed) (?:all |the |its |unit )*(?:checks|tests|code)\b/i.test(
      text,
    ) &&
      /\b(?:Claude|Gemini|OpenAI|Anthropic|Codex|Copilot|Grok|GPT|ChatGPT|DeepSeek|Qwen)\b/.test(
        text,
      )) ||
    /\b(?:(?:parallel|coding) sub-?agents?|sub-?agent (?:loops?|workflows?|tools?|orchestration))\b/i.test(
      text,
    )
  )
    return true
  const plain = text.replace(/⟦\d+⟧/gu, '')
  for (const [, head] of plain.matchAll(/\b([A-Za-z]\w{1,40})\s+(?:AI |coding )?agents?\b/gi))
    if (products.has(head.toLowerCase())) return true
  return false
}

// Recognise new combinations by their components. A compound establishes
// evidence for repeated mentions only inside this translation segment.
// Inline markers separate runs and must never be swallowed as part of a name.
export function protectTechnical(text: string, token: Tokenizer, priorAI = false, preserveNouns = true) {
  const names = new Set<string>()
  const compound =
    /(?<![\w@#])([a-z][\w-]{1,56})((?:⟦\d+⟧)*[ \t-]+(?:⟦\d+⟧)*)(agents?(?:[ \t]+(?:SDK|CLI|kit|mode|builder|studio|framework|toolkit))?|assistant|copilot|studio|developer (?:tools|API|SDK|CLI)|API|SDK|CLI|IDE|MCP|devtools|workbench|workspace|plugin|extension|cloud|enterprise|pro|mode|skills|toolkit)(?!\w)/gi
  const technicalText = text.replace(
    compound,
    (whole: string, base: string, gap: string, suffix: string, offset: number) => {
      const id = base.toLowerCase()
      const role = /^agents?\b/i.test(suffix)
      if (
        role &&
        (ordinaryAgent.test(base + ' ') ||
          nonProduct.test(neighborhood(text, offset, offset + whole.length)))
      )
        return whole
      const titled = /^[A-Z]/.test(base)
      const identifier = /[a-z][A-Z]|[a-zA-Z]\d/.test(base)
      const entries = candidates(base)
      const distinctive =
        aiProviders.test(id) ||
        familiarCompany.test(id) ||
        Boolean(entries?.some((entry) => entry.id === id && !entry.ambiguous && !entry.fragment))
      const ambiguous =
        !distinctive &&
        (products.has(id) || Boolean(entries?.some((entry) => entry.id === id && !entry.fragment)))
      const shorthand = /^(?:AI|LLM|MCP|GPT|coding|multi|agent|agents|autonomous|agentic)$/i.test(base)
      const strongTail = /^(?:API|CLI|SDK|IDE|MCP|DevTools|Agents?)\b/.test(suffix)
      const strongSuffix = strongTail || /^developer (?:tools|API|SDK|CLI)\b/i.test(suffix)
      const repeated =
        !ambiguous &&
        titled &&
        strongTail &&
        !/^(?:The|This|That|My|Our|Your|An|Any|New|First|One|These|All|Each|Every|Use|Meet|With|Build|How)$/i.test(
          base,
        ) &&
        (text.lastIndexOf(base) !== offset || text.indexOf(base) !== offset)
      if (!(
        identifier ||
        (distinctive && (titled || aiProviders.test(id))) ||
        (ambiguous && titled && strongSuffix) ||
        (shorthand &&
          ((!role && strongTail) ||
            (preserveNouns && (role || /^(?:mode|skills|toolkit)$/i.test(suffix))))) ||
        repeated
      ))
        return whole
      if ((distinctive || repeated) && !shorthand) names.add(id)
      if (gap.includes('⟦')) return token(base) + gap + token(suffix)
      return token(whole)
    },
  )
  // Look for terminology in the original clause, before product masking
  // removes the very words that disambiguate an adjacent technical noun.
  const technicalTopic = priorAI || names.size > 0
  return technicalText.replace(/(?<![\w@#])[a-z]\w{1,56}\b/gi, (word: string, offset: number) => {
    const id = word.toLowerCase()
    if (
      names.has(id) &&
      /[A-Z]/.test(word) &&
      !nonProduct.test(neighborhood(technicalText, offset, offset + word.length))
    )
      return token(word)
    if (initialism.test(word) || acronyms.has(word)) return token(word)
    if (word === 'Python') {
      const context = neighborhood(technicalText, offset, offset + word.length)
      if (
        (technicalTopic || languageUse.test(context)) &&
        !/\b(?:snakes?|reptiles?|venom|prey|scales|coiled|constrictors?)\b/i.test(context)
      )
        return token(word)
    }
    if (!preserveNouns || !/^(?:agents?|prompts?|plugins?|chatbots?)$/i.test(word)) return word
    const left = technicalText.slice(Math.max(0, offset - 38), offset).replace(/⟦\d+⟧/gu, '')
    const right = technicalText
      .slice(offset + word.length, offset + word.length + 36)
      .replace(/⟦\d+⟧/gu, '')
    if (
      /^agents?$/i.test(word) &&
      (ordinaryAgent.test(left) ||
        /^\s+of (?:the |a )?(?:government|law|state|crown|change|infection)\b/i.test(right) ||
        (/^\s+[A-Z][a-z]+\b/.test(right) && word === 'Agent' && !technicalRoleTitle.test(right)))
    )
      return word
    const standalone = /^[A-Z]/.test(word) && technicalText.replace(/^\s*#{1,6}\s+/, '').trim() === word
    if (/^prompts?$/i.test(word)) {
      const rawLeft = technicalText.slice(Math.max(0, offset - 38), offset)
      const rawRight = technicalText.slice(offset + word.length, offset + word.length + 36)
      if (
        promptVerbBefore.test(rawLeft) ||
        promptVerbObject.test(rawRight) ||
        (/^prompt$/i.test(word) && promptAdjectiveAfter.test(rawRight))
      )
        return word
      if (!standalone && !promptNounBefore.test(rawLeft) && !promptCompoundAfter.test(rawRight))
        return word
    }
    return standalone || technicalTopic || technicalRoleTitle.test(right) ? token(word) : word
  })
}

// Bios often omit the verb in a former-employer list. Only resolve "ex."
// at a field boundary and when the catalogue confirms an entire company name.
export function profileTerms(text: string, token: Tokenizer, traditional: boolean) {
  const employers = text.replace(
    /(^|[\n|•·])([ \t]*)(?:ex[.:-][ \t]*|(?:previously|formerly) (?:at|with) +)([^\n|•·]+)/gi,
    (whole, boundary, space, list: string) => {
      const names: string[] = []
      let cursor = 0
      while (cursor < list.length) {
        const tail = list.slice(cursor)
        const separator = names.length ? /^(?:,[ \t]*| +(?:and|&) +)/i.exec(tail)?.[0] : ''
        if (separator === undefined) break
        const item = tail.slice(separator.length)
        const first = item.match(/^\w+/)?.[0]
        const entry =
          first &&
          candidates(first)?.find(
            ({ id, name, ambiguous }) =>
              item.slice(0, name.length).toLowerCase() === id &&
              /^(?:$|,| +(?:and|&) |[ \t]*[.;]|[ \t]*$)/i.test(item.slice(name.length)) &&
              (!ambiguous ||
                ((familiarCompany.test(id) || aiProviders.test(id)) &&
                  (names.length > 0 || item.startsWith(name)))),
          )
        if (!entry) break
        names.push(entry.name)
        cursor += separator.length + entry.name.length
      }
      if (!names.length) return whole
      return (
        boundary +
        space +
        token((traditional ? '曾任職於 ' : '曾任职于 ') + names.join('、')) +
        list.slice(cursor)
      )
    },
  )
  // Some MT engines replace the joiner in a single emoji with a space.
  return employers.replace(
    /\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)+/gu,
    token,
  )
}

// These are established terms in cosmology and language modelling. Neither
// initial capitals nor the mere presence of "AI" make them brand mentions.
export function technicalMeanings(input: string, token: Tokenizer, traditional: boolean) {
  return input
    .replace(/\banthropic principle\b/gi, () => token(traditional ? '人擇原理' : '人择原理'))
    .replace(/\bperplexity\b/gi, (word: string, index: number, text: string) => {
      const before = text.slice(Math.max(0, index - 42), index)
      const after = text.slice(index + word.length, index + word.length + 68)
      if (organizationAfter.test(after) || productAfter.test(after)) return word
      if (
        /\b(?:token|training|validation|log|model|calculate|calculating|measuring|measure|reduce|lowering) $/i.test(
          before,
        ) ||
        /^ (?:scores?|metrics?|values?|of (?:the |a |this |our )?(?:language |n-gram )?model|on (?:the |a )?(?:test set|validation set|dataset|corpus)|and (?:cross[- ]entropy|entropy))\b/i.test(
          after,
        )
      )
        return token('困惑度')
      return word
    })
}

function likelyName(
  entry: Entry,
  written: string,
  before: string,
  after: string,
  inList: boolean,
  technicalTopic: boolean,
  compared: boolean,
) {
  const { id, name, ambiguous, fragment } = entry
  const capitalized = /[A-Z]/.test(written)
  if (products.has(id) && nonProduct.test(before + ' ' + after.split(/[.!?;\n]/, 1)[0])) return false
  // Direct lexical evidence wins over capitalization, even in all-caps captions.
  if (
    /^\s+(?:(?:is|was) (?:a |an |the )?(?:\w+ )?(?:name|planet|moon|star|city|country)|stock exchange)\b/i.test(
      after,
    ) ||
    /\b(?:Hong|New|United|Mount|Mt|Lake)\s+$/i.test(before) ||
    (/^(?:astra|saturn|neptune|mercury|mars|venus|pluto|uranus|kong)$/.test(id) &&
      !organizationAfter.test(after) &&
      !organizationBefore.test(before))
  )
    return false
  if (
    id === 'anthropic' &&
    /^\s+(?:principles?|reasoning|bias|selection|effects?|arguments?|coincidences?|constraints?|cosmology|landscapes?|pressure|activities|impacts?)\b/i.test(
      after,
    )
  )
    return false
  if (
    id === 'perplexity' &&
    (/\b(?:some|my|her|his|their|great|utter|lower|higher|low|high|average|token|model|measure|calculate|reduce|expressed|showed|stared in|looked on in|filled with|a look of)\s+$/i.test(
      before,
    ) ||
      /^\s+(?:of|scores?|values?|metrics?|measures?|and (?:entropy|cross[- ]entropy)|is (?:a|an|the) (?:measure|metric|score|exponential)|on (?:the |a )?(?:test|validation|dataset|corpus))\b/i.test(
        after,
      ))
  )
    return false
  if (
    id === 'apple' &&
    /^\s+(?:pie|juice|trees?|sauce|crumble|fruit|orchard|cider|seeds?|slices?|(?:and|vs\.?|versus) (?:orange|pear|banana)s?)\b/i.test(
      after,
    )
  )
    return false
  if (id === 'cursor' && /^\s+(?:keys?|position|blinks?|moves?|hovers?|points?)\b/i.test(after))
    return false
  if (id === 'meta' && /^\s+(?:analysis|data|tags?|description|joke|commentary)\b/i.test(after))
    return false
  if (id === 'amazon' && /^\s+(?:rainforest|river|basin|jungle)\b/i.test(after)) return false
  if (
    capitalized &&
    (aiProviders.test(id) || familiarCompany.test(id)) &&
    /\b(?:odd|weird|strange|surprising|ironic),?\s+$/i.test(before) &&
    /^\?/.test(after)
  )
    return true
  if (compared) return true
  // Read the topic from the source, even when a following API name or
  // acronym was masked earlier. Never let that override a literal sense.
  if (
    products.has(id) &&
    capitalized &&
    ((name.includes(' ') && written === name) ||
      (technicalTopic && (aiProviders.test(id) || familiarCompany.test(id))))
  )
    return true
  if (
    products.has(id) &&
    (capitalized || aiProviders.test(id)) &&
    (productAction.test(before) ||
      productPredicate.test(after) ||
      (aiProviders.test(id) &&
        /^\s+(?:platform|applications?|tools?|developer|interact|has access|to invoke)\b/i.test(
          after,
        )) ||
      /^\s+(?:agents?|assistants?|API|SDK|CLI|IDE|models?|AI|chatbot)\b/i.test(after) ||
      (!before.trim() && !after.trim() && aiProviders.test(id)))
  )
    return true
  // A fragment like "Data" or "Paris" can occur inside a company name
  // without being the company's name. Only strong evidence qualifies.
  if (fragment && !familiarCompany.test(id))
    return (
      capitalized &&
      /^\s+(?:IPOs?|Inc|Corp|LLC|Ltd|CEO|CTO|stock price|shareholders?|market cap)\b/i.test(after)
    )
  const organization = organizationBefore.test(before) || organizationAfter.test(after)
  if (organization && (capitalized || aiProviders.test(id) || !ambiguous)) return true
  if (!ambiguous && (capitalized || name === written)) return true
  if (!capitalized && !aiProviders.test(id)) return false
  if (productAfter.test(after) || (productBefore.test(before) && (capitalized || aiProviders.test(id))))
    return true
  if (!capitalized) return false
  if (
    id === 'apple' &&
    /^\s+(?:ID|TV|sells?|makes?|ships?|stores?|devices?|products?|services?|intelligence|pencils?)\b/i.test(
      after,
    )
  )
    return true
  if (
    familiarCompany.test(id) &&
    (/\b(?:from|by|at|to|about|vs|and|or|support)\s+$/i.test(before) ||
      /^\s+(?:and|vs|or|has|will|now|says|said|hired|executive|is (?:hiring|opening|acquiring|building))\b/i.test(
        after,
      ))
  )
    return true
  if (
    /^['’]s\b/i.test(after) &&
    (aiProviders.test(id) || /^(?:apple|meta|google|tesla|amazon)$/.test(id))
  )
    return true
  if (/^(?:anthropic|perplexity)$/.test(id)) {
    if (id === 'anthropic') return true
    return (
      !before.trim() ||
      /\b(?:from|at|by|vs\.?|versus|and|or|about|like|support|ask|asked|test|tested|prefer|paying for|thanks to|competes with|competing with|compared (?:with|to)|partnered with|instead of|working with|heard of|fan of|told)\s+$/i.test(
        before,
      ) ||
      /^\s+(?:is|was|has|will|can|and|or|vs\.?|versus|just|now|today|built|makes|says)\b/i.test(after)
    )
  }
  if (
    aiProviders.test(id) &&
    /\b(?:OpenAI|ChatGPT|DeepSeek|DeepMind|Anthropic|Perplexity|LLM|GPT|chatbot|AI|coding agent)\b/i.test(
      before + ' ' + after,
    )
  )
    return true
  // Lists of products often share a single verb. Limit this to adjacent
  // items in the list and do not carry the hint through another sentence.
  if (
    inList &&
    name === written &&
    !/^(?:helium|neon|apple|python|go|rust|shell|ray|sky|swift|edge|threads?)$/.test(id)
  )
    return true
  return name === written && /[a-z][A-Z]/.test(name)
}

// A comparison supplies evidence for both participants even in all-lowercase
// posts. Collect it before masking turns one side into a placeholder. Require
// two catalogue entries, not just two capitalized words or an ambiguous noun.
export function comparisonNames(source: string) {
  const names = new Set<string>()
  if (!/\b(?:vs|versus)\b/i.test(source)) return names
  const known = (word: string) => {
    const id = word.toLowerCase()
    return candidates(word)?.some(
      (item) => item.id === id && (familiarCompany.test(id) || aiProviders.test(id) || !item.ambiguous),
    )
  }
  for (const [, a, b] of source.matchAll(
    /(?<![\w@#.-])([a-z][\w]{1,48})[ \t]+(?:vs\.?|versus)[ \t]+([a-z][\w]{1,48})(?![\w-])/gi,
  )) {
    if (!known(a) || !known(b)) continue
    names.add(a.toLowerCase())
    names.add(b.toLowerCase())
  }
  return names
}

export function protectBrands(
  text: string,
  token: Tokenizer,
  technicalTopic = false,
  compared = comparisonNames(text),
) {
  let result = '',
    cursor = 0
  for (const match of text.matchAll(/(?<![\w@#])\w+/g)) {
    const start = match.index
    if (start < cursor || !/[a-z]/i.test(match[0])) continue
    const list = candidates(match[0])
    if (!list) continue
    for (const entry of list) {
      const end = start + entry.name.length
      const written = text.slice(start, end)
      if (written.toLowerCase() !== entry.id || /[\w]/.test(text[end] ?? '')) continue
      const before = text
        .slice(Math.max(0, start - 72), start)
        .replace(/(?:⟦\d+⟧)+$/u, '')
        .split(/[.!?;\n]/)
        .at(-1)!
      const after = text.slice(end, end + 80).replace(/^(?:⟦\d+⟧)+/u, '')
      const inList =
        cursor > 0 &&
        start - cursor <= 12 &&
        /^(?:, ?|,? (?:and|or|vs\.?|&) )$/i.test(text.slice(cursor, start))
      const matchup =
        compared.has(entry.id) &&
        (/^[ \t]+(?:vs\.?|versus)[ \t]/i.test(after) ||
          /(?:^|\s)(?:vs\.?|versus)[ \t]+$/i.test(text.slice(Math.max(0, start - 16), start)) ||
          /^\s+(?:will|won|wins?|leads?|lost|beat|beats|competes?|is winning)\b/i.test(after))
      if (!likelyName(entry, written, before, after, inList, technicalTopic, matchup)) continue
      const name = /[A-Z]/.test(written) ? written : entry.name
      result += text.slice(cursor, start) + token(name)
      cursor = end
      break
    }
  }
  return result + text.slice(cursor)
}

// Short posts omit verbs. Preserve the order of the two entities, punctuation
// and uncertainty. A date, a code placeholder or a paragraph is not a company.
export function companyHeadline(input: string, plain: (key: string) => string) {
  if (input.length > 180 || input.includes('\n')) return
  const known = (key: string) => {
    const name = plain(key).toLowerCase()
    const first = name.match(/^\w+/)?.[0]
    return first && candidates(first)?.some((entry) => entry.id === name)
  }
  const post = input.trim()
  const prefix = post.match(/^(?:[-–—•*]|\d+[.)])[ \t]+/)?.[0] ?? ''
  const main = post.slice(prefix.length)
  const ending = (punct: string) =>
    punct === '!' ? '！' : punct === '?' ? '？' : punct === '.' ? '。' : ''
  let result
  const order =
    /^(⟦\d+⟧) (?:IPO|IPOs|goes public) (before|after) (⟦\d+⟧)([.!?]?)(?:[ \t]+(lol|haha)([.!?]?))?$/i.exec(
      main,
    )
  if (order && known(order[1]) && known(order[3])) {
    const which = order[2].toLowerCase() === 'before' ? '先' : '晚'
    result = order[1] + ' 比 ' + order[3] + ' ' + which + '上市'
    result += order[5]
      ? (/[?!]/.test(order[4]) ? ending(order[4]) : '，') + '哈哈' + (ending(order[6]) || '。')
      : ending(order[4])
  }
  const action = /^(boycott|support) (⟦\d+⟧)([.!?]?)$/i.exec(main)
  if (action && known(action[2]))
    result =
      (action[1].toLowerCase() === 'boycott' ? '抵制' : '支持') + ' ' + action[2] + ending(action[3])
  return result && input.replace(post, () => prefix + result)
}
