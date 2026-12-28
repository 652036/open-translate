import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults } from '../../src/shared/settings'
import { installHappyDOM } from './helpers/happy-dom'

test('twitter-profile detects named and unmarked bios and translates/restores all profile labels', async () => {
  const dom = installHappyDOM({ url: 'https://x.com/alice' })
  try {
    const { profileBio, ProfileLabels } = await import('../../src/content/twitter-profile')

    // 1. Named UserDescription bio
    document.body.innerHTML = `
      <div data-testid="primaryColumn">
        <div data-testid="UserDescription">Building open tools.</div>
      </div>
    `
    assert.equal(profileBio()?.textContent, 'Building open tools.')

    // 2. Unmarked X layout bio (h1 + @alice + .whitespace-pre-wrap.text-body + /alice/following)
    document.body.innerHTML = `
      <main>
        <section>
          <h1>Alice</h1>
          <div dir="auto">@alice</div>
          <div dir="auto" class="whitespace-pre-wrap text-body">Unmarked profile bio text.</div>
          <a href="/alice/following">120 Following</a>
          <a href="/alice/followers">4.5K Followers</a>
          <a href="/alice/verified_followers">12 Verified Followers</a>
          <a href="/alice/about">Joined March 2020</a>
          <div data-testid="UserLocation"><span>UK</span><span>US</span></div>
          <div data-testid="UserJoinDate"><span>Joined</span><span>Sep 2021</span></div>
          <div role="tablist">
            <div role="tab">Posts</div>
            <div role="tab">Replies</div>
            <div role="tab">Highlights</div>
            <div role="tab">Media</div>
          </div>
          <button>Follow</button>
          <button>Message</button>
          <div>Follows you</div>
          <div>1,234 posts</div>
          <div><span>500</span><span>posts</span></div>
          <div>@alice, you aren't verified yet.</div>
          <div>Get verified like @alice to stand out and get boosted reach.</div>
        </section>
      </main>
    `
    const bio = profileBio()
    assert.equal(bio?.textContent, 'Unmarked profile bio text.')

    const labels = new ProfileLabels()
    assert.equal(labels.relevant, true)

    // Sync in zh-CN
    const zhSettings = { ...defaults('zh-CN'), target: 'zh-CN' as const, enhance: true }
    labels.sync(zhSettings, undefined, bio)
    const text = document.body.textContent ?? ''
    assert.ok(text.includes('正在关注'))
    assert.ok(text.includes('位粉丝'))
    assert.ok(text.includes('认证粉丝'))
    assert.ok(text.includes('2020年3月加入'))
    assert.ok(text.includes('英国'))
    assert.ok(text.includes('美国'))
    assert.ok(text.includes('加入时间'))
    assert.ok(text.includes('2021年9月'))
    assert.ok(text.includes('帖子'))
    assert.ok(text.includes('关注'))
    assert.ok(text.includes('私信'))
    assert.ok(text.includes('关注了你'))
    assert.ok(text.includes('1,234 条帖子'))
    assert.ok(text.includes('你还没有通过认证'))
    assert.ok(text.includes('像 @alice'))
    // Bio itself must not be mutated by ProfileLabels
    assert.equal(bio?.textContent, 'Unmarked profile bio text.')

    // Sync in zh-TW
    labels.sync({ ...zhSettings, target: 'zh-TW' }, undefined, bio)
    assert.ok((document.body.textContent ?? '').includes('追蹤'))

    // Sync with enhance=false restores original English labels
    labels.sync({ ...zhSettings, enhance: false }, undefined, bio)
    assert.ok((document.body.textContent ?? '').includes('120 Following'))
    assert.ok((document.body.textContent ?? '').includes('Follow'))
  } finally {
    await dom.restore()
  }
})

