// Only check metadata. Installation uses the manager's built-in update flow.
// Never load code or an installation URL from a response.
export function createScriptUpdater({ key, name, namespace, version, metaURL, downloadURL }) {
  const interval = 12 * 60 * 60 * 1000
  const timeout = 15000
  const claimKey = key + '.claim'
  const parts = version.split('.').map(Number)
  let timer, flight, changed, found
  let unavailable = false
  let retryAfter = 0

  function valid(value) {
    return (
      typeof value === 'string' &&
      /^\d{1,8}(?:\.\d{1,8}){2,3}$/.test(value) &&
      value.split('.').length === parts.length
    )
  }
  function newer(value) {
    if (!valid(value)) return false
    const next = value.split('.').map(Number)
    const difference = parts.findIndex((n, i) => n !== next[i])
    return difference >= 0 && next[difference] > parts[difference]
  }

  function parse(response) {
    const text = response?.responseText
    if (response?.status !== 200 || typeof text !== 'string' || text.length > 16384) return
    if (response.finalUrl) {
      // GitHub can redirect a private raw file to a short-lived signed URL.
      // Never retain that URL, expose it to the page or use it for installation.
      const url = new URL(response.finalUrl)
      const target = url.origin + url.pathname
      const raw = metaURL
        .replace('https://github.com/', 'https://raw.githubusercontent.com/')
        .replace('/raw/', '/')
      if (target !== metaURL && target !== raw && target !== raw.replace('/refs/heads/', '/')) return
    }
    const lines = text.trim().split(/\r?\n/)
    if (lines.shift() !== '// ==UserScript==' || lines.pop() !== '// ==/UserScript==') return
    const fields = new Map()
    for (const line of lines) {
      const match = /^\/\/\s+@(\S+)(?:\s+(.+))?$/.exec(line)
      if (!match) return
      const [, field, value] = match
      if (!['namespace', 'name', 'version', 'updateURL', 'downloadURL'].includes(field)) continue
      if (fields.has(field)) return
      fields.set(field, value)
    }
    const latest = fields.get('version')
    if (
      fields.get('name') === name &&
      fields.get('namespace') === namespace &&
      fields.get('updateURL') === metaURL &&
      fields.get('downloadURL') === downloadURL &&
      valid(latest)
    )
      return latest
  }

  function fetchVersion() {
    return new Promise((resolve) => {
      // Some managers ignore their timeout in fetch mode.
      let handle,
        done = false
      const guard = setTimeout(() => {
        finish()
        try {
          handle?.abort?.()
        } catch {
          /* already closed */
        }
      }, timeout + 1000)
      function finish(response) {
        if (done) return
        done = true
        clearTimeout(guard)
        try {
          resolve(parse(response))
        } catch {
          resolve()
        }
      }
      try {
        handle = GM_xmlhttpRequest({
          method: 'GET',
          url: metaURL,
          responseType: 'text',
          // Use the manager's existing GitHub session, never a translation
          // credential, report token, page URL or user-configurable mirror.
          anonymous: false,
          fetch: true,
          redirect: 'follow',
          timeout,
          headers: { 'Cache-Control': 'no-cache' },
          onload: finish,
          onerror: () => finish(),
          onabort: () => finish(),
          ontimeout: () => finish(),
        })
      } catch {
        finish()
      }
    })
  }

  function save(record) {
    GM_setValue(key, JSON.stringify(record))
  }
  function read() {
    const value = GM_getValue(key, '')
    let data
    try {
      data = JSON.parse(value)
    } catch {
      // Missing or corrupt storage: start a fresh interval.
    }
    const now = Date.now()
    if (!Number.isSafeInteger(data?.at) || data.at < 0 || data.at > now) {
      data = { at: now }
      save(data)
    }
    return data
  }
  function state() {
    try {
      const { at, latest, failed } = read()
      let status = valid(latest) ? 'checked' : 'idle'
      if (unavailable || failed) status = 'error'
      if (navigator.onLine === false) status = 'offline'
      if (flight) status = 'checking'
      return {
        version,
        available: newer(latest) ? latest : '',
        status,
        next: at + interval,
      }
    } catch {
      return { version, status: 'error', available: '', next: 0 }
    }
  }
  function schedule() {
    clearTimeout(timer)
    if (flight || navigator.onLine === false) return
    const next = state().next
    if (!next || unavailable) return
    const delay = Math.max(next, retryAfter) - Date.now()
    if (delay > 0) timer = setTimeout(schedule, delay)
    else check(false)
  }

  async function run(manual) {
    const previous = read()
    if (!manual && previous.at + interval > Date.now()) return
    if (previous.pending && Date.now() - previous.at < timeout + 1000) return
    // A busy manager can deliver simultaneous writes in a different order
    // in each tab. Give the visible tab a head start and spread out retries.
    if (!manual) {
      const delay = (document.hidden ? 1200 : 0) + Math.floor(Math.random() * 500)
      await new Promise((resolve) => setTimeout(resolve, delay))
      if (read().at !== previous.at) return
    }
    // Publish a claim before starting, then recheck ownership and the due time.
    const claim = Date.now() + '-' + Math.random()
    GM_setValue(claimKey, claim)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const current = read()
    if (GM_getValue(claimKey) !== claim || current.at !== previous.at) {
      // The other tab may close before starting, or still be settling its claim.
      retryAfter = Date.now() + 1800 + Math.floor(Math.random() * 3000)
      return
    }
    if (navigator.onLine === false) return
    retryAfter = 0
    const at = Date.now()
    // Persist the attempt before I/O so closing the tab or a failed private
    // request won't cause one request per navigation.
    save({ at, latest: current.latest, pending: true })
    const latest = await fetchVersion()
    if (read().at !== at) return
    if (!latest) return save({ at, latest: current.latest, failed: true })
    save({ at, latest })
    if (!manual && newer(latest) && latest !== current.latest) found?.(latest)
  }
  function check(manual = true) {
    if (flight) return flight
    unavailable = false
    flight = run(manual)
      .catch(() => {
        unavailable = true
      })
      .finally(() => {
        flight = undefined
        schedule()
        changed?.()
      })
    changed?.()
    return flight
  }
  function start(onChange, onFound) {
    if (window.top !== window || changed) return
    changed = onChange
    found = onFound
    if (typeof GM_addValueChangeListener === 'function') {
      try {
        // Subscribe to both keys for managers that only synchronize observed values.
        GM_addValueChangeListener(claimKey, () => {})
        GM_addValueChangeListener(key, (_key, _old, _next, remote) => {
          if (remote) {
            schedule()
            changed()
          }
        })
      } catch {
        // Some managers implement only the synchronous value API.
      }
    }
    window.addEventListener('pageshow', schedule)
    window.addEventListener('online', () => {
      schedule()
      changed()
    })
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) schedule()
    })
    schedule()
  }
  return { start, state, check, downloadURL }
}
