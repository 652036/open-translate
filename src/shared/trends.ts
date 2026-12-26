// A web translator can copy the first verb into all the remaining changes
// in a list. Match each numeric pair independently, before restoring any
// opaque strings. Never infer a trend from arbitrary neighbouring numbers.
const number = String.raw`[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`
const unit = String.raw`(?:%|°[CF]|[a-zA-Zµμ]{1,20}(?:[·/][a-zA-Z]{1,10})?)`
const pair = new RegExp(
  String.raw`\bfrom[ \t]+([$€£¥]?)(${number})(?:[ \t]*(${unit}))?[ \t]+to[ \t]+([$€£¥]?)(${number})(?![.:,]\d|[\d/])`,
  'gi',
)
const direction = new RegExp(
  String.raw`([从從由][ \t]*[$€£¥]?(${number})(?:[ \t]*[a-zA-Z\u4e00-\u9fff%％°·/µμ]{1,20}?)??[ \t]*)(增加|增长|增長|上升|提升|提高|上涨|上漲|飙升|飆升|增|升|涨|漲|减少|減少|下降|降低|下跌|减|減|降|跌)(了?[到至]了?[ \t]*[$€£¥]?(${number}))(?![.:,]\d|[\d/])`,
  'gu',
)
const descending = /^(?:减|減|降|跌|下)/
const trailingUnit = new RegExp('^[ \\t]*(' + unit + ')(?![a-zA-Z/·])')
const trailingScale = /^[ \t]*(?:k|m|b|t|thousand|million|billion|trillion)(?![a-zA-Z/·])/i
const trailingOrdinal = /^[ \t]*(?:st|nd|rd|th)\b/i
const englishClauseBoundary = /[.!?;\n,]/
const englishRanking = /\b(?:rank(?:ings?|ed|s)?|leaderboards?|standings|position|seed|place|odds)\b/i
const chineseClauseBoundary = /[。！？；，.!?;,\n]/
const chineseRanking = /排名|排行|积分榜|積分榜|榜单|榜單|名次|位次|顺位|順位/u
const numeric = (s: string) => Number(s.replaceAll(',', '').replace('−', '-'))

// Check equivalent monetary amounts after localisation ($1.5M → 150 万美元).
// No exchange rates or rounding. Both endpoints must match the source.
const powers: Record<string, number> = {
  k: 3,
  thousand: 3,
  m: 6,
  million: 6,
  b: 9,
  billion: 9,
  t: 12,
  trillion: 12,
  千: 3,
  万: 4,
  萬: 4,
  亿: 8,
  億: 8,
  万亿: 12,
  萬億: 12,
}
function moneyKey(currency: string, a: string, unitA: string, b: string, unitB: string) {
  const amount = (value: string, unit: string) =>
    numeric(value + 'e' + (unit ? powers[unit.toLowerCase()] : 0))
  return currency + amount(a, unitA) + ':' + amount(b, unitB)
}
const moneyUnit =
  /^[ \t]*(万亿|萬億|[千万萬亿億])?[ \t]*(美元|美金|欧元|歐元|英镑|英鎊|日元|日圓|日圆|人民币|人民幣)/
function money(value: string) {
  const m = moneyUnit.exec(value)
  if (!m) return
  return {
    unit: m[1] ?? '',
    name: m[2][0],
    currency: ({ 美: '$', 欧: '€', 歐: '€', 英: '£', 日: '¥', 人: '¥' } as Record<string, string>)[
      m[2][0]
    ],
  }
}

// An isolated trailing unit is easily mistaken for a count or attached
// to only the final value. Repeat it in unambiguous measurements.
const shared = new RegExp(
  String.raw`\bfrom (${number}) to (${number}) (arcmin(?:utes?)?|tokens?\/s|tok\/s|Nm|N·m|mW|kW|W|GHz|MHz|kHz|Hz|ms|kg|mm|cm|°[CF]|fps|FPS)(?![\w/·])`,
  'g',
)
export function clarifyMeasures(source: string) {
  return source.replace(shared, (_, a, b, label: string) => {
    const unit = label === 'arcmin' ? 'arcminutes' : label
    return 'from ' + a + ' ' + unit + ' to ' + b + ' ' + unit
  })
}