test('renderSegment covers simple text replacement, grid/flex layout placement, ShadowRoot concealment, and Twitter mode', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/' })
  try {
    const { renderSegment } = await import('../../src/content/render')
    const baseSettings = defaults('en-US')

    // 1. Simple text replacement in 'only' mode with scale=100
    const p = document.createElement('p')
    p.textContent = '  Hello world  '
    document.body.append(p)
    const simple = renderSegment(
      { parent: p, nodes: [p.firstChild!], text: 'Hello world', marks: [], hint: 'en' },
      { text: '你好世界' },
      { ...baseSettings, mode: 'only', scale: 100 },
    )
    assert.equal(p.textContent, '  你好世界  ')
    simple.restore()
    assert.equal(p.textContent, '  Hello world  ')

    // 2. Dual mode with blur style (tabIndex=0) inside flex-nowrap container with block outer (placeAfter=true)
    const outer = document.createElement('div')
    outer.style.display = 'block'
    const flexRow = document.createElement('div')
    flexRow.style.display = 'flex'
    flexRow.style.flexWrap = 'nowrap'
    flexRow.textContent = 'Flex row item'
    outer.append(flexRow)
    document.body.append(outer)
    const afterFlex = renderSegment(
      { parent: flexRow, nodes: [flexRow.firstChild!], text: 'Flex row item', marks: [], hint: 'en' },
      { text: '弹性行项' },
      { ...baseSettings, mode: 'dual', style: 'blur' },
    )
    assert.equal(flexRow.nextSibling, afterFlex.host)
    assert.equal(afterFlex.host?.shadowRoot?.querySelector('.blur')?.getAttribute('tabindex'), '0')
    afterFlex.restore()
    assert.equal(flexRow.nextSibling, null)

    // 3. Flex-nowrap inside table cell / absolute parent (canInsertAfter=false -> mutates flex-wrap and restores)
    const absFlex = document.createElement('div')
    absFlex.style.display = 'flex'
    absFlex.style.flexWrap = 'nowrap'
    absFlex.style.position = 'absolute'
    absFlex.textContent = 'Absolute flex item'
    outer.append(absFlex)
    const inPlaceFlex = renderSegment(
      {
        parent: absFlex,
        nodes: [absFlex.firstChild!],
        text: 'Absolute flex item',
        marks: [],
        hint: 'en',
      },
      { text: '绝对定位项' },
      { ...baseSettings, mode: 'dual', style: 'tint' },
    )
    assert.equal(absFlex.style.getPropertyValue('flex-wrap'), 'wrap')
    inPlaceFlex.restore()
    assert.equal(absFlex.style.getPropertyValue('flex-wrap'), 'nowrap')

    // 4. Grid container with unsafe outer (UL -> canInsertAfter=false -> grid-column: 1/-1)
    const ul = document.createElement('ul')
    const grid = document.createElement('li')
    grid.style.display = 'grid'
    grid.textContent = 'Grid item'
    ul.append(grid)
    document.body.append(ul)
    const gridRendered = renderSegment(
      { parent: grid, nodes: [grid.firstChild!], text: 'Grid item', marks: [], hint: 'en' },
      { text: '网格项' },
      { ...baseSettings, mode: 'dual', style: 'underline' },
    )
    assert.ok(gridRendered.host?.style.cssText.includes('grid-column'))
    gridRendered.restore()

    // 5. 'only' mode concealment inside a ShadowRoot (sets display:none !important and restores)
    const shadowHost = document.createElement('div')
    document.body.append(shadowHost)
    const shadow = shadowHost.attachShadow({ mode: 'open' })
    const shadowP = document.createElement('p')
    const innerSpan = document.createElement('span')
    innerSpan.textContent = 'Part A '
    const trailingText = document.createTextNode('Part B')
    shadowP.append(innerSpan, trailingText)
    shadow.append(shadowP)
    const shadowOnly = renderSegment(
      {
        parent: shadowP,
        nodes: [innerSpan, trailingText],
        text: 'Part A Part B',
        marks: [],
        hint: 'en',
      },
      { text: '部分甲 部分乙' },
      { ...baseSettings, mode: 'only', scale: 110 },
    )
    assert.equal(innerSpan.dataset.otConcealed, 'true')
    assert.equal(innerSpan.style.display, 'none')
    assert.equal(trailingText.data, '')
    shadowOnly.restore()
    assert.equal(innerSpan.dataset.otConcealed, undefined)
    assert.equal(innerSpan.style.display, '')
    assert.equal(trailingText.data, 'Part B')
  } finally {
    await dom.restore()
  }
})

