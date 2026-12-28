import type { Tokenizer } from './quality'

// A job or discipline can be "cooked" in the slang sense. A bare "it" needs
// stronger evidence. Never classify a whole timeline by its first post.
const career =
  /\b(?:engineering|programming|coding|(?:graphic |web |product )?design|translation|writing|journalism|(?:software |hardware |mechanical )?engineers?|(?:junior |senior |web |software )?(?:developers?|devs?)|designers?|translators?|programmers?|writers?|artists?)\b/i
const food =
  /\b(?:food|chicken|meat|steaks?|pasta|turkey|rice|eggs?|oven|stove|grill|bake[ds]?|dinner|lunch|recipe|sauce|raw|rare|medium|well[- ]done|eaten|kitchen|ingredients?|soup|pork|fish|roast(?:ed)?)\b/i
const question = /\b(is|are) ((?:[a-z]+ ){1,4}?)(?:(?:already|really|totally|actually) )?cooked\?/gi
const games =
  /\b(?:gameplay|playoffs?|rookie|buzzer|basketball|touchdown|goalkeeper|hattrick|striker|three-pointer|NBA|nerf(?:ed|s)?|buff(?:ed|s)?|patch notes|boss fight|ranked match)\b/i
const software =
  /\b(?:software|programming|coding|developer[s]?|codebase|hotfix|deployment|pull requests?|app updates?|release notes|open[- ]source|prod|rollback)\b/i
export function figurativeTopic(text: string) {
  for (const [, , subject] of text.matchAll(question))
    if (career.test(subject) && !food.test(subject)) return true
  return false
}

