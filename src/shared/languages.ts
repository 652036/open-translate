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

type SharedScript = 'latin' | 'cyrillic' | 'arabic' | 'devanagari'

const SHARED_SCRIPTS: ReadonlySet<ScriptFamily> = new Set<SharedScript>([
  'latin',
  'cyrillic',
  'arabic',
  'devanagari',
])

function isSharedScript(script: ScriptFamily): script is SharedScript {
  return SHARED_SCRIPTS.has(script)
}

type CharRule = readonly [pattern: RegExp, langs: readonly Lang[], weight: number]

const SHARED_CHAR_RULES: Record<SharedScript, readonly CharRule[]> = {
  latin: [
    [/[\u1EA0-\u1EF9]|[ơư]/i, ['vi'], 3],
    [/đ/i, ['vi', 'hr'], 2.5],
    [/ß/, ['de'], 2.5],
    [/[¿¡]/, ['es', 'gl'], 2.5],
    [/ñ/i, ['es', 'gl', 'eu'], 2],
    [/œ/i, ['fr'], 2.5],
    [/ç/i, ['fr', 'pt', 'tr', 'ca', 'az'], 1.5],
    [/[ãõ]/i, ['pt', 'et', 'vi'], 1.5],
    [/ł/i, ['pl'], 2.5],
    [/[řěů]/i, ['cs'], 2.5],
    [/[ľĺŕ]/i, ['sk'], 2.5],
    [/[őű]/i, ['hu'], 2.5],
    [/[șț]/i, ['ro'], 2.5],
    [/[ğışİ]/, ['tr', 'az'], 2.5],
    [/ə/i, ['az'], 2.5],
    [/[þð]/i, ['is'], 2.5],
    [/ø/i, ['no', 'da'], 2.5],
    [/ė/i, ['lt'], 2.5],
    [/[ģķļņ]/i, ['lv'], 2.5],
  ],
  cyrillic: [
    [/[їєґ]/i, ['uk'], 3],
    [/і/i, ['uk', 'kk'], 2.5],
    [/[әғқңұһ]/i, ['kk'], 3],
    [/[өү]/i, ['mn', 'kk'], 2.5],
    [/[ђјљњћџ]/i, ['sr'], 3],
    [/[ыэё]/i, ['ru', 'mn', 'kk'], 2],
  ],
  arabic: [
    [/[ٹڈڑںےھہۂ]/, ['ur'], 3],
    [/[پچژگ]/, ['fa', 'ur'], 2.5],
    [/[یک]/, ['fa', 'ur'], 2],
    [/[ةيك]/, ['ar'], 2.5],
    [/[ىأإ]/, ['ar'], 1.5],
  ],
  devanagari: [[/ळ/, ['mr'], 3]],
}