test('renderSegment scopes flex-basis layout overrides to dual mode and preserves intrinsic sizing in translation-only mode', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/' })
  try {
    const { renderSegment } = await import('../../src/content/render')
    const baseSettings = defaults('en-US')

    // 1. Translation-only mode inside flex-column container with an inline link
    const flexCol = document.createElement('div')
    flexCol.style.display = 'flex'
    flexCol.style.flexDirection = 'column'
    const colPrefix = document.createTextNode('Read the ')
    const colLink = document.createElement('a')
    colLink.href = 'https://example.com/docs'
    colLink.textContent = 'documentation'
    flexCol.append(colPrefix, colLink)
    document.body.append(flexCol)

    const colSeg = {
      parent: flexCol,
      nodes: [colPrefix, colLink],
      text: 'Read the ⟦0⟧documentation⟦1⟧',
      marks: [
        { type: 'open' as const, tag: 'a' as const, href: 'https://example.com/docs' },
        { type: 'close' as const },
      ],
      hint: 'en',
    }
    const colOnly = renderSegment(
      colSeg,
      { text: '阅读⟦0⟧文档⟦1⟧' },
      { ...baseSettings, mode: 'only', scale: 100 },
    )
    assert.ok(colOnly.host)
    assert.equal(colOnly.host.style.flexBasis, '')
    assert.equal(colOnly.host.style.cssText.includes('flex-basis'), false)
    assert.equal(colPrefix.data, '')
    assert.equal(colLink.dataset.otConcealed, 'true')
    colOnly.restore()
    assert.equal(flexCol.querySelector('[data-open-translate]'), null)
    assert.equal(colPrefix.data, 'Read the ')
    assert.equal(colLink.dataset.otConcealed, undefined)

    // 2. Translation-only mode inside flex-row container (wrap and nowrap) with an inline link
    for (const wrap of ['wrap', 'nowrap'] as const) {
      const flexRow = document.createElement('div')
      flexRow.style.display = 'flex'
      flexRow.style.flexDirection = 'row'
      flexRow.style.flexWrap = wrap
      const rowPrefix = document.createTextNode('Visit ')
      const rowLink = document.createElement('a')
      rowLink.href = 'https://example.com/home'
      rowLink.textContent = 'home'
      flexRow.append(rowPrefix, rowLink)
      document.body.append(flexRow)

      const rowOnly = renderSegment(
        {
          parent: flexRow,
          nodes: [rowPrefix, rowLink],
          text: 'Visit ⟦0⟧home⟦1⟧',
          marks: [
            { type: 'open' as const, tag: 'a' as const, href: 'https://example.com/home' },
            { type: 'close' as const },
          ],
          hint: 'en',
        },
        { text: '访问⟦0⟧主页⟦1⟧' },
        { ...baseSettings, mode: 'only', scale: 100 },
      )
      assert.ok(rowOnly.host)
      assert.equal(rowOnly.host.style.flexBasis, '')
      assert.equal(rowOnly.host.style.cssText.includes('flex-basis'), false)
      assert.equal(flexRow.style.flexWrap, wrap, 'only mode must not mutate parent flex-wrap')
      rowOnly.restore()
      assert.equal(flexRow.querySelector('[data-open-translate]'), null)
      assert.equal(rowPrefix.data, 'Visit ')
      assert.equal(rowLink.dataset.otConcealed, undefined)
      assert.equal(flexRow.style.flexWrap, wrap)
    }

    // 3. Translation-only mode inside plain-text flex container with custom font scale (scale: 95)
    const scaledFlex = document.createElement('div')
    scaledFlex.style.display = 'flex'
    scaledFlex.style.flexDirection = 'row'
    scaledFlex.style.flexWrap = 'wrap'
    const scaledText = document.createTextNode('Navigation item')
    scaledFlex.append(scaledText)
    document.body.append(scaledFlex)

    const scaledOnly = renderSegment(
      {
        parent: scaledFlex,
        nodes: [scaledText],
        text: 'Navigation item',
        marks: [],
        hint: 'en',
      },
      { text: '导航项' },
      { ...baseSettings, mode: 'only', scale: 95 },
    )
    assert.ok(scaledOnly.host)
    assert.equal(scaledOnly.host.style.flexBasis, '')
    assert.equal(scaledOnly.host.style.cssText.includes('flex-basis'), false)
    assert.equal(scaledText.data, '')
    scaledOnly.restore()
    assert.equal(scaledFlex.querySelector('[data-open-translate]'), null)
    assert.equal(scaledText.data, 'Navigation item')

    // 4. Dual mode: wrapping flex-row gets flex-basis:100%; flex-column and placeAfter get none
    const wrapRow = document.createElement('div')
    wrapRow.style.display = 'flex'
    wrapRow.style.flexDirection = 'row'
    wrapRow.style.flexWrap = 'wrap'
    const wrapRowText = document.createTextNode('Wrapped row item')
    wrapRow.append(wrapRowText)
    document.body.append(wrapRow)

    const wrapRowSeg = {
      parent: wrapRow,
      nodes: [wrapRowText],
      text: 'Wrapped row item',
      marks: [],
      hint: 'en',
    }
    const wrapRowDual = renderSegment(
      wrapRowSeg,
      { text: '换行弹性项' },
      { ...baseSettings, mode: 'dual', scale: 100 },
    )
    assert.ok(wrapRowDual.host)
    assert.equal(wrapRowDual.host.style.flexBasis, '100%')

    // Toggling dual -> only removes dual-mode flex-basis override cleanly
    wrapRowDual.restore()
    const wrapRowOnly = renderSegment(
      wrapRowSeg,
      { text: '换行弹性项' },
      { ...baseSettings, mode: 'only', scale: 95 },
    )
    assert.ok(wrapRowOnly.host)
    assert.equal(wrapRowOnly.host.style.flexBasis, '')
    wrapRowOnly.restore()

    // Dual mode in flex-column gets no flex-basis
    const colDual = renderSegment(
      colSeg,
      { text: '阅读⟦0⟧文档⟦1⟧' },
      { ...baseSettings, mode: 'dual', scale: 100 },
    )
    assert.ok(colDual.host)
    assert.equal(colDual.host.style.flexBasis, '')
    colDual.restore()

    // Dual mode with placeAfter gets no flex-basis
    const blockOuter = document.createElement('div')
    blockOuter.style.display = 'block'
    const nowrapRow = document.createElement('div')
    nowrapRow.style.display = 'flex'
    nowrapRow.style.flexWrap = 'nowrap'
    nowrapRow.textContent = 'Nowrap row item'
    blockOuter.append(nowrapRow)
    document.body.append(blockOuter)
    const placeAfterDual = renderSegment(
      {
        parent: nowrapRow,
        nodes: [nowrapRow.firstChild!],
        text: 'Nowrap row item',
        marks: [],
        hint: 'en',
      },
      { text: '不换行弹性项' },
      { ...baseSettings, mode: 'dual', scale: 100 },
    )
    assert.equal(nowrapRow.nextSibling, placeAfterDual.host)
    assert.equal(placeAfterDual.host?.style.flexBasis, '')
    placeAfterDual.restore()
  } finally {
    await dom.restore()
  }
})

