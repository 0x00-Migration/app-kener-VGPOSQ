// The checker: runs each enabled monitor on its own interval, stores the result,
// moves the monitor between up/down, and opens/closes incidents automatically.

import { db, save, newId } from './store'
import { isSelfUrl, selfPath, requestSelf } from './self'

export const MIN_INTERVAL_SEC = 5

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Turn a check into the compact tuple [ts, ok(0|1), status, latencyMs]. */
function record(monitor, ts, ok, status, latencyMs) {
  monitor.checks.push([ts, ok ? 1 : 0, status, Math.round(latencyMs)])
  const settings = db().settings
  const cutoff = ts - settings.retentionHours * 3600e3
  const max = settings.maxChecksPerMonitor
  if (monitor.checks.length > max * 2) {
    const kept = monitor.checks.filter((entry) => entry[0] >= cutoff)
    monitor.checks = kept.slice(Math.max(0, kept.length - max))
  } else if (monitor.checks.length > max) {
    monitor.checks = monitor.checks.slice(monitor.checks.length - max)
  }
}

async function performCheck(monitor) {
  const started = Date.now()
  const url = String(monitor.url || '')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, monitor.timeoutMs || 8000))
  try {
    // A URL that points at this app cannot be fetched over the network (the
    // backend has no TCP port), so it is served in process instead.
    if (isSelfUrl(url)) {
      const response = await requestSelf(selfPath(url), { method: monitor.method || 'GET' })
      try {
        await response.arrayBuffer()
      } catch {}
      return { status: response.status, latencyMs: Date.now() - started, error: null }
    }
    const response = await fetch(url, {
      method: monitor.method || 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'acde-status-monitor/1.0' },
    })
    // Drain the body so the connection is reusable, then drop it.
    try {
      await response.arrayBuffer()
    } catch {}
    return { status: response.status, latencyMs: Date.now() - started, error: null }
  } catch (error) {
    return {
      status: 0,
      latencyMs: Date.now() - started,
      error: error && error.name === 'AbortError' ? 'timeout' : String((error && error.message) || error),
    }
  } finally {
    clearTimeout(timeout)
  }
}

function openIncident(monitor, status, now) {
  const incident = {
    id: newId('inc'),
    monitorId: monitor.id,
    monitorName: monitor.name,
    title: `${monitor.name} 检测失败`,
    message: status === 0 ? '请求没有拿到响应（超时或连接失败）。' : `接口返回 HTTP ${status}。`,
    impact: 'major',
    status: 'investigating',
    source: 'auto',
    startedAt: now,
    resolvedAt: null,
    updates: [
      {
        id: newId('upd'),
        at: now,
        status: 'investigating',
        message: `自动检测连续失败 ${monitor.consecutiveFailures} 次，已自动登记故障。`,
      },
    ],
  }
  db().incidents.unshift(incident)
  return incident
}

function resolveAutoIncident(incident, now) {
  if (!incident || incident.resolvedAt) return
  incident.status = 'resolved'
  incident.resolvedAt = now
  incident.updates.push({
    id: newId('upd'),
    at: now,
    status: 'resolved',
    message: '自动检测已恢复，故障自动关闭。',
  })
}

/** Run one check for a monitor and fold the result into its state. */
export async function runCheck(monitor, options = {}) {
  const now = Date.now()
  const { okStatus } = options
  const expected = Number(monitor.expectedStatus || 200)
  let result
  try {
    result = await performCheck(monitor)
  } catch (error) {
    result = { status: 0, latencyMs: 0, error: String((error && error.message) || error) }
  }
  const ok = okStatus === undefined ? result.status === expected : Boolean(okStatus)
  const ts = Date.now()
  record(monitor, ts, ok, result.status, result.latencyMs)

  monitor.lastCheckAt = ts
  monitor.lastStatus = result.status
  monitor.lastLatencyMs = result.latencyMs
  monitor.lastError = result.error || null

  const settings = db().settings
  if (ok) {
    monitor.consecutiveFailures = 0
    monitor.state = 'up'
    monitor.lastOkAt = ts
    if (monitor.openIncidentId) {
      const incident = db().incidents.find((item) => item.id === monitor.openIncidentId)
      if (incident && incident.source === 'auto') resolveAutoIncident(incident, ts)
      monitor.openIncidentId = null
    }
  } else {
    monitor.consecutiveFailures = (monitor.consecutiveFailures || 0) + 1
    const threshold = Math.max(1, Number(monitor.failureThreshold || 2))
    if (monitor.consecutiveFailures >= threshold) {
      const wasDown = monitor.state === 'down'
      monitor.state = 'down'
      monitor.lastDownAt = ts
      if (!wasDown && settings.autoIncidents !== false && !monitor.openIncidentId) {
        const incident = openIncident(monitor, result.status, ts)
        monitor.openIncidentId = incident.id
      }
    } else {
      monitor.state = 'degraded'
    }
  }
  save()
  return { ok, status: result.status, latencyMs: result.latencyMs, error: result.error || null, at: ts }
}

