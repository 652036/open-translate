export const languages = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  ru: 'Русский',
  pt: 'Português',
  it: 'Italiano',
  ar: 'العربية',
  vi: 'Tiếng Việt',
  th: 'ไทย',
  id: 'Bahasa Indonesia',
  ms: 'Bahasa Melayu',
  hi: 'हिन्दी',
  tr: 'Türkçe',
  nl: 'Nederlands',
  pl: 'Polski',
  uk: 'Українська',
  fa: 'فارسی',
  he: 'עברית',
  el: 'Ελληνικά',
  sv: 'Svenska',
  no: 'Norsk',
  da: 'Dansk',
  fi: 'Suomi',
  cs: 'Čeština',
  ro: 'Română',
  hu: 'Magyar',
  bg: 'Български',
  ca: 'Català',
  sk: 'Slovenčina',
  sl: 'Slovenščina',
  et: 'Eesti',
  lv: 'Latviešu',
  lt: 'Lietuvių',
  hr: 'Hrvatski',
  sr: 'Српски',
  bn: 'বাংলা',
  ta: 'தமிழ்',
  te: 'తెలుగు',
  ur: 'اردو',
  ne: 'नेपाली',
  sw: 'Kiswahili',
  fil: 'Filipino',
  km: 'ខ្មែរ',
  my: 'မြန်မာ',
  mn: 'Монгол',
  ka: 'ქართული',
  is: 'Íslenska',
  af: 'Afrikaans',
  az: 'Azərbaycanca',
  uz: 'Oʻzbek',
  kk: 'Қазақша',
  ml: 'മലയാളം',
  mr: 'मराठी',
  eu: 'Euskara',
  gl: 'Galego',
} as const
export type Lang = keyof typeof languages
export type Source = Lang | 'auto'
export const langCodes = Object.keys(languages) as Lang[]

export function languageName(id: Source, locale: 'zh' | 'en') {
  if (id === 'auto') return locale === 'zh' ? '自动检测' : 'Detect language'
  if (id === 'zh-CN') return locale === 'zh' ? '简体中文' : 'Chinese (Simplified)'
  if (id === 'zh-TW') return locale === 'zh' ? '繁体中文' : 'Chinese (Traditional)'
  if (typeof Intl.DisplayNames !== 'function') return languages[id]
  const names = new Intl.DisplayNames([locale], { type: 'language' })
  return names.of(id) ?? languages[id]
}

export function normalizeLang(code?: string): Lang | undefined {
  const name = code?.trim().toLowerCase().replaceAll('_', '-') || ''
  if (/^zh(?:-|$)/.test(name)) return /^zh-(?:hant|tw|hk|mo)/.test(name) ? 'zh-TW' : 'zh-CN'
  const short = name.split('-')[0]
  if (short === 'iw') return 'he'
  if (short === 'nb' || short === 'nn') return 'no'
  if (short === 'tl') return 'fil'
  return Object.hasOwn(languages, short) ? (short as Lang) : undefined
}

type ScriptFamily =
  | 'kana'
  | 'hangul'
  | 'han'
  | 'cyrillic'
  | 'arabic'
  | 'devanagari'
  | 'thai'
  | 'hebrew'
  | 'greek'
  | 'latin'

type ScriptProfile = Record<ScriptFamily, number> & { total: number }

const SCRIPT_PATTERNS: Record<ScriptFamily, RegExp> = {
  kana: /(?=\p{L})(?:\p{Script=Hiragana}|\p{Script=Katakana}|ー)/gu,
  hangul: /(?=\p{L})\p{Script=Hangul}/gu,
  han: /(?=\p{L})\p{Script=Han}/gu,
  cyrillic: /(?:(?=\p{L})\p{Script=Cyrillic}\p{M}*)+/gu,
  arabic: /(?:(?=\p{L})\p{Script=Arabic}\p{M}*)+/gu,
  devanagari: /(?:(?=\p{L})\p{Script=Devanagari}\p{M}*)+/gu,
  thai: /(?=\p{L})\p{Script=Thai}/gu,
  hebrew: /(?:(?=\p{L})\p{Script=Hebrew}\p{M}*)+/gu,
  greek: /(?:(?=\p{L})\p{Script=Greek}\p{M}*)+/gu,
  latin: /(?:(?=\p{L})\p{Script=Latin}\p{M}*)+/gu,
}

