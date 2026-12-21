import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { Resvg } from '@resvg/resvg-js'

/** A small born-digital document with graphics, light-on-dark text and
 * two columns stored in interleaved order. All text and artwork are local. */
export async function fieldNotes() {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const serif = await pdf.embedFont(StandardFonts.TimesRomanBold)
  const page = pdf.addPage([532, 602])
  const ink = rgb(0.065, 0.185, 0.215),
    cream = rgb(1, 0.985, 0.948),
    copper = rgb(0.65, 0.25, 0.09)
  const print = (text, x, y, size, face = font, color = ink) =>
    page.drawText(text, { x, y, size, font: face, color })
  const rule = (y, color = ink) =>
    page.drawLine({ start: { x: 38, y }, end: { x: 494, y }, thickness: 0.7, color })
  page.drawRectangle({ x: 0, y: 0, width: 532, height: 602, color: cream })
  page.drawRectangle({ x: 0, y: 455, width: 532, height: 147, color: ink })
  page.drawCircle({ x: 44, y: 568, size: 6, color: rgb(1, 0.5, 0.27) })
  print('Field Notes', 60, 564, 12, bold, cream)
  print('08 / 12', 459, 564, 10, bold, cream)
  rule(546, rgb(0.36, 0.52, 0.53))
  print('Why the Moon follows us', 38, 489, 36, serif, cream)
  const art = `<svg xmlns="http://www.w3.org/2000/svg" width="1596" height="600" viewBox="0 0 532 200">
    <defs>
      <linearGradient id="h" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#102f37"/><stop offset=".68" stop-color="#568594"/><stop offset="1" stop-color="#edb584"/></linearGradient>
      <pattern id="s" width="71" height="57" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)">
        <circle cx="17" cy="9" r="0.55" fill="#fffaf1"/><circle cx="47" cy="43" r=".4" fill="white"/><circle cx="33" cy="30" r=".3" fill="#fcdd9a"/>
      </pattern>
    </defs>
    <path fill="url(#h)" d="M0 0h532v200H0z"/><path fill="url(#s)" d="M0 0h532v165H0z"/>
    <g fill="none" stroke="#ffebca" stroke-width=".55" opacity=".55">
      <circle cx="375" cy="77" r="61"/><circle cx="375" cy="77" r="66"/>
      <ellipse cx="375" cy="77" rx="188" ry="38" transform="rotate(-18 375 77)"/>
    </g>
    <circle cx="375" cy="77" r="44" fill="#ffe6b5"/>
    <path d="M401 41a44 44 0 0 1-10 77q32-31 10-77Z" fill="#eec393"/>
    <g fill="#f5d39e"><circle cx="352" cy="61" r="7"/><circle cx="383" cy="51" r="5"/><circle cx="386" cy="94" r="9"/></g>
    <g fill="#f9d9a7"><path d="M180 35l2 7 7 1-7 1-2 7-2-7-7-1 7-1z"/><path d="M97 68l1 4 4 1-4 1-1 4-1-4-4-1 4-1z"/></g>
    <path fill="#739aa1" d="M0 116 60 104 104 121 169 91 218 123 248 103 278 122 328 106 390 139 469 89 532 117V200H0Z"/>
    <path fill="#456c78" d="M0 134 70 127 158 148 211 121 265 151 346 127 386 145 442 132 498 107 532 126V200H0Z"/>
    <path fill="#224c57" d="M0 118 72 148 100 132 149 143 214 164 302 143 398 175 470 132 532 147V200H0Z"/>
    <path fill="#11353d" d="M0 143 Q115 179 239 180T532 133V200H0Z"/>
    <path fill="none" stroke="#fed299" stroke-width="1.2" d="M-10 173Q320 214 546 148"/>
    <path fill="#0b252d" d="M0 163Q243 223 532 163V200H0Z"/>
  </svg>`
  const image = await pdf.embedPng(new Resvg(art).render().asPng())
  page.drawImage(image, { x: 0, y: 255, width: 532, height: 200 })
  print('Night sky', 38, 221, 12, bold, copper)
  print('Parallax', 295, 221, 12, bold, copper)
  const left = [
    'On the train, nearby trees seem to',
    'fly past the window. The Moon,',
    'however, seems to follow us all',
    'the way home.',
  ]
  const right = [
    'The Moon is about 384,000',
    'kilometers away. Even a long train',
    'journey barely changes the angle',
    'at which we see it.',
  ]
  for (let i = 0; i < 4; i++) {
    print(left[i], 38, 196 - 18 * i, 12)
    print(right[i], 295, 196 - 18 * i, 12)
  }
  rule(114)
  print('Astronomers use this effect to measure the distance to stars.', 38, 80, 15, serif)
  page.drawRectangle({ x: 38, y: 38, width: 22, height: 3.5, color: copper })
  return Buffer.from(await pdf.save())
}
