// Reaching the app's own backend from inside the backend.
//
// A Dopame app's backend opens no TCP port: the runtime hands it the same-origin
// requests directly. So a monitor that watches one of this app's own endpoints
// must be served in process, not over a socket. server.ts registers its handler
// here once and the checker calls it for self paths.

let handler = null

export function setSelfHandler(fn) {
  handler = fn
}

/** Is this URL meant for this app itself? */
export function isSelfUrl(raw) {
  const value = String(raw || '').trim()
  if (!value) return false
  if (value.startsWith('/')) return true
  if (!/^https?:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase()
    if (host === 'acde.local') return true
    const selfPort = String(process.env.PORT || 3000)
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
    return loopback && (!url.port || url.port === selfPort)
  } catch {
    return false
  }
}

/** The path (+ query) a self URL stands for. */
export function selfPath(raw) {
  const value = String(raw || '').trim()
  if (value.startsWith('/')) return value
  const url = new URL(value)
  return url.pathname + url.search
}

/** Serve a request in process. Throws when no handler is registered yet. */
export async function requestSelf(pathAndQuery, options = {}) {
  if (!handler) throw new Error('the app backend is not ready yet')
  const request = new Request('http://acde.local' + pathAndQuery, {
    method: options.method || 'GET',
    headers: { 'x-monitor': 'self' },
  })
  return handler(request)
}
