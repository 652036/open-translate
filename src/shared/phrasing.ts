// Only combine clauses whose roles are explicit in the English source. Work
// with opaque keys throughout. No account, post, or product-specific vocabulary.
type Names = ReadonlySet<string>
type Reading = (key: string) => string
type Word = (cn: string, tw: string) => string
type Words = Record<string, string>

// X can represent blank lines either by one grouped marker or by a series
// of individual <br> elements. Never silently eat other masked content.
function lineGap(gap: string, read: Reading) {
  for (const [key] of gap.matchAll(/⟦\d+⟧/gu)) if (!gap.includes('\n') || read(key)) return
  return gap.replace(/^[ \t]+|[ \t]+$/g, '')
}

// In reports of repeated trials, move the actor, distributive and count
// together. Leave the complement intact for MT unless it is itself local.
function observation(text: string, names: Names, word: Word) {
  const trial =
    /^after (?:(separately|individually) )?(using|trying|testing|reviewing) (⟦\d+⟧) (?:and|&) (⟦\d+⟧) (?:(separately|individually|each) )?(?:for )?(a few|several|two|three|four|five|\d{1,3}) times( each| separately| individually)?,[ \t]+/i.exec(
      text,
    )
  const rest = text.slice(trial?.[0].length ?? 0)
  const report = /^(I|we) (find|found|noticed?|reali[sz]ed?|think|thought) (?:that )?/i.exec(rest)
  if (!report) return
  const actor = report[1].toLowerCase() === 'we' ? word('我们', '我們') : '我'
  const verb = report[2].toLowerCase()
  const say =
    verb === 'thought'
      ? word('原以为', '原以為')
      : verb === 'think'
        ? word('觉得', '覺得')
        : verb.startsWith('notice')
          ? '注意到'
          : verb.startsWith('reali')
            ? word('意识到', '意識到')
            : word('发现', '發現')
  const body = rest.slice(report[0].length)
  if (!trial) return { prefix: actor + say, body }
  const [, before, action, a, b, middle, amount, after] = trial
  if (!names.has(a) || !names.has(b) || !(before || middle || after)) return
  const counts: Words = {
    'a few': word('几', '幾'),
    several: word('几', '幾'),
    two: word('两', '兩'),
    three: '三',
    four: '四',
    five: '五',
  }
  const times = (counts[amount.toLowerCase()] ?? amount) + '次'
  const actions: Words = {
    using: '用',
    trying: word('试用', '試用'),
    testing: word('测试', '測試'),
    reviewing: word('评测', '評測'),
  }
  const prefix =
    actor +
    word('分别', '分別') +
    actions[action.toLowerCase()] +
    '了' +
    times +
    ' ' +
    a +
    ' 和 ' +
    b +
    '，' +
    say
  return { prefix, body, trial: true }
}