function idioms(input: string, token: Tokenizer, tw: boolean, hints?: string[]) {
  if (!/\bcook(?:ed)?\b/i.test(input)) return input
  if ((games.test(input) || software.test(input)) && !food.test(input)) {
    input = input.replace(/\blet (him|her|them|me) cook(?=[.!?…]|$)/gi, (_, who: string) => {
      const subject = (
        { him: '他', her: '她', them: tw ? '他們' : '他们', me: '我' } as Record<string, string>
      )[who.toLowerCase()]
      return token((tw ? '讓' : '让') + subject + (tw ? '好好發揮' : '好好发挥'))
    })
    if (games.test(input))
      input = input.replace(/\bis (?:the|this) game (?:really |already )?cooked\?/gi, () =>
        token(tw ? '這遊戲是不是要涼了？' : '这游戏是不是要凉了？'),
      )
  }
  const industry = tw ? '這行是不是要涼了？' : '这行是不是要凉了？'
  const reply = hints?.includes('figurative') || figurativeTopic(input)
  return input
    .replace(question, (all, verb: string, noun: string) => {
      if (!career.test(noun) || food.test(noun)) return all
      const label = noun.trim().toLowerCase()
      const fields: Record<string, string> = {
        engineering: '搞工程',
        programming: tw ? '寫程式' : '写代码',
        coding: tw ? '寫程式' : '写代码',
        design: tw ? '做設計' : '做设计',
        translation: tw ? '做翻譯' : '做翻译',
        writing: tw ? '寫作' : '写作',
      }
      if (Object.hasOwn(fields, label)) return token(fields[label] + industry)
      return (/^are$/i.test(verb) ? 'Do ' : 'Does ') + noun + 'still have a future?'
    })
    .replace(
      /\b(am I|are we|are you|are they) (?:really |so |totally )?cooked\?/gi,
      (all, subject: string, index: number, text: string) => {
        if (
          /they$/i.test(subject) &&
          (!reply || food.test(text.slice(Math.max(0, index - 140), index + 140)))
        )
          return all
        const who = /^am/i.test(subject)
          ? '我'
          : /we$/i.test(subject)
            ? tw
              ? '我們'
              : '我们'
            : /they$/i.test(subject)
              ? tw
                ? '他們'
                : '他们'
              : '你'
        return token(who + '是不是完了？')
      },
    )
    .replace(
      /\b(I(?:['’]m| am)|we(?:['’]re| are)|it(?:['’]s| is)) ((?:so|really|quite|totally|completely|absolutely|already) )?cooked([.!]?)(?=[ \t]*(?:$|[.!?,…⟦\n]|\p{Extended_Pictographic}))/giu,
      (all, actor: string, degree: string, end: string, index: number, text: string) => {
        const it = /^it/i.test(actor)
        if (it && (!reply || food.test(text.slice(Math.max(0, index - 140), index + 140)))) return all
        const who = it ? (tw ? '這下' : '这下') : /^we/i.test(actor) ? (tw ? '我們' : '我们') : '我'
        const tired =
          !it &&
          /\b(?:time (?:for bed|to sleep)|need (?:a nap|some sleep)|no sleep|exhausted|after (?:a|the|my) (?:workout|marathon))\b/i.test(
            text.slice(Math.max(0, index - 90), index + 90),
          )
        return token(
          who +
            (degree ? '真的' : '') +
            (tired ? (tw ? '累壞了' : '累坏了') : '完了') +
            (end === '.' ? '。' : end ? '！' : ''),
        )
      },
    )
}

// Turn compact headlines into unambiguous English for the selected service.
// Opaque tokens are for complete local labels or established compound terms.
export function clarifyPost(input: string, token: Tokenizer, tw: boolean, hints?: string[]) {
  let text = idioms(input, token, tw, hints).replace(
    /(^|\n)On paper:(?=[ \t]*(?:⟦\d+⟧)*\n(?:[-•] )?(?:[\w -]{1,32}: *)?[~≈Ø]?\d+(?:[.,]\d+)? *(?:%|(?:[kMGm]?(?:W|Hz|g|m|V|A|B|bps)|N[·⋅]?m|fps|ms|[°][CF])\b))/gi,
    (_, gap) => gap + token(tw ? '紙面參數：' : '纸面参数：'),
  )
  if (
    /\b(?:actuators?|torque|motors?|manufacturing|machining|gearbox|gears?|CAD|robotics?|optimizer|simulation[s]?|parameters?)\b/i.test(
      text,
    )
  ) {
    text = text
      .replace(
        /\bhill[- ]climb(?:ing)? (?:on )?(manufacturing|machining|performance|design|parameters|costs?|efficiency|numbers|simulations?)\b/gi,
        (all, what: string) =>
          (/climbing /i.test(all) ? 'iteratively optimizing ' : 'keep optimizing ') +
          (/^manufacturing$/i.test(what) ? 'the manufacturing process' : what),
      )
      .replace(
        /\b(a )?humanoid ([a-z]+) (actuator|motor|joint)s?\b/gi,
        (all, article: string, joint: string, part: string) =>
          (article ? (/^[aeiou]/i.test(joint) ? 'an ' : 'a ') : '') +
          joint +
          ' ' +
          part +
          (/s$/i.test(all) ? 's' : '') +
          ' for a humanoid robot',
      )
      .replace(
        /\b(?:the number of )?machining (?:ops|operations) (?=(?:went|goes|has gone) from \d)/gi,
        'the number of machining steps ',
      )
      .replace(/\bmachining ops\b/gi, 'machining operations')
      .replace(/\bgear backlash\b/gi, () => token(tw ? '齒輪側隙' : '齿轮侧隙'))
      .replace(
        /\bthe temperature (?=(?:rose|fell|went|dropped|increased|decreased) from \d)/gi,
        (original) =>
          /\bmotors?\b/i.test(text) && !/\b(?:weather|ambient|air|outside|room|climate)\b/i.test(text)
            ? token(tw ? '溫度' : '温度') + ' '
            : original,
      )
      .replace(
        /(^|[,;\n] *)(\d+(?:\.\d+)?) (N[·⋅]?m) peak(?=$|[,;\n]| ⟦)/g,
        (_, gap, n, u) => gap + token('峰值扭矩 ' + n + ' ' + u),
      )
      .replace(
        /(^|[,;\n] *)(\d+(?:\.\d+)?) (N[·⋅]?m\/kg)(?=$|[,;\n]| ⟦)/g,
        (_, gap, n, u) => gap + token('扭矩密度 ' + n + ' ' + u),
      )
      .replace(
        /\bonce the (layout|design|configuration|setup) was (?:right|ready|correct),? (?=I |we )/gi,
        'After finalizing the $1, ',
      )
  }
  if (
    software.test(text) &&
    !/\b(?:warehouse|shipping|shipments?|parcels?|orders?|freight|cargo|hardware|units?|packages?|containers?)\b/i.test(
      text,
    )
  )
    text = text
      .replace(
        /\bshipped (?=(?:in|within) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a few) (?:hours?|days?|weeks?|months?)\b)/gi,
        (whole: string, offset: number, source: string) => {
          const before = source.slice(Math.max(0, offset - 48), offset)
          if (
            /\b(?:was|were|been|be|got|get|gets|is|are)\s+(?:(?:just|already|finally|recently|actually|really|still|also|even|quickly|quietly|successfully|only|not|never)\s+){0,2}$/i.test(
              before,
            )
          )
            return 'released '
          if (
            /\b(?:I|we|they|he|she|you|who|teams?|developers?|devs?|engineers?|founders?|programmers?|maintainers?|builders?|creators?|authors?|contributors?|crew|company|startup|studio|folks|everyone)(?:['’](?:ve|d)|\s+(?:have|has|had))?\s+(?:(?:just|already|finally|recently|actually|really|still|also|even|quickly|quietly|successfully|only)\s+){0,2}$/i.test(
              before,
            )
          )
            return 'released the software '
          return whole
        },
      )
      .replace(/\b(app|site|server|service) (is|was) down(?=[.!,;]|$)/gi, '$1 $2 unavailable')
  if (
    /\b(?:prod|rollback|release|hotfix|deploy\w*|software|build|patch|AI|CAD|model|agent|layout)\b/i.test(
      text,
    )
  ) {
    text = text
      .replace(
        /\b(broke|breaks?|breaking) prod\b/gi,
        (_, verb: string) =>
          (
            ({
              broke: 'disrupted',
              break: 'disrupt',
              breaks: 'disrupts',
              breaking: 'disrupting',
            }) as Record<string, string>
          )[verb.toLowerCase()] + ' the production system',
      )
      .replace(/\bAI slop\b/gi, () => token(tw ? '粗製濫造的 AI 內容' : '粗制滥造的 AI 内容'))
      .replace(
        /^out of the box,? (?=(?:it|(?:the|this|that|my|our) \w+) (?:was|is|worked|works|has|had|did|does)\b)/i,
        'With the default settings, ',
      )
  }
  if (
    /\b(?:p(?:50|90|95|99) latency|inference time|training loss|validation loss|precision and recall|tokens?\/s)\b/i.test(
      text,
    ) ||
    (/\baccuracy\b/i.test(text) && /\bmodel['’]s loss\b/i.test(text))
  ) {
    text = text
      .replace(/\bthe model['’]s loss\b/gi, () => token(tw ? '模型的損失值' : '模型的损失值'))
      .replace(
        /\bthe model\b(?!['’]| [a-z]*\d| (?:number|name|size|card|year|id|weights|version)\b)/gi,
        () => token('模型'),
      )
  }
  if (/\b(?:game|playoffs?|rookie|comeback|buzzer|basketball|shot|points?|quarter|NBA)\b/i.test(text))
    text = text
      .replace(/\b(send|sends|sent|sending) it to OT\b/gi, '$1 the game into overtime')
      .replace(/\bfadeaway(?= at the buzzer| for the win)/gi, 'fadeaway jump shot')
  if (/\b(?:liftoff|orbit|rockets?|spacecraft|payload deployment|launch pad)\b/i.test(text))
    text = text
      .replace(/\bpayload deployment\b/gi, () => token(tw ? '有效載荷部署' : '有效载荷部署'))
      .replace(/\bnext launch\b/gi, () => token(tw ? '下次發射' : '下次发射'))
  return text
    .replace(/,? with mass production in mind(?=\.|!|$| ⟦)/gi, ', with mass production as the goal')
    .replace(
      /(^|\n)~(\d+(?:\.\d+)?)% (less|more) ([a-z]+(?: [a-z]+){0,3}) than (.{1,48}?) \(est\.?\)(?=$| ⟦|\n)/gi,
      (_, gap, n, direction, label, reference) =>
        gap +
        'Estimated ' +
        (/^motor heat$/i.test(label) ? 'heat generated by the motor' : label) +
        ' is about ' +
        n +
        '% ' +
        (/less/i.test(direction) ? 'lower' : 'higher') +
        ' than that of ' +
        reference,
    )
    .replace(/Ø\d+(?:\.\d+)? *[x×] *\d+(?:\.\d+)? *(?:mm|cm|in)\b/g, token)
    .replace(
      /(^|\n)here['’]s how it went( ?🧵)[:.]?(?=$|\n| ⟦)/gi,
      (_, gap, thread) => gap + token((tw ? '過程如下' : '过程如下') + thread + '：'),
    )
}

export function clarifyAssignment(
  text: string,
  names: ReadonlySet<string>,
  read: (key: string) => string,
) {
  return text.replace(
    /\b(I|we) got (⟦\d+⟧)(?: (and|&) (⟦\d+⟧))? to (?=(?:design|analy[sz]e|generate|write|review|summari[sz]e|build|test|debug|simulate|solve|implement|optimi[sz]e|translate)\b)/gi,
    (whole, who, a, and, b) => {
      const agent = (key: string) =>
        names.has(key) &&
        /(?:\b(?:Claude|ChatGPT|Gemini|Copilot|Codex|GPT|Grok)\b| \d+\.\d+)$/.test(read(key))
      if (!agent(a) || (b && !agent(b))) return whole
      return who + ' had ' + a + (b ? ' ' + and + ' ' + b : '') + ' '
    },
  )
}
