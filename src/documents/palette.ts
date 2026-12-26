export type RGB = [number, number, number]
export type LabelPalette = {
  background: string
  foreground: string
  backgroundRgb: RGB
  foregroundRgb: RGB
}

type Swatch = { n: number; r: number; g: number; b: number }
function rgb(swatch: Swatch): RGB {
  return [
    Math.round(swatch.r / swatch.n),
    Math.round(swatch.g / swatch.n),
    Math.round(swatch.b / swatch.n),
  ]
}
function luminance([r, g, b]: RGB) {
  const linear = (channel: number) => {
    const v = channel / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** Estimate flat paper and ink from a bounded sample. Prefer the surrounding
 * edge for paper, and only reuse ink with enough contrast for normal text. */
export function labelPalette(
  image: Pick<ImageData, 'width' | 'height' | 'data'>,
  x: number,
  y: number,
  w: number,
  h: number,
): LabelPalette {
  const { width, height, data } = image
  const colors = new Map<number, Swatch>()
  function sample(dx: number, dy: number, weight = 1) {
    const col = Math.max(0, Math.min(width - 1, Math.floor(x + dx)))
    const row = Math.max(0, Math.min(height - 1, Math.floor(y + dy)))
    const index = (row * width + col) * 4
    const r = data[index],
      g = data[index + 1],
      b = data[index + 2]
    const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4)
    const bin = colors.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    bin.n += weight
    bin.r += r * weight
    bin.g += g * weight
    bin.b += b * weight
    colors.set(key, bin)
  }
  const nx = Math.min(32, Math.max(1, Math.ceil(w)))
  const ny = Math.min(12, Math.max(1, Math.ceil(h)))
  for (let i = 0; i < nx; i++) {
    const dx = ((i + 0.5) * w) / nx
    sample(dx, -1, 2)
    sample(dx, h + 1, 2)
    for (let j = 0; j < ny; j++) sample(dx, ((j + 0.5) * h) / ny)
  }
  const ranked = Array.from(colors.values()).sort((a, b) => b.n - a.n)
  const paper = rgb(ranked[0])
  const level = luminance(paper)
  const ink = ranked.slice(1, 12).find((color) => {
    if (color.n < 3) return false
    const v = luminance(rgb(color))
    return (Math.max(level, v) + 0.05) / (Math.min(level, v) + 0.05) >= 4.5
  })
  const inkRgb: RGB = ink ? rgb(ink) : level > 0.18 ? [0, 0, 0] : [255, 255, 255]
  const css = (c: RGB) => 'rgb(' + c.join(',') + ')'
  return {
    background: css(paper),
    foreground: ink ? css(inkRgb) : level > 0.18 ? '#000' : '#fff',
    backgroundRgb: paper,
    foregroundRgb: inkRgb,
  }
}