const RAW_STOPWORDS: Record<SharedScript, Partial<Record<Lang, string>>> = {
  latin: {
    en: "the and that have for not with you this but his from they we she will would there their what about which when make can like time just know take into year your some could them other than then now look only come its over think also back after use how our work well way even new want because any these give most are was were been being has had does did should must might is to of in on at it an be by as if or our your these those without within using thank thanks please hello isn't don't doesn't didn't won't can't it's that's there's we're they're you're",
    fr: "le la les de des du un une et est en que qui dans pour pas sur au aux avec ce cette ces il elle ils elles nous vous je tu mais ou où ne plus par tout tous toute toutes fait faire être avoir sont ont été comme très aussi bien sans sous entre après avant chez dont donc car puis quand même leur leurs notre votre mon ton son c'est qu'il qu'elle d'un d'une l'on n'est merci beaucoup bonjour voici voilà",
    es: 'el la los las de del un una unos unas en que es por para con no se su sus al lo como más pero si sí este esta estos estas ese esa eso todo todos toda todas muy también sin sobre entre cuando donde dónde porque qué quién cual cuál son está están fue ser estar hay tiene tienen hacer puede pueden desde hasta hacia aquí allí ahora siempre nunca hola gracias',
    de: 'der die das und in zu den von mit ist auf für nicht ein eine einem einen einer eines des dem sich auch als an es werden wird wurde sind war waren sein haben hat hatte nach bei oder aber wie über noch nur durch man aus wenn weil dass schon sehr mehr hier dort wir ihr sie ich du er mein dein sein unser dieser diese dieses alle alles kann können muss müssen bitte danke hallo',
    pt: 'os as de do da dos das um uma uns umas em no na nos nas que por para com não se seu sua seus suas ao aos às como mais mas ou este esta estes estas esse essa isso tudo todos todas muito também sem sobre entre quando onde porque são está estão foi ser estar tem têm fazer pode podem desde até aqui agora sempre olá obrigado obrigada',
    it: 'il lo la gli le di del della dei delle un uno una ed in che per con non si su al alla ai alle da dal dalla come più ma se questo questa questi queste quello quella tutto tutti tutte molto anche senza tra fra quando dove perché sono siamo siete essere avere ha hanno fare può possono qui ora sempre ciao grazie',
    vi: 'và của là có không trong được cho với một những các này đó để khi từ về như nhưng hoặc nếu thì mà đã đang sẽ rất nhiều cũng chỉ lại còn hay tại trên dưới sau trước người việc làm đi đến ra vào lên xuống tôi bạn chúng họ anh chị cảm ơn xin chào',
    nl: 'de het een en van in is op te dat die voor met niet zijn aan er om maar ook als bij naar uit nog wel kan kunnen heeft hebben was waren wordt worden deze dit alle veel meer zeer omdat wanneer waar zonder tussen onder boven wij jullie zij ik jij hij bedankt hallo',
    pl: 'na do nie że to się jak ale od za po przez dla czy oraz jest są był była było byli być ma mają ten ta te tego tej tym który która które bardzo też również tylko już jeszcze gdy kiedy gdzie ponieważ bez pod nad między dziękuję cześć',
    tr: 've bir bu da de için ile ne mi mı mu mü ama fakat veya ya daha çok en gibi kadar olarak olan var yok değil ben sen biz siz onlar şu bunlar her tüm bütün nasıl neden nerede zaman sonra önce arasında içinde üzerinde teşekkür merhaba',
    id: 'yang dan di ke dari ini itu untuk dengan tidak pada adalah dalam akan oleh juga atau karena tetapi tapi sebagai bisa dapat ada sudah belum sangat lebih semua banyak hanya masih lagi jika kalau ketika saat saya kamu kita kami mereka terima kasih halo',
    ms: 'yang dan di ke dari ini itu untuk dengan tidak pada adalah dalam akan oleh juga atau kerana tetapi sebagai boleh dapat ada sudah belum sangat lebih semua banyak hanya masih lagi jika apabila ketika saya awak kita kami mereka terima kasih',
    sv: 'och att det som en på är av för med till den har de inte om ett men var jag vi du ni kan ska skulle från vid efter över under mellan också bara mycket mer alla detta dessa eftersom när hur tack hej',
    no: 'og det på som er en til han av for med at var de ikke den har jeg om et men så seg hun hadde fra vi du kan vil skal også bare mye mer alle dette disse fordi når hvor takk hei',
    da: 'og at det er på en til af for med som ikke den har de et men var jeg vi du kan vil skal fra ved efter over under mellem også kun meget mere alle dette disse fordi når hvor tak hej',
    fi: 'ja on ei että se oli ovat hän minä sinä me te he mutta tai kun jos niin kuin myös vain hyvin paljon kaikki tämä tuo nämä nuo joka mikä missä miksi miten kanssa ilman jälkeen ennen kiitos hei',
    cs: 'se na je že do to ale pro za po jak jako od by aby jsou byl byla bylo byli být má mají tento tato toto tyto který která které velmi také jen pouze už ještě když kde protože bez pod nad mezi děkuji ahoj',
    ro: 'și în de la cu pe un nu să că este sunt din pentru mai dar sau ca care ce acest această aceste acești tot toți toate foarte doar numai deja încă când unde deoarece fără sub între mulțumesc salut',
    hu: 'az és nem hogy is egy meg van volt ez azt de vagy ha mint már még csak nagyon sok minden amely aki ami ahol amikor mert nélkül alatt felett között köszönöm szia',
    ca: 'el la els les de del dels un una uns unes en que és per amb no es al als com més però si aquest aquesta aquests aquestes tot tots totes molt també sense sobre entre quan on perquè són està estan gràcies hola',
    sk: 'sa na je že do to ale pre za po ako od by aby sú bol bola bolo boli byť má majú tento táto toto tieto ktorý ktorá ktoré veľmi tiež len iba už ešte keď kde pretože bez pod nad medzi ďakujem',
    sl: 'in na je da se za ki ne so od do po pa ali kot tudi zelo samo že še ko kje ker brez pod nad med ta to ti te kateri katera katero hvala',
    et: 'ja on ei et see oli nad ma sa ta me te aga või kui ka ainult väga palju kõik mis kes kus miks kuidas ilma pärast enne aitäh tere',
    lv: 'un ir nav ka par uz ar no pie bet vai ja kā arī tikai ļoti daudz visi šis šī tas tā kurš kura kur kad jo bez zem virs starp paldies',
    lt: 'ir kad su iš už apie bet ar jei kaip taip ne yra buvo bus tik labai daug visi šis ši tas ta kuris kuri kur kada nes be po virš tarp ačiū',
    hr: 'da je se na za sa od ne su kao ali ili što koji koja koje ovaj ova ovo ovi bio bila bilo biti ima nema već samo još također kroz prema hvala',
    sw: 'na ya wa la za kwa katika ni si hili hii huyu hawa lakini au kama pia sana tu bado tayari wakati ambapo sababu bila chini juu kati asante',
    fil: 'ang ng sa na at ay mga ito iyon para kung pero hindi din rin lang lamang masyado lahat marami dahil kapag saan paano bakit salamat',
    is: 'og að er sem til við með fyrir um ekki en eða ef þetta sá sú það allir mjög bara líka þegar hvar vegna án undir yfir milli takk',
    af: 'die en van in is op te dat wat vir met nie om maar ook as by na uit nog kan het was word hierdie daardie alle baie meer omdat wanneer waar sonder tussen dankie',
    az: 'və bir bu da də üçün ilə nə amma lakin daha çox ən kimi qədər olan var yox deyil mən sən biz siz onlar hər bütün necə niyə harada sonra əvvəl təşəkkür',
    uz: "va bir bu ham uchun bilan nima lekin ammo yoki yanada juda eng kabi qadar bor yo'q emas men sen biz siz ular har barcha qanday nega qayerda keyin oldin rahmat",
    eu: 'eta da ez dira dut dugu zen ziren hau hori hura baina edo ere bakarrik oso asko guztiak zer nor non noiz nola zergatik gabe artean eskerrik',
    gl: 'os as de do da dos das un unha uns unhas en no na nos nas que por para con non se ao aos como máis pero ou este esta todo todos moi tamén sen sobre entre cando onde porque son está están grazas',
  },
  cyrillic: {
    ru: 'и в не на я что с по это как но из к у за от для же бы все его она они мы вы так уже или если при до без чтобы только также более очень был было были быть есть нет',
    uk: 'і та що не в на з до за це як але від для про або чи якщо щоб також вже ще дуже бути є немає його її їх ми ви вони він вона цей ця ці який яка яке дякую',
    bg: 'и в на да е се за с от не че са по като но или при след преди към до без затова само още много този тази това тези който която което които беше бяха бъде има няма',
    sr: 'и у да је се на за са од не су као али или што који која које којима овај ова ово ови био била било бити има нема већ само још такође кроз према',
    mn: 'нь ба болон энэ тэр юм бол гэж гэдэг мөн байгаа байна байсан болох тулд дээр дотор өмнө дараа их маш бүх олон хэл улс улсын',
    kk: 'және мен бен пен бұл ол бір үшін туралы бірақ немесе егер болып болды болады бар жоқ емес осы сол өте көп барлық тілі тілінде',
  },
  arabic: {
    ar: 'في من على إلى عن مع هذا هذه ذلك تلك التي الذي الذين هو هي هم أن إن لا ما لم لن قد كان كانت يكون بين كل بعد قبل أو ثم لكن كما حيث يجب يمكن',
    fa: 'در به از که این آن را با برای است بود شد شود می‌شود می یک هم اما یا تا بر پس اگر خود همه بیش نیز بسیار نیست دارد دارند کرد کند',
    ur: 'کے کی کا کو میں سے پر ہے ہیں تھا تھی تھے اور یہ وہ اس ان ایک نے بھی نہیں کہ جو تو تک لیے ساتھ بعد پہلے بہت سب ہو گیا گئی رہا رہی',
  },
  devanagari: {
    hi: 'है हैं था थी थे नहीं और लेकिन परंतु या कि तो भी में का की के को से पर तक लिए साथ द्वारा यह वह ये वे इस उस इन उन एक हम आप कर करना करते किया होता होती होते सकता सकते सकती गया गई गए रहा रही रहे बहुत सभी अपने अपनी हिन्दी हिंदी',
    ne: 'छ छन् छैन छैनन् थियो थिए थिएन हो हुन् होइन हुन्छ गर्छ गर्छन् गरेको गर्न र तर वा भने पनि मा को का की लाई बाट द्वारा संग सँग यो त्यो यी ती नेपाल नेपालको नेपाली हामी तपाईं उनी सबै धेरै जुन कुनै एउटा छु छौ छौं',
    mr: 'आहे आहेत होते होता होती नाही आणि पण किंवा मध्ये साठी पासून पर्यंत येथे तेथे असे असून करून केले झाले ही हा हे त्या त्यांनी या यांनी मराठी महाराष्ट्राची',
  },
}

