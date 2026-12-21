export function createScriptUpdater(options: {
  key: string
  name: string
  namespace: string
  version: string
  metaURL: string
  downloadURL: string
}): {
  start(changed: () => void, found: (version: string) => void): void
  state(): {
    version: string
    available: string
    status: 'idle' | 'checking' | 'checked' | 'offline' | 'error'
    next: number
  }
  check(): Promise<void>
  downloadURL: string
}
