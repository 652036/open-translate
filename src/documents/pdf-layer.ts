import {
  type PDFPage,
  PDFHexString,
  pushGraphicsState,
  popGraphicsState,
  beginText,
  endText,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  TextRenderingMode,
  showText,
} from 'pdf-lib'
import type { SearchLine } from './model'

const hex = (code: number) => code.toString(16).padStart(2, '0')

/** ToUnicode destinations are UTF-16BE code units, without a byte order mark. */
function unicode(char: string) {
  let result = ''
  for (let i = 0; i < char.length; i++) result += char.charCodeAt(i).toString(16).padStart(4, '0')
  return result
}

/**
 * A Type 3 font with blank glyphs and an explicit Unicode map. The image supplies
 * all visible ink. The glyphs only supply selection bounds, so each language
 * works offline without embedding a full family of fonts or a font from the input.
 */
function newAlphabet(page: PDFPage) {
  const ctx = page.doc.context
  const ref = ctx.nextRef()
  const key = page.node.newFontDictionary('OTSearch', ref)
  const codes = new Map<string, number>()
  function finish() {
    const glyph = ctx.register(ctx.stream('1000 0 d0\n'))
    const names = Array.from(codes.values(), (code) => 'g' + code)
    const mappings = Array.from(codes, ([char, code]) => `<${hex(code)}> <${unicode(char)}>`)
    const blocks: string[] = []
    // The PDF specification allows up to 100 entries per beginbfchar block.
    for (let i = 0; i < mappings.length; i += 100) {
      const group = mappings.slice(i, i + 100)
      blocks.push(`${group.length} beginbfchar\n${group.join('\n')}\nendbfchar`)
    }
    const map = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /OTSearch-${ref.objectNumber} def
/CMapType 2 def
1 begincodespacerange
<00> <ff>
endcodespacerange
${blocks.join('\n')}
endcmap
CMapName currentdict /CMap defineresource pop
end
end
`
    ctx.assign(
      ref,
      ctx.obj({
        Type: 'Font',
        Subtype: 'Type3',
        FontBBox: [0, -200, 1000, 800],
        FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        CharProcs: Object.fromEntries(names.map((name) => [name, glyph])),
        Encoding: { Type: 'Encoding', Differences: [1, ...names] },
        FirstChar: 1,
        LastChar: names.length,
        Widths: names.map(() => 1000),
        Resources: {},
        ToUnicode: ctx.register(ctx.flateStream(map)),
      }),
    )
  }
  return { key, codes, finish }
}

/** Place normalized, top-left-origin lines over a rendered page (or one half of a spread). */
export function addTextLayer(page: PDFPage, lines: SearchLine[], width: number, offset = 0) {
  const height = page.getHeight()
  let font: ReturnType<typeof newAlphabet> | undefined
  page.pushOperators(pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible))
  for (const { text, box } of lines) {
    const chars = Array.from(text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim())
    if (!chars.length || !(box.width > 0 && box.height > 0)) continue
    const x = offset + box.x * width
    const y = height * (1 - box.y - box.height * 0.8)
    const advance = (box.width * width) / chars.length
    const size = box.height * height
    if (![x, y, size, advance].every(Number.isFinite)) continue
    page.pushOperators(setTextMatrix(advance / size, 0, 0, 1, x, y))
    let run = ''
    for (const char of chars) {
      if (!font || (font.codes.size === 255 && !font.codes.has(char))) {
        if (run && font)
          page.pushOperators(setFontAndSize(font.key, size), showText(PDFHexString.of(run)))
        font?.finish()
        font = newAlphabet(page)
        run = ''
      }
      if (!font.codes.has(char)) font.codes.set(char, font.codes.size + 1)
      run += hex(font.codes.get(char)!)
    }
    if (run && font) page.pushOperators(setFontAndSize(font.key, size), showText(PDFHexString.of(run)))
  }
  font?.finish()
  page.pushOperators(endText(), popGraphicsState())
}