const STOPWORDS: Record<SharedScript, ReadonlyArray<readonly [Lang, ReadonlySet<string>]>> = {
  latin: Object.entries(RAW_STOPWORDS.latin).map(([lang, list]) => [
    lang as Lang,
    new Set(list.split(' ')),
  ]),
  cyrillic: Object.entries(RAW_STOPWORDS.cyrillic).map(([lang, list]) => [
    lang as Lang,
    new Set(list.split(' ')),
  ]),
  arabic: Object.entries(RAW_STOPWORDS.arabic).map(([lang, list]) => [
    lang as Lang,
    new Set(list.split(' ')),
  ]),
  devanagari: Object.entries(RAW_STOPWORDS.devanagari).map(([lang, list]) => [
    lang as Lang,
    new Set(list.split(' ')),
  ]),
}

const SHARED_WORD_PATTERNS: Record<SharedScript, RegExp> = {
  latin: /\p{Script=Latin}+(?:['’ʻ]\p{Script=Latin}+)*/gu,
  cyrillic: /\p{Script=Cyrillic}+/gu,
  arabic: /[\p{Script=Arabic}\p{M}]+/gu,
  devanagari: /(?:\p{Script=Devanagari}\p{M}*)+/gu,
}

type VerificationVerdict = 'match' | 'mismatch' | 'unknown'

function verifySharedScript(text: string, script: SharedScript, target: Lang): VerificationVerdict {
  const normalized = text.normalize('NFC')
  const scores = new Map<Lang, number>()
  const add = (lang: Lang, weight: number) => {
    scores.set(lang, (scores.get(lang) ?? 0) + weight)
  }

  for (const [pattern, langs, weight] of SHARED_CHAR_RULES[script]) {
    if (pattern.test(normalized)) {
      for (const lang of langs) add(lang, weight)
    }
  }

  const lowered = script === 'latin' || script === 'cyrillic' ? normalized.toLowerCase() : normalized
  const rawWords = lowered.match(SHARED_WORD_PATTERNS[script]) ?? []
  const words =
    script === 'arabic'
      ? rawWords.map((word) => word.replace(/[\u064B-\u065F\u0670\u0640]/g, ''))
      : rawWords

  for (const word of words) {
    for (const [lang, set] of STOPWORDS[script]) {
      if (set.has(word)) add(lang, 1)
    }
    if (script === 'devanagari' && word.length >= 4 && /(?:लाई|बाट|हरू|हरु)$/.test(word)) {
      add('ne', 1.5)
    }
  }

  const targetScore = scores.get(target) ?? 0
  let bestOtherScore = 0
  for (const [lang, score] of scores) {
    if (lang !== target && score > bestOtherScore) bestOtherScore = score
  }

  if (bestOtherScore >= 2 && bestOtherScore >= targetScore + 1.5) return 'mismatch'
  if (targetScore >= 2 && targetScore >= bestOtherScore + 1.5) return 'match'
  return 'unknown'
}

export type TargetTextOptions = {
  trustedHint?: boolean
}

export function isTargetText(text: string, target: Lang, hint?: string, options?: TargetTextOptions) {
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
  if (target === 'th' || target === 'he' || target === 'el') {
    return !!script && SINGLE_SCRIPT_LANG[script] === target
  }
  if (script && SINGLE_SCRIPT_LANG[script]) return false
  if (!page || page !== target) return false
  if (script && !isScriptCompatible(script, target)) return false
  const trustedHint = options?.trustedHint ?? true
  if (script && isSharedScript(script)) {
    const verdict = verifySharedScript(text, script, target)
    if (verdict === 'mismatch') return false
    if (verdict === 'match') return true
    return trustedHint
  }
  return trustedHint
}
