import type { Unzipped } from 'fflate'
import {
  type ArchiveAdapter,
  type ArchiveUnit,
  makeElement,
  numericSort,
  ownParagraph,
  tags,
} from './types'

const SLIDE_PATH = /^ppt\/slides\/slide\d+\.xml$/
const NOTES_PATH = /^ppt\/notesSlides\/notesSlide\d+\.xml$/

export const pptxAdapter: ArchiveAdapter = {
  paths(files: Unzipped): string[] {
    const names = Object.keys(files)
    const slides = names.filter((name) => SLIDE_PATH.test(name)).sort(numericSort)
    const notes = names.filter((name) => NOTES_PATH.test(name)).sort(numericSort)
    return [...slides, ...notes]
  },
  units(doc: Document): ArchiveUnit[] {
    return tags(doc, 'p')
      .filter((el) => el.namespaceURI?.includes('drawingml'))
      .map((el) => {
        const original = tags(el, 't').filter(
          (n) => n.namespaceURI === el.namespaceURI && ownParagraph(n, el),
        )
        return {
          text: original.map((t) => t.textContent ?? '').join(''),
          write(dst: string, dual: boolean) {
            if (!dual) {
              original.forEach((node, index) => {
                node.textContent = index === 0 ? dst : ''
              })
              return
            }
            const run = makeElement(el, 'r')
            const text = makeElement(el, 't')
            text.textContent = dst
            run.append(text)
            const end = tags(el, 'endParaRPr').find((n) => n.parentNode === el) ?? null
            el.insertBefore(makeElement(el, 'br'), end)
            el.insertBefore(run, end)
          },
        }
      })
  },
}
