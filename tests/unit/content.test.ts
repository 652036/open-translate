import { describe, test, after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  installDOMFake,
  type FakeElement,
  type FakeHTMLInputElement,
  type FakeHTMLTextAreaElement,
} from './helpers/dom'
import { normalizeSettings } from '../../src/shared/settings'

const baseSettings = () => normalizeSettings({ target: 'zh-CN', source: 'en', mode: 'dual' }, 'en-US')

describe('content segments, render, input, and twitter', () => {
  let dom: ReturnType<typeof installDOMFake>
  let segmentsMod: typeof import('../../src/content/segments')
  let renderMod: typeof import('../../src/content/render')
  let inputMod: typeof import('../../src/content/input')
  let twitterMod: typeof import('../../src/content/twitter')

  before(async () => {
    dom = installDOMFake({ hostname: 'example.com', pathname: '/article' })
    segmentsMod = await import('../../src/content/segments')
    renderMod = await import('../../src/content/render')
    inputMod = await import('../../src/content/input')
    twitterMod = await import('../../src/content/twitter')
  })

  beforeEach(() => {
    dom.resetDocument()
    dom.location.hostname = 'example.com'
    dom.location.pathname = '/article'
    dom.location.origin = 'https://example.com'
    dom.location.href = 'https://example.com/article'
  })

  after(() => {
    dom.restore()
  })

  test('segments serializes inline markup, reconstructs richText safely, and discovers shadow DOM blocks', () => {
    assert.equal(segmentsMod.validSelector('div.content > p'), true)
    assert.equal(segmentsMod.validSelector('[unclosed'), false)

    const main = dom.document.createElement('main')
    const p = dom.document.createElement('p')
    const strong = dom.document.createElement('strong')
    strong.textContent = 'Important'
    const link = dom.document.createElement('a')
    link.setAttribute('href', 'https://docs.example/guide')
    link.textContent = 'guide'
    const code = dom.document.createElement('code')
    code.textContent = 'npm test'
    p.append('Read the ', strong, ' ', link, ' and run ', code, '.')
    main.append(p)

    // Shadow DOM host
    const shadowHostEl = dom.document.createElement('div')
    const shadow = shadowHostEl.attachShadow({ mode: 'open' })
    const shadowP = dom.document.createElement('p')
    shadowP.textContent = 'Inside shadow tree'
    shadow.append(shadowP)
    main.append(shadowHostEl)
    dom.document.body.append(main)

    const s = baseSettings()
    assert.equal(segmentsMod.region(s), 'main,[role=main]')
    assert.equal(
      segmentsMod.shadowHost(shadowP as unknown as Element),
      shadowHostEl as unknown as HTMLElement,
    )
    assert.equal(
      segmentsMod.composedClosest(shadowP as unknown as Element, 'main'),
      main as unknown as Element,
    )

    const observed: ShadowRoot[] = []
    const found = segmentsMod.discover(
      dom.document.body as unknown as HTMLElement,
      s,
      'main,[role=main]',
      undefined,
      (root) => observed.push(root),
    )
    assert.equal(observed.length, 1)
    assert.equal(found.length, 2)
    assert.equal(segmentsMod.originalText(found[0]), 'Read the Important guide and run npm test.')
    assert.equal(found[1].text, 'Inside shadow tree')

    // richText reconstructs links (filtering unsafe javascript: hrefs), strong, code, and br.
    const host = dom.document.createElement('span')
    segmentsMod.richText(host as unknown as HTMLElement, '阅读 ⟦0⟧重要⟦1⟧ ⟦2⟧指南⟦3⟧ 并运行 ⟦4⟧。⟦5⟧', [
      { type: 'open', tag: 'strong' },
      { type: 'close' },
      { type: 'open', tag: 'a', href: 'https://docs.example/guide' },
      { type: 'close' },
      { type: 'code', value: 'npm test' },
      { type: 'br' },
    ])
    assert.equal(host.querySelector('strong')?.textContent, '重要')
    const anchor = host.querySelector('a')
    assert.equal(anchor?.getAttribute('href'), 'https://docs.example/guide')
    assert.equal(anchor?.getAttribute('rel'), 'noopener noreferrer')
    assert.equal(host.querySelector('code')?.textContent, 'npm test')
    assert.ok(host.querySelector('br'))

    // Unsafe javascript: href is never assigned on reconstructed anchor.
    const unsafeHost = dom.document.createElement('span')
    segmentsMod.richText(unsafeHost as unknown as HTMLElement, '⟦0⟧click⟦1⟧', [
      { type: 'open', tag: 'a', href: 'javascript:alert(1)' },
      { type: 'close' },
    ])
    assert.equal(unsafeHost.querySelector('a')?.getAttribute('href'), null)

    // snapshot rejects hidden elements and preserves visible ones.
    assert.ok(segmentsMod.snapshot(found[0], s))
    dom.setComputedStyle(p, { display: 'none' })
    assert.equal(segmentsMod.snapshot(found[0], s), undefined)

    // isWebLabel identifies headings and buttons, not long paragraphs.
    const h2 = dom.document.createElement('h2')
    h2.textContent = 'Settings'
    main.append(h2)
    const headingSeg = segmentsMod.segments(h2 as unknown as HTMLElement, s, 'main,[role=main]')[0]
    assert.equal(segmentsMod.isWebLabel(headingSeg), true)
    assert.equal(segmentsMod.isWebLabel(found[0]), false)
  })

  test('originalText on snapshot strips inline markers and preserves code for selection context', async () => {
    const { selectionWindow, senseHints, sourceSentence } = await import('../../src/shared/senses')
    const s = baseSettings()

    const pCode = dom.document.createElement('p')
    const code = dom.document.createElement('code')
    code.textContent = 'renderSegment'
    pCode.append('Call ', code, ' now.')
    dom.document.body.append(pCode)
    const [codeSeg] = segmentsMod.segments(pCode as unknown as HTMLElement, s, '', undefined, {
      manual: true,
    })
    const codePlain = segmentsMod.originalText(segmentsMod.snapshot(codeSeg, s)!)
    assert.equal(codePlain, 'Call renderSegment now.')
    assert.equal(codePlain.indexOf('Call renderSegment now'), 0)

    const pVerb = dom.document.createElement('p')
    const em = dom.document.createElement('em')
    em.textContent = 'bank'
    pVerb.append('You can ', em, ' on it.')
    dom.document.body.append(pVerb)
    const [verbSeg] = segmentsMod.segments(pVerb as unknown as HTMLElement, s, '', undefined, {
      manual: true,
    })
    const verbPlain = segmentsMod.originalText(segmentsMod.snapshot(verbSeg, s)!)
    const pos = verbPlain.indexOf('bank')
    assert.deepEqual(senseHints('bank', selectionWindow(verbPlain, pos, pos + 4)), ['verb'])
    assert.deepEqual(sourceSentence(verbPlain, pos, pos + 4), { before: 'You can ', after: ' on it' })
  })

  test('renderSegment renders dual and translation-only modes with shadow styles and clean restore()', () => {
    const main = dom.document.createElement('main')
    const p = dom.document.createElement('p')
    const em = dom.document.createElement('em')
    em.textContent = 'hello'
    p.append('Say ', em, ' world')
    main.append(p)
    dom.document.body.append(main)

    const s = normalizeSettings({ target: 'zh-CN', source: 'en', mode: 'dual', style: 'blur' }, 'en-US')
    const [seg] = segmentsMod.segments(p as unknown as HTMLElement, s, 'main,[role=main]')
    assert.ok(seg)

    // Dual mode injects shadow host with blur tabIndex and adoptedStyleSheets.
    const dual = renderMod.renderSegment(seg, { text: '说 ⟦0⟧你好⟦1⟧ 世界' }, s)
    assert.ok(dual.host)
    assert.equal(dual.host!.dataset.openTranslate, 'translation')
    const shadow = dual.host!.shadowRoot!
    assert.equal(shadow.adoptedStyleSheets.length, 1)
    const textSpan = shadow.querySelector('.text') as unknown as FakeElement
    assert.equal(textSpan.tabIndex, 0)
    assert.equal(textSpan.querySelector('em')?.textContent, '你好')
    dual.restore()
    assert.equal(p.querySelector('[data-open-translate]'), null)

    // Translation-only mode conceals original nodes and restores them intact.
    const onlySettings = normalizeSettings({ target: 'zh-CN', source: 'en', mode: 'only' }, 'en-US')
    const original = p.firstChild!
    const only = renderMod.renderSegment(seg, { text: '说 ⟦0⟧你好⟦1⟧ 世界' }, onlySettings)
    assert.equal(em.getAttribute('data-ot-concealed'), 'true')
    assert.equal(original.parentNode, p)
    assert.equal(original.textContent, '')
    assert.equal(p.querySelector('[data-ot-wrapper="true"]'), null)
    only.restore()
    assert.equal(em.getAttribute('data-ot-concealed'), null)
    assert.equal(p.firstChild, original)
    assert.equal(p.querySelector('[data-ot-wrapper="true"]'), null)
    assert.equal(p.textContent, 'Say hello world')
  })

  test('renderSegment handles clamped parents via sibling placement, scoped light/Shadow DOM unclamping, and ref-counted restore', () => {
    const dualSettings = baseSettings()

    // 1. Line-clamped parent inside a block outer container -> sibling host with synced attributes
    const card = dom.document.createElement('div')
    dom.setComputedStyle(card, { display: 'block' })
    const title = dom.document.createElement('h3')
    title.textContent = 'Long clamped video title'
    title.setAttribute('aria-hidden', 'true')
    title.setAttribute('inert', '')
    dom.setComputedStyle(title, { display: '-webkit-box', webkitLineClamp: '2' })
    card.append(title)
    dom.document.body.append(card)

    const clampedSeg = {
      parent: title as unknown as HTMLElement,
      nodes: [title.firstChild as unknown as Node],
      text: 'Long clamped video title',
      hint: 'en',
      marks: [],
    }
    const sibling = renderMod.renderSegment(clampedSeg, { text: '长截断视频标题' }, dualSettings)
    assert.equal(title.nextSibling, sibling.host)
    assert.equal(title.getAttribute('data-ot-unclamp'), null)
    assert.equal(sibling.host?.getAttribute('aria-hidden'), 'true')
    assert.equal(sibling.host?.getAttribute('inert'), '')
    title.setAttribute('hidden', '')
    renderMod.syncSiblingAttrs(title as unknown as HTMLElement, sibling.host!)
    assert.equal(sibling.host?.getAttribute('hidden'), '')
    assert.equal(sibling.host?.style.getPropertyValue('display'), 'none')
    sibling.restore()
    assert.equal(title.nextSibling, null)

    // 2. max-height + overflow-y: clip inside unsafe UL outer -> stays inside parent with data-ot-unclamp
    const ul = dom.document.createElement('ul')
    const li = dom.document.createElement('li')
    const t1 = dom.document.createTextNode('First snippet.')
    const br = dom.document.createElement('br')
    const t2 = dom.document.createTextNode('Second snippet.')
    li.append(t1, br, t2)
    dom.setComputedStyle(li, { display: 'list-item', maxHeight: '48px', overflowY: 'clip' })
    ul.append(li)
    dom.document.body.append(ul)

    const seg1 = {
      parent: li as unknown as HTMLElement,
      nodes: [t1 as unknown as Node],
      text: 'First snippet.',
      hint: 'en',
      marks: [],
    }
    const seg2 = {
      parent: li as unknown as HTMLElement,
      nodes: [t2 as unknown as Node],
      text: 'Second snippet.',
      hint: 'en',
      marks: [],
    }
    // Batch measure before commit (like reader.ts)
    const plan1 = renderMod.measureSegment(seg1, { text: '第一段摘要。' }, dualSettings, 0)
    const plan2 = renderMod.measureSegment(seg2, { text: '第二段摘要。' }, dualSettings, 1)
    const r1 = renderMod.commitSegment(plan1)
    const r2 = renderMod.commitSegment(plan2)
    assert.equal(r1.host?.parentNode, li)
    assert.equal(r2.host?.parentNode, li)
    assert.equal(li.getAttribute('data-ot-unclamp'), 'true')

    // Multi-segment ref-counted restore: first restore keeps data-ot-unclamp, last clears it
    r1.restore()
    assert.equal(li.getAttribute('data-ot-unclamp'), 'true')
    r2.restore()
    assert.equal(li.getAttribute('data-ot-unclamp'), null)

    // 3. Shadow DOM clamped parent where sibling placement is unsafe -> adopts [data-ot-unclamp='true'] sheet
    const shadowHost = dom.document.createElement('div')
    dom.document.body.append(shadowHost)
    const shadow = shadowHost.attachShadow({ mode: 'open' })
    const shadowTitle = dom.document.createElement('div')
    shadowTitle.textContent = 'Shadow clamped title'
    dom.setComputedStyle(shadowTitle, { display: '-webkit-box', lineClamp: '2' })
    shadow.append(shadowTitle)

    const shadowRendered = renderMod.renderSegment(
      {
        parent: shadowTitle as unknown as HTMLElement,
        nodes: [shadowTitle.firstChild as unknown as Node],
        text: 'Shadow clamped title',
        hint: 'en',
        marks: [],
      },
      { text: '影子 DOM 标题' },
      dualSettings,
    )
    assert.equal(shadowRendered.host?.parentNode, shadowTitle)
    assert.equal(shadowTitle.getAttribute('data-ot-unclamp'), 'true')
    assert.equal(shadow.adoptedStyleSheets.length, 1)
    assert.ok(shadow.adoptedStyleSheets[0].cssText.includes("[data-ot-unclamp='true']"))
    shadowRendered.restore()
    assert.equal(shadowTitle.getAttribute('data-ot-unclamp'), null)

    // 4. Guardrails: mode='only' and non-clipping overflow-y do not trigger clamping
    const onlySettings = normalizeSettings({ target: 'zh-CN', source: 'en', mode: 'only' }, 'en-US')
    const onlyClamped = dom.document.createElement('div')
    onlyClamped.textContent = 'Only mode clamped'
    dom.setComputedStyle(onlyClamped, { display: '-webkit-box', webkitLineClamp: '2' })
    card.append(onlyClamped)
    const onlyRendered = renderMod.renderSegment(
      {
        parent: onlyClamped as unknown as HTMLElement,
        nodes: [onlyClamped.firstChild as unknown as Node],
        text: 'Only mode clamped',
        hint: 'en',
        marks: [],
      },
      { text: '仅译文截断' },
      onlySettings,
    )
    assert.equal(onlyClamped.nextSibling, null)
    assert.equal(onlyClamped.getAttribute('data-ot-unclamp'), null)
    onlyRendered.restore()

    const nonClipped = dom.document.createElement('div')
    nonClipped.textContent = 'Visible overflow'
    dom.setComputedStyle(nonClipped, { display: 'block', maxHeight: '48px', overflowY: 'visible' })
    card.append(nonClipped)
    const nonClippedRendered = renderMod.renderSegment(
      {
        parent: nonClipped as unknown as HTMLElement,
        nodes: [nonClipped.firstChild as unknown as Node],
        text: 'Visible overflow',
        hint: 'en',
        marks: [],
      },
      { text: '可见溢出' },
      dualSettings,
    )
    assert.equal(nonClippedRendered.host?.parentNode, nonClipped)
    assert.equal(nonClipped.getAttribute('data-ot-unclamp'), null)
    nonClippedRendered.restore()
  })

  test('captureDraft filters PII/private fields and applies replacements safely for inputs, textareas, and contenteditable', () => {
    // 1) Private controls are always skipped by privateControl()
    const privateCases: Array<() => FakeElement> = [
      () => {
        const el = dom.document.createElement('input') as FakeHTMLInputElement
        el.type = 'password'
        el.value = 's3cr3t'
        return el
      },
      () => {
        const el = dom.document.createElement('input') as FakeHTMLInputElement
        el.setAttribute('autocomplete', 'cc-number')
        el.value = '4111 1111'
        return el
      },
      () => {
        const el = dom.document.createElement('input') as FakeHTMLInputElement
        el.setAttribute('name', 'api_key')
        el.value = 'sk-12345'
        return el
      },
      () => {
        const el = dom.document.createElement('input') as FakeHTMLInputElement
        el.setAttribute('placeholder', '请输入验证码')
        el.value = '123456'
        return el
      },
      () => {
        const el = dom.document.createElement('input') as FakeHTMLInputElement
        el.setAttribute('aria-label', '2FA OTP code')
        el.value = '998877'
        return el
      },
      () => {
        const el = dom.document.createElement('input') as FakeHTMLInputElement
        el.setAttribute('aria-secret', 'true')
        el.value = 'hidden'
        return el
      },
      () => {
        const wrap = dom.document.createElement('div')
        wrap.className = 'notranslate'
        const el = dom.document.createElement('textarea') as FakeHTMLTextAreaElement
        el.value = 'do not translate'
        wrap.append(el)
        dom.document.body.append(wrap)
        return el
      },
    ]

    for (const make of privateCases) {
      const el = make()
      if (!el.parentNode) dom.document.body.append(el)
      el.focus()
      assert.equal(inputMod.captureDraft(), undefined)
    }

    // 2) Regular text input supports selection, removeTrigger, and stale-value guard
    const input = dom.document.createElement('input') as FakeHTMLInputElement
    input.type = 'text'
    input.value = 'Hello world   '
    dom.document.body.append(input)
    input.focus()

    const events: unknown[] = []
    input.addEventListener('input', (e) => events.push(e))
    const draft = inputMod.captureDraft(true)
    assert.ok(draft)
    assert.equal(draft!.text, 'Hello world')
    assert.equal(draft!.apply('你好世界'), true)
    assert.equal(input.value, '你好世界')
    assert.equal(events.length, 1)

    // Stale draft refuses to overwrite modified value
    assert.equal(draft!.apply('stale'), false)

    // 3) Contenteditable draft falls back to range replacement when execCommand returns false
    const editor = dom.document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.textContent = 'Draft note   '
    dom.document.body.append(editor)
    editor.focus()

    const ceDraft = inputMod.captureDraft(true)
    assert.ok(ceDraft)
    assert.equal(ceDraft!.text, 'Draft note')
    assert.equal(ceDraft!.apply('草稿笔记'), true)
    assert.equal(editor.textContent, '草稿笔记')
  })

  test('twitter helpers match tweet bodies, filter DMs, align bio breaks, patch text nodes, and unclamp clipped tweets', () => {
    // Nested tweetBodyAt resolves outermost matching body
    const outer = dom.document.createElement('div')
    outer.setAttribute('data-testid', 'tweetText')
    const inner = dom.document.createElement('span')
    inner.textContent = 'Nested'
    outer.append(inner)
    dom.document.body.append(outer)

    assert.equal(twitterMod.tweetBodyAt(inner as unknown as Element), outer as unknown as HTMLElement)
    dom.location.pathname = '/alice/status/12345'
    assert.equal(twitterMod.readableTweet(outer as unknown as HTMLElement), true)
    dom.location.pathname = '/messages/123'
    assert.equal(twitterMod.readableTweet(outer as unknown as HTMLElement), false)

    // Rejoin trailing text only when the same line's own break moved.
    const bioSeg = {
      parent: outer as unknown as HTMLElement,
      nodes: [],
      text: 'Builder ⟦0⟧\nWriter',
      hint: '',
      marks: [{ type: 'newline' as const }],
      bio: true,
    }
    assert.equal(twitterMod.alignTweetBreaks(bioSeg, '建设者 ⟦0⟧者\n作家'), '建设者 者⟦0⟧\n作家')
    for (const unaligned of ['甲⟦0⟧乙', '甲⟦1⟧乙\n丙', '甲⟦0⟧乙⟦1⟧\n丙', '甲⟦0⟧乙\n丙\n丁']) {
      assert.equal(twitterMod.alignTweetBreaks(bioSeg, unaligned), unaligned)
    }

    // replaceTweetText updates text nodes in place and restores cleanly unless modified
    const t1 = dom.document.createTextNode('  Hello ')
    const t2 = dom.document.createTextNode(' world  ')
    const tweetSeg = {
      parent: outer as unknown as HTMLElement,
      nodes: [t1 as unknown as Node, t2 as unknown as Node],
      text: 'Hello ⟦0⟧@alice⟦1⟧ world',
      hint: '',
      marks: [
        { type: 'open' as const, tag: 'a' as const, href: 'https://x.com/alice' },
        { type: 'close' as const },
      ],
      textNodes: [t1 as unknown as Text, t2 as unknown as Text],
    }
    const undo = twitterMod.replaceTweetText(tweetSeg, '你好 ⟦0⟧@alice⟦1⟧ 世界')
    assert.ok(undo)
    assert.equal(t1.data, '  你好 ')
    assert.equal(t2.data, ' 世界  ')
    undo!()
    assert.equal(t1.data, '  Hello ')
    assert.equal(t2.data, ' world  ')

    // fitTweet unclamps clipped tweet boxes without native "Show more" control
    outer.scrollHeight = 120
    outer.clientHeight = 60
    dom.setComputedStyle(outer, { webkitLineClamp: '3' })
    const refold = twitterMod.fitTweet(outer as unknown as HTMLElement)
    assert.ok(refold)
    assert.equal(outer.dataset.otUnclamp, 'true')
    refold!()
    assert.equal(outer.dataset.otUnclamp, undefined)
  })
})