test('renderSegment shares one constructed CSSStyleSheet across 60 segments and addSheet falls back to inline style', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/' })
  const OriginalSheet = globalThis.CSSStyleSheet
  let constructed = 0
  let replaced = 0
  class CountingCSSStyleSheet extends OriginalSheet {
    constructor() {
      super()
      constructed++
    }
    override replaceSync(text: string) {
      replaced++
      return super.replaceSync(text)
    }
  }
  Object.defineProperty(globalThis, 'CSSStyleSheet', {
    value: CountingCSSStyleSheet,
    configurable: true,
    writable: true,
  })
  try {
    const { renderSegment } = await import('../../src/content/render')
    const { addSheet } = await import('../../src/content/style')
    const baseSettings = defaults('en-US')
    const styles = ['plain', 'line', 'tint', 'underline', 'blur'] as const
    const accents = ['#066f62', '#2563eb', '#dc2626', '#7c3aed']
    const rendered = []
    for (let i = 0; i < 60; i++) {
      const p = document.createElement('p')
      const span = document.createElement('span')
      span.textContent = `Segment ${i}`
      p.append(span)
      document.body.append(p)
      const mode = i % 2 === 0 ? 'dual' : 'only'
      const style = styles[i % styles.length]
      const accent = accents[i % accents.length]
      const r = renderSegment(
        { parent: p, nodes: [span], text: `Segment ${i}`, marks: [], hint: 'en' },
        { text: `译文 ${i}` },
        { ...baseSettings, mode, style, scale: mode === 'only' ? 110 : 100, accent },
      )
      rendered.push({ r, mode, style, accent })
    }

    assert.equal(constructed, 1, 'must allocate only one CSSStyleSheet across 60 segments')
    assert.equal(replaced, 1, 'must call replaceSync only once across 60 segments')

    const sharedSheet = rendered[0].r.host!.shadowRoot!.adoptedStyleSheets[0]
    assert.ok(sharedSheet instanceof CountingCSSStyleSheet)
    for (const { r, mode, style, accent } of rendered) {
      const shadow = r.host!.shadowRoot!
      assert.equal(shadow.adoptedStyleSheets.length, 1)
      assert.equal(shadow.adoptedStyleSheets[0], sharedSheet)
      const textEl = shadow.querySelector('.text') as HTMLElement
      assert.equal(textEl.style.getPropertyValue('--accent'), accent)
      if (mode === 'only') {
        assert.ok(textEl.classList.contains('only'))
        assert.ok(textEl.classList.contains('plain'))
      } else {
        assert.ok(!textEl.classList.contains('only'))
        assert.ok(textEl.classList.contains(style))
      }
      r.restore()
    }

    // Fallback path: when adoptedStyleSheets throws, addSheet appends an inline <style> element.
    const fallbackHost = document.createElement('div')
    document.body.append(fallbackHost)
    const fallbackShadow = fallbackHost.attachShadow({ mode: 'open' })
    Object.defineProperty(fallbackShadow, 'adoptedStyleSheets', {
      get() {
        throw new Error('adoptedStyleSheets unsupported')
      },
      configurable: true,
    })
    addSheet(fallbackShadow, '.fallback { color: red }')
    const inlineStyle = fallbackShadow.querySelector('style')
    assert.ok(inlineStyle, 'must fall back to inline <style> element when adoptedStyleSheets throws')
    assert.equal(inlineStyle.textContent, '.fallback { color: red }')
  } finally {
    Object.defineProperty(globalThis, 'CSSStyleSheet', {
      value: OriginalSheet,
      configurable: true,
      writable: true,
    })
    await dom.restore()
  }
})