const OTHER_SCRIPT_PATTERN =
  /(?:(?=\p{L})(?!\p{Script=Hiragana}|\p{Script=Katakana}|ー|\p{Script=Hangul}|\p{Script=Han}|\p{Script=Cyrillic}|\p{Script=Arabic}|\p{Script=Devanagari}|\p{Script=Thai}|\p{Script=Hebrew}|\p{Script=Greek}|\p{Script=Latin})\p{L}\p{M}*)+/gu

const SCRIPT_LANGS: Record<ScriptFamily, ReadonlySet<Lang>> = {
  kana: new Set<Lang>(['ja']),
  hangul: new Set<Lang>(['ko']),
  han: new Set<Lang>(['zh-CN', 'zh-TW', 'ja']),
  cyrillic: new Set<Lang>(['ru', 'uk', 'bg', 'sr', 'mn', 'kk']),
  arabic: new Set<Lang>(['ar', 'fa', 'ur']),
  devanagari: new Set<Lang>(['hi', 'ne', 'mr']),
  thai: new Set<Lang>(['th']),
  hebrew: new Set<Lang>(['he']),
  greek: new Set<Lang>(['el']),
  latin: new Set<Lang>([
    'en',
    'es',
    'fr',
    'de',
    'pt',
    'it',
    'vi',
    'id',
    'ms',
    'tr',
    'nl',
    'pl',
    'sv',
    'no',
    'da',
    'fi',
    'cs',
    'ro',
    'hu',
    'ca',
    'sk',
    'sl',
    'et',
    'lv',
    'lt',
    'hr',
    'sw',
    'fil',
    'is',
    'af',
    'az',
    'uz',
    'eu',
    'gl',
  ]),
}

const SINGLE_SCRIPT_LANG: Partial<Record<ScriptFamily, Lang>> = {
  kana: 'ja',
  hangul: 'ko',
  thai: 'th',
  hebrew: 'he',
  greek: 'el',
}

const MAJORITY_SCRIPTS: readonly ScriptFamily[] = [
  'cyrillic',
  'arabic',
  'devanagari',
  'thai',
  'hebrew',
  'greek',
  'latin',
]

function countUnits(text: string, pattern: RegExp) {
  return text.match(pattern)?.length ?? 0
}

function scriptProfile(text: string): ScriptProfile {
  const kana = countUnits(text, SCRIPT_PATTERNS.kana)
  const hangul = countUnits(text, SCRIPT_PATTERNS.hangul)
  const han = countUnits(text, SCRIPT_PATTERNS.han)
  const cyrillic = countUnits(text, SCRIPT_PATTERNS.cyrillic)
  const arabic = countUnits(text, SCRIPT_PATTERNS.arabic)
  const devanagari = countUnits(text, SCRIPT_PATTERNS.devanagari)
  const thai = countUnits(text, SCRIPT_PATTERNS.thai)
  const hebrew = countUnits(text, SCRIPT_PATTERNS.hebrew)
  const greek = countUnits(text, SCRIPT_PATTERNS.greek)
  const latin = countUnits(text, SCRIPT_PATTERNS.latin)
  const other = countUnits(text, OTHER_SCRIPT_PATTERN)
  return {
    kana,
    hangul,
    han,
    cyrillic,
    arabic,
    devanagari,
    thai,
    hebrew,
    greek,
    latin,
    total: kana + hangul + han + cyrillic + arabic + devanagari + thai + hebrew + greek + latin + other,
  }
}

function dominantScript(text: string): ScriptFamily | undefined {
  const counts = scriptProfile(text)
  const { kana, hangul, han, total } = counts
  if (total === 0) return undefined
  const ja = kana > 0 ? kana + han : 0
  if (ja > 0 && ja >= total - ja && ja >= hangul) return 'kana'
  if (hangul > 0 && hangul >= total - hangul && hangul >= han) return 'hangul'
  if (han > 0 && han >= total - han) return 'han'
  const hasCjk = kana + hangul + han > 0
  for (const family of MAJORITY_SCRIPTS) {
    const count = counts[family]
    if (hasCjk ? count >= (total - count) * 2 : count * 2 > total) return family
  }
  return undefined
}

