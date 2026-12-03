// The backend of the status page app: one WHATWG fetch handler.
//
// It serves the page HTML, the page CSS and JS (imported as text so the build
// inlines them into this same bundle), the JSON API, and the built-in test
// endpoints the monitors watch. Nothing listens on a TCP port: acde hands every
// same-origin request to this handler.

import pageHtml from './ui/page.html' with { type: 'text' }
import pageCss from './ui/app.css' with { type: 'text' }
import pageJs from './ui/app.js' with { type: 'text' }

import { db, save, newId, verifyPassword, hashPassword, newToken, DEFAULT_ADMIN } from './server/store'
import { TARGETS, respondTarget, targetPath } from './server/targets'
import { startScheduler, runCheck, monitorSummary, MIN_INTERVAL_SEC } from './server/checker'
import { setSelfHandler } from './server/self'

const SESSION_COOKIE = 'kener_session'
const SESSION_TTL_MS = 7 * 24 * 3600e3

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function json(data, init = {}) {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json; charset=utf-8')
  headers.set('cache-control', 'no-store')
  return new Response(JSON.stringify(data), { status: init.status || 200, headers })
}

function text(body, type, status = 200) {
  return new Response(body, {
    status,
    headers: { 'content-type': type, 'cache-control': 'no-store' },
  })
}

