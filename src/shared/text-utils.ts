export const marker = /⟦\s*(\d+)\s*⟧/gu
export function stripMarkers(text: string) {
  return text.replace(marker, '')
}
export function hasWords(text: string) {
  return /\p{L}/u.test(stripMarkers(text))
}
export function compact(text: string) {
  return text.replace(/\s+/gu, ' ').trim()
}
export function markerList(text: string) {
  return [...text.matchAll(marker)].map((m) => m[1]).join(',')
}