let scheduler = null

function tick() {
  const now = Date.now()
  for (const monitor of db().monitors) {
    if (!monitor.enabled) continue
    const interval = Math.max(MIN_INTERVAL_SEC, Number(monitor.intervalSec || 60)) * 1000
    // A monitor that never ran gets its first check right away, so a freshly
    // opened app already has something to show on the status page.
    const due = !monitor.lastCheckAt || now - monitor.lastCheckAt >= interval
    if (!due) continue
    if (monitor.checking) continue
    monitor.checking = true
    const finished = () => {
      monitor.checking = false
    }
    runCheck(monitor).then(finished, finished)
  }
}

/** Check every second for monitors whose interval elapsed. */
export function startScheduler() {
  if (scheduler) return scheduler
  scheduler = setInterval(tick, 1000)
  tick()
  return scheduler
}

export function stopScheduler() {
  if (scheduler) {
    clearInterval(scheduler)
    scheduler = null
  }
}

/* ------------------------------------------------------------------ */
/* Availability helpers                                               */
/* ------------------------------------------------------------------ */

export function availability(monitor, hours) {
  const since = Date.now() - hours * 3600e3
  let total = 0
  let ok = 0
  for (const entry of monitor.checks) {
    if (entry[0] < since) continue
    total++
    if (entry[1]) ok++
  }
  return {
    hours,
    total,
    ok,
    failed: total - ok,
    percent: total === 0 ? null : Math.round((ok / total) * 10000) / 100,
  }
}

/** Uptime per day for the last `days` days, oldest first (null = no data). */
export function dailyUptime(monitor, days = 30) {
  const now = new Date()
  const buckets = []
  for (let index = days - 1; index >= 0; index--) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - index)
    buckets.push({ date: day.toISOString().slice(0, 10), total: 0, ok: 0 })
  }
  const byDate = new Map(buckets.map((bucket) => [bucket.date, bucket]))
  for (const entry of monitor.checks) {
    const date = new Date(entry[0]).toISOString().slice(0, 10)
    const bucket = byDate.get(date)
    if (!bucket) continue
    bucket.total++
    if (entry[1]) bucket.ok++
  }
  return buckets.map((bucket) => ({
    date: bucket.date,
    total: bucket.total,
    percent: bucket.total === 0 ? null : Math.round((bucket.ok / bucket.total) * 1000) / 10,
  }))
}

/** The last `count` checks as bars, oldest first. */
export function recentBars(monitor, count = 60) {
  const slice = monitor.checks.slice(Math.max(0, monitor.checks.length - count))
  const bars = slice.map((entry) => ({ at: entry[0], ok: entry[1] === 1, status: entry[2], ms: entry[3] }))
  while (bars.length < count) bars.unshift(null)
  return bars
}

export function monitorSummary(monitor) {
  return {
    id: monitor.id,
    name: monitor.name,
    kind: monitor.kind,
    target: monitor.target || null,
    url: monitor.url || '',
    method: monitor.method || 'GET',
    expectedStatus: monitor.expectedStatus,
    intervalSec: monitor.intervalSec,
    timeoutMs: monitor.timeoutMs,
    failureThreshold: monitor.failureThreshold,
    enabled: monitor.enabled !== false,
    createdAt: monitor.createdAt,
    state: monitor.state || 'unknown',
    openIncidentId: monitor.openIncidentId || null,
    lastCheckAt: monitor.lastCheckAt || 0,
    lastOkAt: monitor.lastOkAt || 0,
    lastStatus: monitor.lastStatus ?? null,
    lastLatencyMs: monitor.lastLatencyMs ?? null,
    lastError: monitor.lastError || null,
    consecutiveFailures: monitor.consecutiveFailures || 0,
    uptime: {
      h24: availability(monitor, 24),
      d7: availability(monitor, 24 * 7),
      d30: availability(monitor, 24 * 30),
    },
    daily: dailyUptime(monitor, 30),
    bars: recentBars(monitor, 60),
  }
}

export { sleep }
