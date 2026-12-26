import type { Unzipped } from 'fflate'
import {
  type ArchiveAdapter,
  type ArchiveUnit,
  makeElement,
  numericSort,
  ownParagraph,
  tags,
} from './types'

const DOCX_PATH = /^word\/(document|footnotes|endnotes|header\d+|footer\d+)\.xml$/

export const docxAdapter: ArchiveAdapter = {
  paths(files: Unzipped): string[] {
    return Object.keys(files)
      .filter((name) => DOCX_PATH.test(name))
      .sort(numericSort)
  },
  units(doc: Document): ArchiveUnit[] {
    return tags(doc, 'p')
      .filter((el) => el.namespaceURI?.includes('wordprocessingml'))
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
            run.append(makeElement(el, 'br'))
            text.textContent = dst
            run.append(text)
            el.append(run)
          },
        }
      })
  },
}