function parseCookies(request) {
  const header = request.headers.get('cookie') || ''
  const jar = {}
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    jar[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return jar
}

function sessionOf(request) {
  const token = parseCookies(request)[SESSION_COOKIE]
  if (!token) return null
  const sessions = db().sessions
  const session = sessions[token]
  if (!session) return null
  if (session.expiresAt < Date.now()) {
    delete sessions[token]
    save()
    return null
  }
  return { token, session }
}

async function readJson(request) {
  const type = request.headers.get('content-type') || ''
  if (!type.includes('application/json')) return {}
  try {
    return (await request.json()) || {}
  } catch {
    return {}
  }
}

function clean(value, max = 200) {
  return String(value == null ? '' : value).trim().slice(0, max)
}

function normalizeKind(value) {
  return value === 'internal' ? 'internal' : 'http'
}

/** A monitor address must be reachable and absolute; returns why not, or null. */
function validateUrl(value) {
  const raw = String(value || '').trim()
  if (!raw) return '监控需要一个地址'
  if (raw.startsWith('/')) return null
  if (!/^https?:\/\//i.test(raw)) return '地址要以 http:// 或 https:// 开头'
  try {
    new URL(raw)
    return null
  } catch {
    return '这不是一个合法的地址'
  }
}

const UP_WORDS = new Set(['up', 'ok', 'operational', 'healthy', 'resolved'])
const DOWN_WORDS = new Set(['down', 'major', 'outage', 'critical', 'error'])

function normalizeStatus(value, fallback = 'investigating') {
  const key = clean(value, 40).toLowerCase()
  return key || fallback
}

/* ------------------------------------------------------------------ */
/* Views                                                              */
/* ------------------------------------------------------------------ */

function monitorView(monitor) {
  return monitorSummary(monitor)
}

function incidentView(incident, monitorLookup) {
  const monitor = monitorLookup.get(incident.monitorId)
  return {
    id: incident.id,
    monitorId: incident.monitorId,
    monitorName: (monitor && monitor.name) || incident.monitorName || 'all services',
    title: incident.title,
    message: incident.message,
    impact: incident.impact || 'major',
    status: incident.resolvedAt ? 'resolved' : incident.status || 'investigating',
    source: incident.source || 'manual',
    startedAt: incident.startedAt,
    resolvedAt: incident.resolvedAt || null,
    updates: (incident.updates || []).slice().sort((a, b) => a.at - b.at),
  }
}

function overview(store) {
  const monitors = store.monitors
  const lookup = new Map(monitors.map((monitor) => [monitor.id, monitor]))
  const active = store.incidents.filter((incident) => !incident.resolvedAt)
  const worst = monitors.some((monitor) => monitor.state === 'down')
    ? 'down'
    : monitors.some((monitor) => monitor.state === 'degraded')
      ? 'degraded'
      : 'up'
  return {
    site: store.settings.siteName,
    description: store.settings.siteDescription,
    overviewState: active.length > 0 || worst === 'down' ? 'down' : worst,
    monitors: monitors.map(monitorView),
    incidents: store.incidents
      .slice()
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 40)
      .map((incident) => incidentView(incident, lookup)),
    activeIncidents: active.length,
    generatedAt: Date.now(),
  }
}

/* ------------------------------------------------------------------ */
/* Auth                                                               */
/* ------------------------------------------------------------------ */

function startSession(username) {
  const token = newToken()
  const store = db()
  const now = Date.now()
  for (const [key, session] of Object.entries(store.sessions)) {
    if (session.expiresAt < now) delete store.sessions[key]
  }
  const session = { username, createdAt: now, expiresAt: now + SESSION_TTL_MS }
  store.sessions[token] = session
  save(true)
  return { token, session }
}

function authRequired(request) {
  const found = sessionOf(request)
  if (!found) return { error: json({ error: 'unauthorized', message: '请先登录' }, { status: 401 }) }
  return found
}

function publicAdmin(store) {
  return {
    username: store.admin.username,
    usingDefaultPassword: verifyPassword(DEFAULT_ADMIN.password, store.admin.password),
  }
}

/* ------------------------------------------------------------------ */
/* API                                                                */
/* ------------------------------------------------------------------ */

async function handleApi(request, url, store) {
  const { pathname } = url
  const method = request.method.toUpperCase()

  /* public: the status page and the session probe */
  if (pathname === '/api/status' && method === 'GET') {
    return json(overview(store))
  }

  if (pathname === '/api/admin/session' && method === 'GET') {
    const found = sessionOf(request)
    if (!found) return json({ authenticated: false, loginHint: 'admin / admin123' })
    return json({ authenticated: true, username: found.session.username, admin: publicAdmin(store) })
  }

  if (pathname === '/api/admin/login' && method === 'POST') {
    const body = await readJson(request)
    const username = clean(body.username, 80)
    const password = String(body.password || '')
    if (!username || !password) {
      return json({ error: 'invalid', message: '请输入用户名和密码' }, { status: 400 })
    }
    if (username !== store.admin.username || !verifyPassword(password, store.admin.password)) {
      return json({ error: 'invalid_credentials', message: '用户名或密码不对' }, { status: 401 })
    }
    const { token } = startSession(username)
    return json(
      { ok: true, username, admin: publicAdmin(store) },
      {
        headers: {
          'set-cookie': `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; SameSite=Lax; HttpOnly`,
        },
      },
    )
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    const found = sessionOf(request)
    if (found) {
      delete store.sessions[found.token]
      save(true)
    }
    return json({ ok: true }, { headers: { 'set-cookie': `${SESSION_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly` } })
  }

  /* everything below needs a session */
  const guard = authRequired(request)
  if (guard.error) return guard.error

  if (pathname === '/api/admin/overview' && method === 'GET') {
    return json({ ...overview(store), admin: publicAdmin(store), settings: store.settings })
  }

  if (pathname === '/api/admin/targets' && method === 'GET') {
    return json({ targets: TARGETS.map((target) => ({ ...target, path: targetPath(target.id) })) })
  }

  if (pathname === '/api/admin/password' && method === 'POST') {
    const body = await readJson(request)
    const current = String(body.currentPassword || '')
    const next = String(body.newPassword || '')
    if (!verifyPassword(current, store.admin.password)) {
      return json({ error: 'invalid_credentials', message: '当前密码不对' }, { status: 401 })
    }
    if (next.length < 6) {
      return json({ error: 'weak', message: '新密码至少 6 位' }, { status: 400 })
    }
    store.admin.password = hashPassword(next)
    store.admin.updatedAt = Date.now()
    save(true)
    return json({ ok: true })
  }

  if (pathname === '/api/admin/settings' && method === 'POST') {
    const body = await readJson(request)
    if (typeof body.siteName === 'string') store.settings.siteName = clean(body.siteName, 80) || 'Status'
    if (typeof body.siteDescription === 'string') store.settings.siteDescription = clean(body.siteDescription, 200)
    if (typeof body.flakyEnabled === 'boolean') store.settings.flakyEnabled = body.flakyEnabled
    if (typeof body.autoIncidents === 'boolean') store.settings.autoIncidents = body.autoIncidents
    save(true)
    return json({ ok: true, settings: store.settings })
  }

  /* monitors */
  if (pathname === '/api/monitors' && method === 'GET') {
    return json({ monitors: store.monitors.map(monitorView) })
  }

  if (pathname === '/api/monitors' && method === 'POST') {
    const body = await readJson(request)
    const name = clean(body.name, 80)
    if (!name) return json({ error: 'invalid', message: '请填监控名称' }, { status: 400 })
    const kind = normalizeKind(body.kind)
    const target = clean(body.target, 40) || 'stable'
    // An internal monitor watches one of the app's own test endpoints; the URL is
    // filled in here so every monitor has exactly one address to check.
    let url = clean(body.url, 500)
    if (kind === 'internal') url = url || 'http://acde.local/api/_target/' + target
    const problem = validateUrl(url)
    if (problem) return json({ error: 'invalid', message: problem }, { status: 400 })
    const monitor = {
      id: newId('mon'),
      name,
      kind,
      target,
      url,
      method: clean(body.method, 10).toUpperCase() || 'GET',
      expectedStatus: Math.min(599, Math.max(100, Number(body.expectedStatus) || 200)),
      intervalSec: Math.max(MIN_INTERVAL_SEC, Math.min(3600, Number(body.intervalSec) || 60)),
      timeoutMs: Math.min(60000, Math.max(1000, Number(body.timeoutMs) || 8000)),
      failureThreshold: Math.min(10, Math.max(1, Number(body.failureThreshold) || 2)),
      enabled: body.enabled !== false,
      createdAt: Date.now(),
      state: 'unknown',
      consecutiveFailures: 0,
      lastCheckAt: 0,
      lastOkAt: 0,
      lastLatencyMs: null,
      lastStatus: null,
      lastError: null,
      openIncidentId: null,
      checks: [],
    }
    store.monitors.push(monitor)
    save(true)
    const firstCheck = await runCheck(monitor)
    save(true)
    return json({ ok: true, monitor: monitorView(monitor), firstCheck }, { status: 201 })
  }

  const monitorMatch = pathname.match(/^\/api\/monitors\/([A-Za-z0-9_]+)$/)
  if (monitorMatch) {
    const monitor = store.monitors.find((item) => item.id === monitorMatch[1])
    if (!monitor) return json({ error: 'not_found', message: '没有这个监控' }, { status: 404 })

    if (method === 'GET') {
      return json({ monitor: monitorView(monitor), checks: monitor.checks.slice(-200) })
    }

    if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
      const body = await readJson(request)
      if (typeof body.name === 'string') monitor.name = clean(body.name, 80) || monitor.name
      if (typeof body.kind === 'string') monitor.kind = normalizeKind(body.kind)
      if (typeof body.target === 'string') monitor.target = clean(body.target, 40) || 'stable'
      if (typeof body.url === 'string' && body.url.trim()) {
        const problem = validateUrl(body.url)
        if (problem) return json({ error: 'invalid', message: problem }, { status: 400 })
        monitor.url = clean(body.url, 500)
      }
      if (typeof body.method === 'string') monitor.method = clean(body.method, 10).toUpperCase() || 'GET'
      if (body.expectedStatus != null) {
        monitor.expectedStatus = Math.min(599, Math.max(100, Number(body.expectedStatus) || 200))
      }
      if (body.intervalSec != null) {
        monitor.intervalSec = Math.max(MIN_INTERVAL_SEC, Math.min(3600, Number(body.intervalSec) || 60))
      }
      if (body.timeoutMs != null) monitor.timeoutMs = Math.min(60000, Math.max(1000, Number(body.timeoutMs) || 8000))
      if (body.failureThreshold != null) {
        monitor.failureThreshold = Math.min(10, Math.max(1, Number(body.failureThreshold) || 2))
      }
      if (typeof body.enabled === 'boolean') monitor.enabled = body.enabled
      save(true)
      return json({ ok: true, monitor: monitorView(monitor) })
    }

    if (method === 'DELETE') {
      store.monitors = store.monitors.filter((item) => item.id !== monitor.id)
      store.incidents = store.incidents.filter((incident) => incident.monitorId !== monitor.id)
      save(true)
      return json({ ok: true })
    }
  }

  const runMatch = pathname.match(/^\/api\/monitors\/([A-Za-z0-9_]+)\/check$/)
  if (runMatch && method === 'POST') {
    const monitor = store.monitors.find((item) => item.id === runMatch[1])
    if (!monitor) return json({ error: 'not_found', message: '没有这个监控' }, { status: 404 })
    const result = await runCheck(monitor)
    save(true)
    return json({ ok: true, result, monitor: monitorView(monitor) })
  }

  /* incidents */
  if (pathname === '/api/incidents' && method === 'GET') {
    const lookup = new Map(store.monitors.map((monitor) => [monitor.id, monitor]))
    return json({
      incidents: store.incidents
        .slice()
        .sort((a, b) => b.startedAt - a.startedAt)
        .map((incident) => incidentView(incident, lookup)),
    })
  }

  if (pathname === '/api/incidents' && method === 'POST') {
    const body = await readJson(request)
    const title = clean(body.title, 120)
    if (!title) return json({ error: 'invalid', message: '请填故障标题' }, { status: 400 })
    const status = normalizeStatus(body.status)
    const lookup = new Map(store.monitors.map((monitor) => [monitor.id, monitor]))
    const monitorId = clean(body.monitorId, 40)
    const monitor = store.monitors.find((item) => item.id === monitorId) || null
    const now = Date.now()
    const message = clean(body.message, 1000)
    const incident = {
      id: newId('inc'),
      monitorId: monitor ? monitor.id : '',
      monitorName: monitor ? monitor.name : 'all services',
      title,
      message,
      impact: clean(body.impact, 20) || 'major',
      status,
      source: 'manual',
      startedAt: now,
      resolvedAt: UP_WORDS.has(status) ? now : null,
      updates: [{ id: newId('upd'), at: now, status, message: message || 'Incident recorded.' }],
    }
    if (DOWN_WORDS.has(status) && monitor && !monitor.openIncidentId) monitor.openIncidentId = incident.id
    if (UP_WORDS.has(status) && monitor) monitor.openIncidentId = null
    store.incidents.unshift(incident)
    save(true)
    return json({ ok: true, incident: incidentView(incident, lookup) }, { status: 201 })
  }

  const incidentMatch = pathname.match(/^\/api\/incidents\/([A-Za-z0-9_]+)$/)
  if (incidentMatch) {
    const incident = store.incidents.find((item) => item.id === incidentMatch[1])
    if (!incident) return json({ error: 'not_found', message: '没有这条故障' }, { status: 404 })
    const lookup = new Map(store.monitors.map((monitor) => [monitor.id, monitor]))

    if (method === 'GET') return json({ incident: incidentView(incident, lookup) })

    if (method === 'DELETE') {
      store.incidents = store.incidents.filter((item) => item.id !== incident.id)
      const monitor = store.monitors.find((item) => item.openIncidentId === incident.id)
      if (monitor) monitor.openIncidentId = null
      save(true)
      return json({ ok: true })
    }

    if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
      const body = await readJson(request)
      if (typeof body.title === 'string') incident.title = clean(body.title, 120) || incident.title
      if (typeof body.message === 'string') incident.message = clean(body.message, 1000)
      if (typeof body.impact === 'string') incident.impact = clean(body.impact, 20) || incident.impact
      const now = Date.now()
      if (typeof body.status === 'string' && body.status) {
        const status = normalizeStatus(body.status, incident.status)
        incident.status = status
        const resolved = UP_WORDS.has(status)
        if (resolved && !incident.resolvedAt) {
          incident.resolvedAt = now
          const monitor = store.monitors.find((item) => item.openIncidentId === incident.id)
          if (monitor) monitor.openIncidentId = null
        } else if (!resolved) {
          incident.resolvedAt = null
          if (incident.monitorId) {
            const monitor = store.monitors.find((item) => item.id === incident.monitorId)
            if (monitor) monitor.openIncidentId = incident.id
          }
        }
        incident.updates.push({
          id: newId('upd'),
          at: now,
          status,
          message: clean(body.update, 500) || `Status changed to ${status}.`,
        })
      }
      save(true)
      return json({ ok: true, incident: incidentView(incident, lookup) })
    }
  }

  return json({ error: 'not_found', path: pathname }, { status: 404 })
}