function isScriptCompatible(script: ScriptFamily, lang: Lang) {
  return SCRIPT_LANGS[script].has(lang)
}

function scriptDefault(script: ScriptFamily | undefined, text: string): Lang | undefined {
  if (!script || script === 'latin') return undefined
  const single = SINGLE_SCRIPT_LANG[script]
  if (single) return single
  if (script === 'han') return 'zh-CN'
  if (script === 'cyrillic') return /[їієґ]/i.test(text) ? 'uk' : 'ru'
  if (script === 'arabic') return 'ar'
  if (script === 'devanagari') return 'hi'
  return undefined
}

// Strong script evidence still works for short phrases where statistical detection often fails.
export function scriptLang(text: string): Lang | undefined {
  return scriptDefault(dominantScript(text), text)
}

export async function identify(text: string, hint?: string): Promise<Lang> {
  const script = dominantScript(text)
  const fallback = normalizeLang(hint)
  const single = script ? SINGLE_SCRIPT_LANG[script] : undefined
  if (single) return single
  if (script === 'han' && (fallback === 'zh-TW' || fallback === 'ja')) return fallback
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n?.detectLanguage) {
      const { languages, isReliable } = await chrome.i18n.detectLanguage(text)
      const guessed = normalizeLang(languages[0]?.language)
      if (guessed && (isReliable || (!fallback && languages[0]?.percentage > 75))) return guessed
    }
  } catch {
    /* Optional browser API. */
  }
  if (fallback && (!script || isScriptCompatible(script, fallback))) return fallback
  return scriptDefault(script, text) ?? 'en'
}

// High-frequency unambiguous Han script markers (strictly disjoint; excludes merged chars
// such as 台/里/面/后/干/只/系/制/回/云/丰/几/划/准/征/范/繁).
const traditionalHan =
  /[這個們來時會為說國對學進過還從點關問題樣經機現開見讓給應該實際動業網絡電腦軟碼語譯簡體麼沒與無將當發髮後裡裏頭長門間東車馬風飛氣魚鳥龍華萬億兩幾號數據圖書畫寫讀聽視頻樂聲響話詞訊資檔頁連結鏈鍵盤標籤註冊錄儲設計訂評論謝請議講認識記許證試詩調談課誰諸諾謀謊謎謙謹變彎灣臺廣廠廳廢慶庫廟張彈歸彙總綠維綱線練組細終紹統繼續繪絕約級紀純紙紛納縱織繞縮績編緩緊縣義習聯職肅勝臉腳脫脈臟臨舉舊興節藝範葉藍藥蘇補裝製複規覺覽觀親觸買賣質貴費貼貸貿賀賦賞賠賴賺購賽贊贈贏趕趙趨躍轉輪輕較載輔輛輝輩輸輯辦辭農遠違適選遲遺邁邊邏達運陸陳險隨隱難雖雙雜離靈靜頂項順須預領頗額顏願類顧顯飯飲飾養館駕駛驗驚黨齊齒齡專導尋層屬岡島峽嶺師帳帶幫幣幹並僅傳傷傾優價儀備條係倫偽偉側偵傑傘兒軍淨減凍劇創劃劑劍勞勢務勵勸區醫協單衛卻壓厭參敘嘆嗎員啟啞喚喪噴嚴圍園圓團場塊堅報執壞壘處夢獎奪奮婦媽娛孫審寬寶寵爾塵歲異棄徵徹態懷懇惡惱愛憂憲憑慣懶戰戲擴掃揚換損擔擁擇擊擋擬擱擾擺攝攤攬敵斷晉曉暫術殺權楊極構檢樓樹橋欄歐歡歷殘毀畢濟測湯溝漢漲漸潔潛潤潰潑濁濃濕濫濱濾災熱營燈燒爺牆牽猶獨獄獵環產療監盧盡眾睜確礙礦禮種稱積穩窮競筆築籌糧紅綜罰羅艙討訪詳誤譜護讚]/
