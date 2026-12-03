// Persistent store for the status page app.
// One JSON document inside the app's private data directory (ACDE_APP_DATA):
// it survives restarts and never leaves the machine.
//
// Checks are kept as compact tuples [timestamp, ok(0|1), status, latencyMs] so a
// week of history for a handful of monitors stays small.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

export const dataDir = process.env.ACDE_APP_DATA || path.join(os.tmpdir(), 'acde-status')
const dataFile = path.join(dataDir, 'data.json')
const tmpFile = dataFile + '.tmp'

export function newId(prefix) {
  return prefix + '_' + randomBytes(6).toString('hex')
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(String(password), salt, 32).toString('hex')
  return 'scrypt$' + salt + '$' + hash
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false
  const parts = stored.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  try {
    const calc = scryptSync(String(password), parts[1], 32)
    const known = Buffer.from(parts[2], 'hex')
    return known.length === calc.length && timingSafeEqual(known, calc)
  } catch {
    return false
  }
}

export function newToken() {
  return randomBytes(24).toString('hex')
}

export const DEFAULT_ADMIN = { username: 'admin', password: 'admin123' }

function defaultSettings() {
  return {
    retentionHours: 168,
    maxChecksPerMonitor: 20000,
    autoIncidents: true,
    flakyEnabled: true,
    siteName: 'Kener Status',
    siteDescription: '服务可用率与故障记录',
  }
}

function defaults() {
  const now = Date.now()
  return {
    version: 2,
    createdAt: now,
    admin: { username: DEFAULT_ADMIN.username, password: hashPassword(DEFAULT_ADMIN.password), updatedAt: now },
    sessions: {},
    monitors: [
      {
        id: newId('mon'),
        name: '演示监控 · 内置测试接口',
        kind: 'http',
        target: 'stable',
        url: 'http://acde.local/api/_target/stable',
        method: 'GET',
        expectedStatus: 200,
        intervalSec: 15,
        timeoutMs: 8000,
        failureThreshold: 2,
        enabled: true,
        createdAt: now,
        state: 'unknown',
        consecutiveFailures: 0,
        lastCheckAt: 0,
        lastOkAt: 0,
        lastLatencyMs: null,
        lastStatus: null,
        lastError: null,
        openIncidentId: null,
        checks: [],
      },
    ],
    incidents: [],
    settings: defaultSettings(),
  }
}

let loaded = null

export function db() {
  if (loaded) return loaded
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    if (fs.existsSync(dataFile)) {
      const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
      parsed.sessions = parsed.sessions || {}
      parsed.monitors = Array.isArray(parsed.monitors) ? parsed.monitors : []
      parsed.incidents = Array.isArray(parsed.incidents) ? parsed.incidents : []
      parsed.settings = Object.assign(defaultSettings(), parsed.settings || {})
      parsed.admin = parsed.admin || defaults().admin
      for (const monitor of parsed.monitors) {
        if (!Array.isArray(monitor.checks)) monitor.checks = []
        if (typeof monitor.consecutiveFailures !== 'number') monitor.consecutiveFailures = 0
        if (!monitor.state) monitor.state = 'unknown'
        monitor.openIncidentId = monitor.openIncidentId ?? null
        // Documents from before the check rewrite kept the target id but no URL;
        // every monitor now has one address, so fill it in.
        if (!monitor.url) {
          const target = monitor.target || 'stable'
          monitor.url = 'http://acde.local/api/_target/' + target
          if (!monitor.target) monitor.target = target
        }
        if (!monitor.kind) monitor.kind = 'http'
        // `checking` is a lock that only means something inside the running
        // process. If the app was closed in the middle of a check it stays true
        // in the file, which would keep that monitor from ever checking again.
        monitor.checking = false
      }
      loaded = parsed
    }
  } catch (error) {
    console.error('[store] could not read data.json, starting fresh:', error && error.message)
    loaded = null
  }
  if (!loaded) loaded = defaults()
  return loaded
}

let timer = null
const DEBOUNCE_MS = 1500

export function save(immediate = false) {
  if (immediate) {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    flush()
    return
  }
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    flush()
  }, DEBOUNCE_MS)
  if (timer.unref) timer.unref()
}

function flush() {
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    // `checking` is a per-process lock; it must never reach the file.
    const body = JSON.stringify(db(), (key, value) => (key === 'checking' ? undefined : value))
    fs.writeFileSync(tmpFile, body)
    fs.renameSync(tmpFile, dataFile)
  } catch (error) {
    console.error('[store] could not write data.json:', error && error.message)
  }
}

process.on('exit', () => {
  if (timer) flush()
})
process.on('SIGTERM', () => {
  flush()
  process.exit(0)
})
process.on('SIGINT', () => {
  flush()
  process.exit(0)
})
