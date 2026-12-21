interface GMResponse {
  status: number
  responseText: string
  response?: ArrayBuffer | string
  responseHeaders?: string
  finalUrl?: string
}
declare function GM_xmlhttpRequest(options: {
  url: string
  method: string
  headers?: Record<string, string>
  data?: string
  responseType: 'text' | 'arraybuffer'
  anonymous: boolean
  fetch?: boolean
  redirect: 'error' | 'follow'
  timeout: number
  onload: (response: GMResponse) => void
  onerror: () => void
  ontimeout: () => void
  onabort: () => void
}): { abort?: () => void }
declare function GM_getValue(name: string, fallback?: string): string | undefined
declare function GM_getTabs(callback: (tabs: Record<string, unknown>) => void): void
declare function GM_saveTab(tab: object): void
declare function GM_listValues(): string[]
declare function GM_deleteValue(name: string): void
declare function GM_setValue(name: string, value: string): void
declare function GM_addValueChangeListener(
  name: string,
  listener: (key: string, oldValue: unknown, newValue: unknown, remote: boolean) => void,
): number
declare function GM_registerMenuCommand(label: string, callback: () => void): string | number
declare module '*.css' {
  const text: string
  export default text
}
declare const __OT_VERSION__: string
declare const __OT_UPDATE__: {
  name: string
  namespace: string
  version: string
  metaURL: string
  downloadURL: string
}
declare const __OT_SPEECH_WORKER__: {
  url: string
  size: number
  sha256: string
}