export function repairTrends(source: string, output: string, traditional: boolean) {
  if (!/\bfrom[ \t]+[$€£¥+−\d-]/i.test(source) || !/[从從由]/u.test(output)) return output
  const changes = new Map<string, boolean | undefined>()
  const rates = new Map<number, string>()
  const amounts = new Map<string, boolean | undefined>()
  for (const match of source.matchAll(pair)) {
    const [phrase, leftCurrency, start, first, rightCurrency, end] = match
    const a = numeric(start)
    const b = numeric(end)
    const key = a + ':' + b
    // A repeated pair with different units or a ranking is ambiguous.
    const seen = changes.has(key)
    changes.set(key, undefined)
    if (seen || leftCurrency !== rightCurrency || a === b || !Number.isFinite(a) || !Number.isFinite(b))
      continue
    const prefix = source
      .slice(Math.max(0, match.index - 65), match.index)
      .split(englishClauseBoundary)
      .at(-1)!
    const rest = source.slice(match.index + phrase.length, match.index + phrase.length + 65)
    const suffix = rest.split(englishClauseBoundary)[0]
    if (englishRanking.test(prefix) || englishRanking.test(suffix)) continue
    const second = trailingUnit.exec(rest)?.[1]
    // "12 to 5 ms" shares a unit. "12 ms to 5 s" requires conversion.
    if (first && first !== second) continue
    if (!first && trailingScale.test(rest)) continue
    if (trailingOrdinal.test(rest)) continue
    if (leftCurrency && (!first || Object.hasOwn(powers, first.toLowerCase()))) {
      const amount = moneyKey(leftCurrency, start, first ?? '', end, first ?? '')
      amounts.set(amount, amounts.has(amount) ? undefined : a > b)
    }
    changes.set(key, a > b)
    if (first && /^(?:tokens?|tok)\/s$/i.test(first)) {
      rates.set(a, first)
      rates.set(b, first)
    }
  }
  if (!changes.size) return output
  // Keep an explicit token rate distinct from a count of API credentials.
  // Check the original quantity, so unrelated token counts stay untouched.
  if (rates.size)
    output = output.replace(
      /([+−-]?\d[\d,.]*)[ \t]*[个個]?(?:令牌|權杖|词元|詞元)\/秒/gu,
      (all, value: string) => {
        const label = rates.get(numeric(value))
        return label ? value + ' ' + label : all
      },
    )
  return output.replace(direction, (whole, before, start, verb, after, end, offset) => {
    let down = changes.get(numeric(start) + ':' + numeric(end))
    const unitA = before.slice(before.indexOf(start) + start.length)
    const unitB = output.slice(offset + whole.length, offset + whole.length + 16)
    const a = money(unitA)
    const b = money(unitB)
    if (a || b) {
      if (!a || !b || a.name !== b.name) return whole
      down = amounts.get(moneyKey(a.currency, start, a.unit, end, b.unit))
    } else if (/[万萬亿億]/u.test(unitA) || /^[ \t]*[万萬亿億]/u.test(unitB)) return whole
    const zhBefore = output
      .slice(Math.max(0, offset - 65), offset)
      .split(chineseClauseBoundary)
      .at(-1)!
    const zhAfter = output
      .slice(offset + whole.length, offset + whole.length + 65)
      .split(chineseClauseBoundary)[0]
    if (
      down === undefined ||
      down === descending.test(verb) ||
      /[名位第]/u.test(before) ||
      /^[ \t]*[名位]/u.test(unitB) ||
      chineseRanking.test(zhBefore) ||
      chineseRanking.test(before) ||
      chineseRanking.test(zhAfter)
    )
      return whole
    let corrected = down ? '下降' : '上升'
    if (verb.length === 1) corrected = down ? '降' : '升'
    else if (down && verb === '增加') corrected = traditional ? '減少' : '减少'
    return before + corrected + after
  })
}
