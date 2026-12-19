import catalog from '../../third_party/brands/catalog.json'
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
  /^\s+(?:Pro|AI|Enterprise|API|CLI|SDK|IDE|LLM|chatbot|assistant|apps?|browsers?|extensions?|plugins?|subscriptions?|pricing|accounts?|servers?|dashboard|models?|search engine|website|updates?|v?\d+\.\d+)\b/i
const productBefore =
  /\b(?:using|use[sd]?|tr(?:y|ied)|install(?:ed|ing)?|download(?:ed|ing)?|subscrib(?:e|ed) to|switch(?:ed|ing)? to|powered by|built (?:with|on)|integrat(?:e|es|ed) with|sign(?:ed)? (?:in|up) (?:to|with))\s+$/i
const aiProviders = /^(?:anthropic|perplexity|claude|gemini|mistral|grok|copilot|cursor|sora|codex)$/
const familiarCompany = /^(?:google|facebook|twitter|amazon|nvidia|tesla|meta|youtube|apple)$/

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

function likelyName(entry: Entry, written: string, before: string, after: string, inList: boolean) {
  const { id, name, ambiguous, fragment } = entry
  const capitalized = /[A-Z]/.test(written)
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
    /^\s+(?:pie|juice|trees?|sauce|crumble|fruit|orchard|cider|seeds?|slices?|and (?:orange|pear|banana)s?)\b/i.test(
      after,
    )
  )
    return false
  if (id === 'cursor' && /^\s+(?:keys?|position|blinks?|moves?|hovers?|points?)\b/i.test(after))
    return false
  if (id === 'meta' && /^\s+(?:analysis|data|tags?|description|joke|commentary)\b/i.test(after))
    return false
  if (id === 'amazon' && /^\s+(?:rainforest|river|basin|jungle)\b/i.test(after)) return false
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

export function protectBrands(text: string, token: Tokenizer) {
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
      if (!likelyName(entry, written, before, after, inList)) continue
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