test('renderSegment drives typography via CSS custom properties and bypasses simpleText when custom typography is active', async () => {
  const dom = installHappyDOM({ url: 'https://example.com/' })
  try {
    const { measureSegment, renderSegment } = await import('../../src/content/render')
    const base = defaults('en-US')

    // Default dual mode preserves inherit defaults
    const pDual = document.createElement('p')
    pDual.textContent = 'Default dual paragraph'
    document.body.append(pDual)
    const dualDefault = renderSegment(
      {
        parent: pDual,
        nodes: [pDual.firstChild!],
        text: 'Default dual paragraph',
        marks: [],
        hint: 'en',
      },
      { text: '默认双语段落' },
      base,
    )
    assert.ok(dualDefault.host)
    assert.equal(dualDefault.host.style.getPropertyValue('--ot-color'), 'inherit')
    assert.equal(dualDefault.host.style.getPropertyValue('--ot-opacity'), '1')
    assert.equal(dualDefault.host.style.getPropertyValue('--ot-font'), 'inherit')
    assert.equal(dualDefault.host.style.getPropertyValue('--ot-line-height'), '1.65')
    assert.equal(dualDefault.host.style.getPropertyValue('--ot-space'), '0.35em')
    assert.equal(dualDefault.host.style.getPropertyValue('--ot-tint'), '10%')
    dualDefault.restore()

    // Custom typography tokens in dual mode populate CSS custom properties
    const customSettings = {
      ...base,
      style: 'tint' as const,
      textColor: '#334155',
      textOpacity: 80,
      fontFamily: 'mono' as const,
      lineHeight: 1.9,
      paragraphSpacing: 0.75,
      tintOpacity: 24,
    }
    const dualCustom = renderSegment(
      {
        parent: pDual,
        nodes: [pDual.firstChild!],
        text: 'Default dual paragraph',
        marks: [],
        hint: 'en',
      },
      { text: '自定义排版段落' },
      customSettings,
    )
    assert.ok(dualCustom.host)
    assert.equal(dualCustom.host.style.getPropertyValue('--ot-color'), '#334155')
    assert.equal(dualCustom.host.style.getPropertyValue('--ot-opacity'), '0.8')
    assert.match(dualCustom.host.style.getPropertyValue('--ot-font'), /monospace/)
    assert.equal(dualCustom.host.style.getPropertyValue('--ot-line-height'), '1.9')
    assert.equal(dualCustom.host.style.getPropertyValue('--ot-space'), '0.75em')
    assert.equal(dualCustom.host.style.getPropertyValue('--ot-tint'), '24%')
    dualCustom.restore()

    // In only mode with default typography and scale=100, simpleText fast path is used
    const pOnly = document.createElement('p')
    pOnly.textContent = 'Plain only text'
    document.body.append(pOnly)
    const segOnly = {
      parent: pOnly,
      nodes: [pOnly.firstChild!],
      text: 'Plain only text',
      marks: [],
      hint: 'en' as const,
    }
    assert.equal(
      measureSegment(segOnly, { text: '纯译文' }, { ...base, mode: 'only', scale: 100 }).simpleText,
      true,
    )

    // In only mode with any custom typography token, simpleText fast path is bypassed
    for (const override of [
      { textColor: '#1d4ed8' },
      { textOpacity: 85 },
      { fontFamily: 'serif' as const },
      { lineHeight: 2.0 },
    ]) {
      const prepared = measureSegment(
        segOnly,
        { text: '自定义仅译文' },
        { ...base, mode: 'only', scale: 100, ...override },
      )
      assert.equal(
        prepared.simpleText,
        false,
        `expected simpleText=false for ${JSON.stringify(override)}`,
      )
      const rendered = renderSegment(
        segOnly,
        { text: '自定义仅译文' },
        { ...base, mode: 'only', scale: 100, ...override },
      )
      assert.ok(rendered.host, 'must render shadow host when custom typography is active in only mode')
      rendered.restore()
    }
  } finally {
    await dom.restore()
  }
})
