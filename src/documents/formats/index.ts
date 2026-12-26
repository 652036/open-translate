import type { ArchiveKind } from '../books'
import type { ArchiveAdapter } from './types'
import { docxAdapter } from './docx'
import { epubAdapter } from './epub'
import { pptxAdapter } from './pptx'
import { xlsxAdapter } from './xlsx'

export type { ArchiveAdapter, ArchiveUnit, XmlParser } from './types'

export const archiveAdapters: Record<ArchiveKind, ArchiveAdapter> = {
  epub: epubAdapter,
  docx: docxAdapter,
  pptx: pptxAdapter,
  xlsx: xlsxAdapter,
}