const simplifiedHan =
  /[这个们来时会为说国对学进过还从点关问题样经机现开见让给应该实际动业网络电脑软码语译简体么没与无将当发头长门间东车马风飞气鱼鸟龙华万亿两号数据图书画写读听视频乐声响话词讯资档页连结链键盘标签册录储设计订评论谢请议讲认识记许证试诗调谈课谁诸诺谋谎谜谦谨变弯湾广厂厅废庆库庙张弹归汇总绿维纲线练组细终绍统继续绘绝约级纪纯纸纷纳纵织绕缩绩编缓紧县义习联职肃胜脸脚脱脉脏临举旧兴节艺蓝药苏补装复规觉览观亲触买卖质贵费贴贷贸贺赋赏赔赖赚购赛赞赠赢赶赵趋跃转轮轻较载辅辆辉辈输辑办辞农远违适选迟遗迈边逻达运陆陈险随隐难虽双杂离灵静顶项顺须预领颇额颜愿类顾显饭饮饰养馆驾驶验惊党齐齿龄专导寻层属冈岛峡岭师帐带帮币仅传伤倾优价仪备条伦伪伟侧侦伞儿军净减冻剧创剂剑劳势务励劝区医协单卫却压厌参叙叹吗员启哑唤丧喷严围园圆团场块坚报执坏垒处梦奖夺奋妇妈娱孙审宽宝宠尔尘岁异弃彻态怀恳恶恼爱忧宪凭惯懒战戏扩扫扬换损担拥择击挡拟搁扰摆摄摊揽敌断晋晓暂术杀权杨极构检楼树桥栏欧欢历残毁毕济测汤沟汉涨渐洁潜润溃泼浊浓湿滥滨滤灾热营灯烧爷墙牵犹独狱猎环产疗监卢尽众睁确碍矿礼种称积稳穷竞笔筑筹粮红综罚罗舱讨访详误谱护]/

export function isTargetText(text: string, target: Lang, hint?: string) {
  const page = normalizeLang(hint)
  const script = dominantScript(text)
  if (target === 'zh-CN' || target === 'zh-TW') {
    if (script !== 'han' || page === 'ja') return false
    if (page?.startsWith('zh-') && page !== target) return false
    if (target === 'zh-TW') {
      if (simplifiedHan.test(text)) return false
      // With no explicit zh-TW page hint, only suppress a Traditional
      // translation when the text itself gives unambiguous evidence.
      return page === 'zh-TW' || traditionalHan.test(text)
    }
    if (traditionalHan.test(text)) return false
    return true
  }
  if (target === 'ja') return script === 'kana' || (page === 'ja' && script === 'han')
  if (target === 'ko') return script === 'hangul'
  return !!page && page === target && (!script || isScriptCompatible(script, target))
}

export function detectPageLanguageSync(
  htmlLang: string | undefined,
  sampleText: string,
): { lang: Lang | undefined; needsAsync: boolean } {
  const declared = normalizeLang(htmlLang)
  const trimmed = sampleText.trim()
  if (!trimmed) return { lang: declared, needsAsync: false }
  const script = dominantScript(trimmed)
  if (declared && (!script || isScriptCompatible(script, declared))) {
    return { lang: declared, needsAsync: false }
  }
  const single = script ? SINGLE_SCRIPT_LANG[script] : undefined
  if (single) return { lang: single, needsAsync: false }
  return { lang: undefined, needsAsync: true }
}

export async function detectPageLanguage(
  htmlLang: string | undefined,
  sampleText: string,
): Promise<Lang | undefined> {
  const sync = detectPageLanguageSync(htmlLang, sampleText)
  if (!sync.needsAsync) return sync.lang
  const trimmed = sampleText.trim()
  const script = dominantScript(trimmed)
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n?.detectLanguage) {
      const { languages, isReliable } = await chrome.i18n.detectLanguage(trimmed)
      const top = languages[0]
      const guessed = normalizeLang(top?.language)
      if (
        guessed &&
        (!script || isScriptCompatible(script, guessed)) &&
        (isReliable || (top?.percentage ?? 0) > 75)
      ) {
        return guessed
      }
    }
  } catch {
    /* Optional browser API. */
  }
  if (script === 'han') {
    return traditionalHan.test(trimmed) && !simplifiedHan.test(trimmed) ? 'zh-TW' : 'zh-CN'
  }
  return scriptDefault(script, trimmed)
}
