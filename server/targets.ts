// Built-in test endpoints the monitors can watch, so the app has something to
// monitor on a clean machine without any external service.

import { db } from './store'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const TARGETS = [
  {
    id: 'stable',
    path: '/api/_target/stable',
    label: '内置测试接口 · 稳定',
    detail: '始终返回 200，用来验证监控、可用率与状态页。',
  },
  {
    id: 'flaky',
    path: '/api/_target/flaky',
    label: '内置测试接口 · 不稳定',
    detail: '每 60 秒里有 20 秒返回 503，用来自动触发故障。',
  },
  {
    id: 'fail',
    path: '/api/_target/fail',
    label: '内置测试接口 · 故障',
    detail: '始终返回 503，用来验证故障登记与状态页。',
  },
  {
    id: 'slow',
    path: '/api/_target/slow',
    label: '内置测试接口 · 慢响应',
    detail: '约 1.2 秒后返回 200，用来观察响应时间。',
  },
]

export function targetById(id) {
  return TARGETS.find((target) => target.id === id) || null
}

/** The flaky target is down for the last third of every minute. */
export function flakyDown() {
  const settings = db().settings
  if (settings.flakyEnabled === false) return false
  const phase = Math.floor(Date.now() / 1000) % 60
  return phase >= 40
}

/** Answer one built-in target. Returns a plain { status, body } shape. */
export async function respondTarget(id) {
  if (id === 'stable') return { status: 200, body: { ok: true, target: 'stable' } }
  if (id === 'flaky') {
    const down = flakyDown()
    return {
      status: down ? 503 : 200,
      body: { ok: !down, target: 'flaky', window: down ? 'down' : 'up' },
    }
  }
  if (id === 'fail') return { status: 503, body: { ok: false, target: 'fail' } }
  if (id === 'slow') {
    await sleep(1200)
    return { status: 200, body: { ok: true, target: 'slow', delayedMs: 1200 } }
  }
  return { status: 404, body: { ok: false, error: 'unknown target' } }
}

export function targetPath(id) {
  return '/api/_target/' + id
}
