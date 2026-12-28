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

export const pptxAdapter: ArchiveAdapter = {
  paths(files: Unzipped): string[] {
    // Speaker notes may contain private instructions. Keep them in the archive
    // without including them in requests to the translation service.
    return Object.keys(files)
      .filter((name) => SLIDE_PATH.test(name))
      .sort(numericSort)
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