/* ------------------------------------------------------------------ */
/* Entry                                                              */
/* ------------------------------------------------------------------ */

db()
setSelfHandler(handleRequest)
startScheduler()

async function handleRequest(request) {
  const url = new URL(request.url)
  const { pathname } = url
  const store = db()

  try {
    if (pathname.startsWith('/api/_target/')) {
      const id = pathname.slice('/api/_target/'.length)
      const answer = await respondTarget(id)
      return json(answer.body, { status: answer.status })
    }

    if (pathname.startsWith('/api/')) {
      return await handleApi(request, url, store)
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return text('method not allowed', 'text/plain; charset=utf-8', 405)
    }

    if (pathname === '/' || pathname === '/index.html') {
      // Pages can only load modules from the app's own files, so the page script
      // is inlined here instead of being fetched as a separate module.
      return text(pageHtml.replace('/*APP_JS*/', pageJs), 'text/html; charset=utf-8')
    }
    if (pathname === '/app.css') return text(pageCss, 'text/css; charset=utf-8')
    if (pathname === '/app.js') return text(pageJs, 'text/javascript; charset=utf-8')

    return text('not found', 'text/plain; charset=utf-8', 404)
  } catch (error) {
    console.error('[backend] request failed:', error)
    return json({ error: 'internal', message: String((error && error.message) || error) }, { status: 500 })
  }
}

export default {
  fetch: handleRequest,
}

