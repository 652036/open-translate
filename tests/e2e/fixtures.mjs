import { PDFDocument, StandardFonts } from 'pdf-lib'
import { Resvg } from '@resvg/resvg-js'
import { zipSync, strToU8 } from 'fflate'

export async function pdfFile() {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  for (const text of ['First PDF page', 'Second PDF page']) {
    const page = pdf.addPage([550, 700])
    page.drawText(text, { font, size: 24, x: 55, y: 600 })
  }
  return Buffer.from(await pdf.save())
}
export function pngFile() {
  return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1140" height="300">
    <rect width="1140" height="300" fill="white"/><text x="85" y="180" fill="black" font-family="DejaVu Sans" font-size="86">Hello World</text>
  </svg>`)
    .render()
    .asPng()
}
function archive(entries) {
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(entries).map(([path, data]) => [path, strToU8(data)]))),
  )
}
export function books() {
  const epub = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    'OEBPS/content.opf':
      '<package><manifest><item id="one" href="Text/chapter.xhtml"/></manifest><spine><itemref idref="one"/></spine></package>',
    'OEBPS/Text/chapter.xhtml':
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Chapter <em>one</em>.</p><pre>hidden code</pre></body></html>',
    'OEBPS/stylesheet.css': 'p{color:black}',
  }
  const word =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>First </w:t></w:r><w:r><w:t>document</w:t></w:r></w:p></w:body></w:document>'
  const slide =
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:txBody><a:p><a:r><a:t>Presentation</a:t></a:r><a:endParaRPr/></a:p></p:txBody></p:sld>'
  const sheet =
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Product name</t></si></sst>'
  return [
    { ext: 'epub', path: 'OEBPS/Text/chapter.xhtml', source: 'Chapter one.', data: archive(epub) },
    {
      ext: 'docx',
      path: 'word/document.xml',
      source: 'First document',
      data: archive({ 'word/document.xml': word }),
    },
    {
      ext: 'pptx',
      path: 'ppt/slides/slide1.xml',
      source: 'Presentation',
      data: archive({ 'ppt/slides/slide1.xml': slide }),
    },
    {
      ext: 'xlsx',
      path: 'xl/sharedStrings.xml',
      source: 'Product name',
      data: archive({ 'xl/sharedStrings.xml': sheet }),
    },
  ]
}