// A name after a complete question can be a vocative. Never reinterpret
// "Isn't NAME odd?" or "Isn't it odd that ..." as addressing NAME.
function addressedQuestion(text: string, names: Names, read: Reading, word: Word) {
  const match =
    /(^|[!?.…])((?:[ \t\r\n]|⟦\d+⟧)*)(is(?:n['’]t (?:it|that|this)| (?:it|that|this) not)|is (?:it|that|this)) (really )?(?:(a bit|a little|so|that) )?(weird|odd|strange|surprising|ironic)(,?)[ \t]+(⟦\d+⟧)\?$/i.exec(
      text,
    )
  if (!match) return
  const [, boundary, gap, verb, really, degree, adjective, comma, who] = match
  const negative = /n['’]t|not/i.test(verb)
  if (!names.has(who) || (!negative && !comma) || !/[A-Z][a-z]/.test(read(who))) return
  const meanings: Words = {
    weird: '奇怪',
    odd: '奇怪',
    strange: '奇怪',
    surprising: '意外',
    ironic: word('讽刺', '諷刺'),
  }
  const scale = /^(so|that)$/i.test(degree)
    ? word('有那么', '有那麼')
    : degree || negative
      ? word('有点', '有點')
      : ''
  const line = lineGap(gap, read)
  if (line === undefined) return
  const question =
    line +
    who +
    (negative ? word('不觉得这', '不覺得這') : word('，你觉得这', '，你覺得這')) +
    (really ? '真的' : '') +
    scale +
    meanings[adjective.toLowerCase()] +
    word('吗？', '嗎？')
  return { body: text.slice(0, match.index + boundary.length), question }
}

const pair = /^["“「]?(⟦\d+⟧)[ \t]+(?:vs\.?|versus)[ \t]+(⟦\d+⟧)["”」]?/i

// In free prose, change only a residual English "vs" whose two neighbours
// match a pair in the source. Never rewrite a name, or a translated phrase
// such as "the difference between ... and ...".
export function localizeVersus(source: string, output: string, names: Names, tw: boolean) {
  if (!/\b(?:vs|versus)\b/i.test(output) || !/\p{Script=Han}/u.test(output)) return output
  const pairs = new Set<string>()
  for (const [, a, b] of source.matchAll(/(⟦\d+⟧)[ \t]+(?:vs\.?|versus)[ \t]+(⟦\d+⟧)/gi)) {
    if (names.has(a) && names.has(b)) pairs.add(a + b)
  }
  return output.replace(/(⟦\d+⟧)[ \t]*(?:vs\.?|versus)[ \t]*(⟦\d+⟧)/gi, (original, a, b) =>
    pairs.has(a + b) ? a + (tw ? ' 對 ' : ' 对 ') + b : original,
  )
}

const join =
  /^([.,;:—…]*)((?:[ \t\r\n]|⟦\d+⟧)*)(?:(but|rather|instead),?[ \t]+)?(?:(it(?:['’]s| is| was)|that(?:['’]s| is| was)|this (?:is|was))[ \t]+)?/i

function matchup(text: string, names: Names, read: Reading, trial: boolean, tw: boolean) {
  const negation =
    /^(?:(?:it|this|that)(?:['’]s| is| was) (?:not|no longer)|(?:it|this|that) (?:is|was)n['’]t|not) /i.exec(
      text,
    )
  const left = pair.exec(text.slice(negation?.[0].length ?? 0))
  if (!left || !names.has(left[1]) || !names.has(left[2])) return
  const rest = text.slice((negation?.[0].length ?? 0) + left[0].length)
  const versus = (m: RegExpExecArray) => m[1] + (tw ? ' 對 ' : ' 对 ') + m[2]
  if (!negation)
    return /^[.]?$/.test(rest) && !/^["“「]/.test(left[0]) ? versus(left) + (rest && '。') : undefined
  const seam = join.exec(rest)!
  const [, punctuation, gap, link, repeated] = seam
  const line = lineGap(gap, read)
  if (line === undefined || (!link && !repeated) || (!link && !punctuation && !line)) return
  if (repeated && !/^not /i.test(negation[0]) && /\bwas/i.test(negation[0]) !== /\bwas/i.test(repeated))
    return
  const tail = rest.slice(seam[0].length)
  const right = pair.exec(tail)
  if (!right || !names.has(right[1]) || !names.has(right[2])) return
  const end = tail.slice(right[0].length)
  if (!/^(?:\.{1,3}|…|!)?$/.test(end)) return
  const quote = (m: RegExpExecArray) => (tw ? '「' : '“') + versus(m) + (tw ? '」' : '”')
  const shift = /no longer/i.test(negation[0]) || (trial && !/\bwas/i.test(negation[0]))
  const topic = shift
    ? tw
      ? '現在的競爭已經不是'
      : '现在的竞争已经不是'
    : tw
      ? '這場較量不是'
      : '这场较量不是'
  return topic + quote(left) + '，' + line + '而是' + quote(right) + (end === '!' ? '！' : '。')
}

// Keep the lead-in ("we found that ..."), head noun, tense and both
// complements in a single request. A period and a "but" alone aren't evidence
// of the same subject. Require parallel predicates or two explicit comparisons.
const subject = String.raw`(it|this|that|(?:the|our|my|your|their)(?: [a-z][a-z-]{0,28}){1,5}?)`
const predicate = '(a matter of |about |whether |that |how |what |when |where |why )?'
const negativeHead = new RegExp(
  String.raw`(^|\bthat )${subject}((?: is| was|['’]s) not| (?:is|was)n['’]t) ${predicate}`,
  'i',
)
const positiveHead = new RegExp(
  String.raw`\.((?:[ \t\r\n]|⟦\d+⟧)*)(?:but,? )?${subject}( is| was|['’]s) ${predicate}`,
  'i',
)

function contrast(text: string, names: Names, read: Reading) {
  const first = negativeHead.exec(text)
  if (!first) return
  const [, that, head, verb, label = ''] = first
  const intro = text.slice(0, first.index + that.length)
  if (/[\r\n"“”!?]|\b(?:if|unless)\b/i.test(intro)) return
  const rest = text.slice(first.index + first[0].length)
  const split = positiveHead.exec(rest)
  if (!split) return
  const [, gap = '', repeat, copula, relation = ''] = split
  if (label.toLowerCase() !== relation.toLowerCase()) return
  if (head.toLowerCase() !== repeat.toLowerCase() && repeat.toLowerCase() !== 'it') return
  const past = /was/i.test(verb)
  if (past !== /was/i.test(copula)) return
  const left = rest.slice(0, split.index)
  const right = rest.slice(split.index + split[0].length)
  if (!left || !right || /^(?:just|only|merely|necessarily|always) /i.test(left)) return
  if (
    /[.!?](?:\s|\.)|["“”\r\n]/.test(left.replace(/\bvs\./gi, 'vs')) ||
    /[!?]$/.test(right) ||
    /^not /i.test(right)
  )
    return
  const versus = /\b(?:vs|versus)\b/i
  if (!label) {
    const content = left + ' ' + right
    if (
      !versus.test(left) ||
      !versus.test(right) ||
      /\b(?:if|unless|assuming|until|except)\b/i.test(content)
    )
      return
    for (const [key] of content.matchAll(/⟦\d+⟧/gu)) if (!names.has(key)) return
  }
  const line = lineGap(gap, read)
  if (line === undefined) return

  const question =
    /^(?:it|this|that)$/i.test(head) &&
    (/^whether /i.test(label) ||
      (/^(?:a matter of|about) /i.test(label) && /^whether /i.test(left) && /^whether /i.test(right)))
  const topic = question ? (intro ? 'the question' : 'The question') : head
  const shared = question && !/^whether /i.test(label) ? '' : label
  return {
    body:
      intro +
      topic +
      (past ? ' was not ' : ' is not ') +
      shared +
      left +
      ', ' +
      line +
      'but ' +
      shared +
      right,
    line,
  }
}
// Only the joined source boundary authorizes a matching Chinese connector.
// Leave an unrelated "but" or a provider's freely reordered wording alone.
export function connectChinese(translated: string, line: string) {
  const markers = line.match(/⟦\d+⟧/gu)
  const boundary = markers
    ? new RegExp(markers.join(String.raw`\s*`), 'u').exec(translated)
    : /(?:\r?\n)+/.exec(translated)
  if (!boundary) return translated
  const left = translated.slice(0, boundary.index).trimEnd()
  const right = translated.slice(boundary.index + boundary[0].length).trimStart()
  const relation = left.match(/(?:不在[于於]|不是|并非|並非)/)?.[0]
  if (!relation || !/[，,]$/.test(left)) return translated
  const connective = relation.startsWith('不在') ? '而' + relation.slice(1) : '而是'
  const pattern = relation.startsWith('不在')
    ? /^(?:而(?:是|在[于於])|(?:但是|但(?!是|凡|愿|願))(?:[，,][ \t]*)?)(?:在[于於])?/
    : /^(?:而(?:是|在[于於])|(?:但是|但(?!是|凡|愿|願))(?:[，,][ \t]*)?)/
  const joined = right.replace(pattern, connective)
  return left + line + joined
}

export function chineseClauses(input: string, names: Names, read: Reading, traditional: boolean) {
  if (input.length > 3200 || !/\b(?:vs|versus|not|isn|wasn|is)\b/i.test(input)) return
  const word: Word = (cn, tw) => (traditional ? tw : cn)
  let text = input.trim()
  const start = input.slice(0, input.length - input.trimStart().length)
  const end = input.slice(input.trimEnd().length)
  let tags = ''
  for (;;) {
    const last = /[ \t]+(⟦\d+⟧)$/u.exec(text)
    if (!last || !/^[@#]/.test(read(last[1]))) break
    tags = last[0] + tags
    text = text.slice(0, last.index)
  }
  const address = addressedQuestion(text, names, read, word)
  if (address) text = address.body
  const report = observation(text, names, word)
  const comparison = matchup(report?.body ?? text, names, read, !!report?.trial, traditional)
  const joined = comparison ? undefined : contrast(text, names, read)
  if (!comparison && !address && !joined) return
  return {
    prefix: start + (comparison ? (report?.prefix ?? '') + comparison : ''),
    body: comparison ? '' : (joined?.body ?? text),
    suffix: (address?.question ?? '') + tags + end,
    line: joined?.line,
  }
}
