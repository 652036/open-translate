// Iterate without allocating an array of all lines. Offsets exclude the original line ending.
export type LineEntry = {
  index: number
  start: number
  end: number
  text: string
  eol: string
}

let lineScanCount = 0
let trackLineScans = false

export function measureLineScan<T>(fn: () => T): { value?: T; error?: unknown; lines: number } {
  const prevEnabled = trackLineScans
  const prevCount = lineScanCount
  trackLineScans = true
  lineScanCount = 0
  try {
    return { value: fn(), lines: lineScanCount }
  } catch (error) {
    return { error, lines: lineScanCount }
  } finally {
    trackLineScans = prevEnabled
    lineScanCount = prevCount
  }
}

export function* eachLine(text: string): Generator<LineEntry> {
  let pos = 0
  let index = 0
  let nextLf = text.indexOf('\n', 0)
  let nextCr = text.indexOf('\r', 0)
  while (true) {
    if (nextLf >= 0 && nextLf < pos) nextLf = text.indexOf('\n', pos)
    if (nextCr >= 0 && nextCr < pos) nextCr = text.indexOf('\r', pos)
    const end = nextLf < 0 ? nextCr : nextCr < 0 ? nextLf : Math.min(nextLf, nextCr)
    if (end < 0) {
      if (trackLineScans) lineScanCount++
      yield { index, start: pos, end: text.length, text: text.slice(pos), eol: '' }
      return
    }
    const isCrlf = text.charCodeAt(end) === 13 && text.charCodeAt(end + 1) === 10
    const eol = isCrlf ? '\r\n' : text[end]
    if (trackLineScans) lineScanCount++
    yield { index: index++, start: pos, end, text: text.slice(pos, end), eol }
    pos = end + eol.length
  }
}
