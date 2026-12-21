export function parsePageRange(spec: string, total: number): number[] {
  if (!Number.isInteger(total) || total < 1) throw new Error('pageRange')
  const trimmed = spec.trim()
  if (!trimmed) return Array.from({ length: total }, (_, i) => i + 1)
  const parts = trimmed.split(/[,，]/)
  const pages = new Set<number>()
  for (const raw of parts) {
    const token = raw.trim()
    if (!token) throw new Error('pageRange')
    const range = token.match(/^(\d+)\s*[-–—~]\s*(\d+)$/)
    if (range) {
      const start = Number(range[1])
      const end = Number(range[2])
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 1 ||
        end > total ||
        start > end
      )
        throw new Error('pageRange')
      for (let n = start; n <= end; n++) pages.add(n)
      continue
    }
    if (!/^\d+$/.test(token)) throw new Error('pageRange')
    const page = Number(token)
    if (!Number.isSafeInteger(page) || page < 1 || page > total) throw new Error('pageRange')
    pages.add(page)
  }
  if (!pages.size) throw new Error('pageRange')
  return Array.from(pages).sort((a, b) => a - b)
}

export function parseAllowedRange(spec: string, allowed: number[]): number[] {
  if (!allowed.length) throw new Error('pageRange')
  const trimmed = spec.trim()
  if (!trimmed) return allowed.slice()
  const max = allowed[allowed.length - 1]
  const parsed = parsePageRange(trimmed, max)
  const set = new Set(allowed)
  if (parsed.some((n) => !set.has(n))) throw new Error('pageRange')
  return parsed
}

export function formatPageRange(pages: number[]): string {
  if (!pages.length) return ''
  const sorted = Array.from(new Set(pages)).sort((a, b) => a - b)
  const chunks: string[] = []
  let start = sorted[0],
    prev = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]
    if (cur === prev + 1) {
      prev = cur
      continue
    }
    chunks.push(start === prev ? String(start) : `${start}-${prev}`)
    start = prev = cur
  }
  chunks.push(start === prev ? String(start) : `${start}-${prev}`)
  return chunks.join(', ')
}
