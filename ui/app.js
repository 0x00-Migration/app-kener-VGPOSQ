// The page: a plain ES module served by the backend at /app.js.
// Two views share one fetch helper against the backend's JSON API.

const state = {
  view: 'status',
  session: { authenticated: false },
  overview: null,
  targets: [],
  timer: null,
  busy: false,
}

const q1 = (selector, root = document) => root.querySelector(selector)
const qa = (selector, root = document) => Array.from(root.querySelectorAll(selector))

function el(tag, attrs, ...children) {
  const node = document.createElement(tag)
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue
      if (key === 'class') node.className = value
      else if (key === 'text') node.textContent = value
      else if (key === 'html') node.innerHTML = value
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
      else if (key === 'dataset') for (const [dataKey, dataValue] of Object.entries(value)) node.dataset[dataKey] = dataValue
      else node.setAttribute(key, value === true ? '' : String(value))
    }
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

let fieldSeq = 0

/** A labelled field: the <label for> points at the control, so screen readers
 *  (and the test locators' getByLabel) find it. */
function field(labelText, control, attrs = {}) {
  if (!control.id) control.id = 'f' + ++fieldSeq
  const wrap = el(
    'div',
    { class: 'field', ...attrs },
    el('label', { for: control.id, text: labelText }),
    control,
  )
  return wrap
}

async function api(path, options = {}) {  const init = { method: options.method || 'GET', headers: {} }
  if (options.body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(options.body)
  }
  const response = await fetch(path, init)
  const type = response.headers.get('content-type') || ''
  const data = type.includes('application/json') ? await response.json() : { message: await response.text() }
  if (!response.ok) {
    const error = new Error(data.message || data.error || '请求失败')
    error.status = response.status
    error.data = data
    throw error
  }
  return data
}

let toastTimer = null
function toast(message) {
  const node = q1('#toast')
  node.textContent = message
  node.hidden = false
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    node.hidden = true
  }, 2600)
}

function timeAgo(ms) {
  if (!ms) return '从未'
  const diff = Date.now() - ms
  if (diff < 5000) return '刚刚'
  const seconds = Math.floor(diff / 1000)
  if (seconds < 60) return seconds + ' 秒前'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes + ' 分钟前'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时前'
  return Math.floor(hours / 24) + ' 天前'
}

function fmtTime(ms) {
  if (!ms) return '—'
  const date = new Date(ms)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function stateLabel(value) {
  return { up: '正常', down: '故障', degraded: '抖动', unknown: '待检测' }[value] || value || '未知'
}

function percent(value) {
  return value == null ? '—' : value.toFixed(2) + '%'
}

function pill(value, label) {
  return el('span', { class: 'pill ' + (value || 'unknown'), text: label || stateLabel(value) })
}

/* ------------------------------------------------------------------ */
/* Status view                                                        */
/* ------------------------------------------------------------------ */

function renderBars(bars) {
  // Decorative: 60 little bars would otherwise flood the text of the card.
  return el(
    'div',
    { class: 'bars', 'aria-hidden': 'true' },
    bars.map((bar) => {
      if (!bar) return el('div', { class: 'bar empty' })
      const cls = bar.ok ? 'bar ok' : 'bar bad'
      return el('div', { class: cls, title: `${fmtTime(bar.at)} · HTTP ${bar.status} · ${bar.ms}ms` })
    }),
  )
}

function renderDaily(daily) {
  const days = Array.isArray(daily) ? daily : []
  if (!days.length) return null
  return el(
    'div',
    { class: 'daily', 'aria-hidden': 'true' },
    days.map((day) => {
      const level = day.percent == null ? 'none' : day.percent >= 100 ? 'full' : day.percent > 0 ? 'part' : 'zero'
      const label = day.percent == null ? '无检测' : day.percent.toFixed(1) + '%'
      return el('span', { class: 'day ' + level, title: `${day.date} · ${label} · ${day.total} 次检测` })
    }),
  )
}

function monitorCard(monitor) {
  const uptime = monitor.uptime || {}
  return el(
    'div',
    { class: 'monitor', dataset: { monitor: monitor.id } },
    el(
      'div',
      { class: 'monitor-head' },
      el('span', { class: 'monitor-name', text: monitor.name }),
      pill(monitor.state),
      el('span', { class: 'pill', text: monitor.kind === 'internal' ? '内置测试接口' : 'HTTP' }),
      !monitor.enabled ? el('span', { class: 'pill', text: '已暂停' }) : null,
      el('span', { class: 'spacer' }),
      el('span', {
        class: 'meta',
        text: `上次检测 ${timeAgo(monitor.lastCheckAt)} · ${monitor.lastLatencyMs == null ? '—' : monitor.lastLatencyMs + 'ms'} · 间隔 ${monitor.intervalSec}s`,
      }),
    ),
    el('div', {
      class: 'meta mono',
      text: monitor.kind === 'internal' ? 'GET /api/_target/' + (monitor.target || 'stable') : `${monitor.method} ${monitor.url || '(未填地址)'}`,
    }),
    renderBars(monitor.bars || []),
    el(
      'div',
      { class: 'uptime' },
      el('span', {}, '24 小时 ', el('b', { text: percent(uptime.h24 && uptime.h24.percent) })),
      el('span', {}, '7 天 ', el('b', { text: percent(uptime.d7 && uptime.d7.percent) })),
      el('span', {}, '30 天 ', el('b', { text: percent(uptime.d30 && uptime.d30.percent) })),
      el('span', { class: 'hint', text: `共 ${(uptime.d30 && uptime.d30.total) || 0} 次检测` }),
    ),
    renderDaily(monitor.daily),
    monitor.lastError ? el('div', { class: 'meta', text: '最近错误：' + monitor.lastError }) : null,
  )
}

function incidentRow(incident, options = {}) {
  const children = [
    el(
      'div',
      { class: 'incident-head' },
      el('span', { class: 'incident-title', text: incident.title }),
      el('span', { class: 'pill ' + (incident.resolvedAt ? 'resolved' : 'down'), text: incident.resolvedAt ? '已恢复' : '进行中' }),
      el('span', { class: 'pill', text: incident.impact }),
      el('span', { class: 'pill', text: incident.source === 'auto' ? '自动检测' : '手动登记' }),
      el('span', { class: 'meta spacer', text: `${fmtTime(incident.startedAt)}${incident.resolvedAt ? ' → ' + fmtTime(incident.resolvedAt) : ''}` }),
    ),
    el('div', { class: 'meta', text: incident.monitorName || '全部服务' }),
  ]
  if (incident.message) children.push(el('div', { class: 'incident-msg', text: incident.message }))
  if (incident.updates && incident.updates.length) {
    children.push(
      el(
        'ul',
        { class: 'updates' },
        incident.updates.map((update) => el('li', { text: `${fmtTime(update.at)} · ${update.status} · ${update.message}` })),
      ),
    )
  }
  if (options.actions) children.push(options.actions)
  return el('div', { class: 'incident', dataset: { incident: incident.id } }, children)
}

function renderStatus() {
  const view = q1('#view-status')
  const data = state.overview
  view.replaceChildren()
  if (!data) {
    view.append(el('div', { class: 'panel' }, el('p', { class: 'empty', text: '正在加载状态…' })))
    return
  }

  const banner =
    data.overviewState === 'up'
      ? { cls: 'up', text: '所有服务运行正常' }
      : data.overviewState === 'degraded'
        ? { cls: 'degraded', text: '部分服务出现抖动' }
        : { cls: 'down', text: '有服务正在故障' }

  view.append(
    el(
      'div',
      { class: 'banner ' + banner.cls },
      el('span', { text: banner.text }),
      el('span', { class: 'spacer' }),
      el('span', { class: 'meta', text: `刷新于 ${fmtTime(data.generatedAt)}` }),
    ),
    el(
      'div',
      { class: 'panel' },
      el(
        'div',
        { class: 'panel-head' },
        el('h1', { text: data.site || 'Kener 状态页' }),
        el('span', { class: 'spacer' }),
        el('button', { class: 'small', type: 'button', text: '刷新', onclick: () => refreshStatus(true) }),
      ),
      el('p', { class: 'hint', text: data.description || '' }),
    ),
    el(
      'div',
      { class: 'panel' },
      el(
        'div',
        { class: 'panel-head' },
        el('h2', { text: '监控' }),
        el('span', { class: 'spacer' }),
        el('span', { class: 'meta', text: `${data.monitors.length} 个监控` }),
      ),
      data.monitors.length
        ? data.monitors.map(monitorCard)
        : el('p', { class: 'empty', text: '还没有监控。到「管理」里新建一个。' }),
    ),
    el(
      'div',
      { class: 'panel' },
      el(
        'div',
        { class: 'panel-head' },
        el('h2', { text: '故障记录' }),
        el('span', { class: 'spacer' }),
        el('span', { class: 'meta', text: `进行中 ${data.activeIncidents}` }),
      ),
      data.incidents && data.incidents.length
        ? data.incidents.map((incident) => incidentRow(incident))
        : el('p', { class: 'empty', text: '暂无故障记录。' }),
    ),
  )
}

/* ------------------------------------------------------------------ */
/* Admin view                                                         */
/* ------------------------------------------------------------------ */

function renderLogin(container) {
  const error = el('p', { class: 'error' })
  const username = el('input', { name: 'username', autocomplete: 'username', value: 'admin' })
  const password = el('input', { name: 'password', type: 'password', autocomplete: 'current-password', value: '' })

  async function submit(event) {
    event.preventDefault()
    error.textContent = ''
    try {
      await api('/api/admin/login', { method: 'POST', body: { username: username.value, password: password.value } })
      toast('登录成功')
      await refreshSession()
      await refreshAdmin()
    } catch (problem) {
      error.textContent = problem.message || '登录失败'
    }
  }

  const form = el(
    'form',
    { class: 'panel login', onsubmit: submit },
    el('h1', { text: '管理员登录' }),
    el('p', { class: 'hint', text: '默认账号 admin / admin123，登录后请改密码。' }),
    field('用户名', username),
    field('密码（回车登录）', password),
    error,
    el('button', { class: 'primary', type: 'submit', text: '登录', style: 'width:100%' }),
  )
  container.append(form)
  password.focus()
}

function monitorAdminRow(monitor) {
  const busy = state.busy
  return el(
    'tr',
    { dataset: { monitor: monitor.id } },
    el(
      'td',
      {},
      el('div', { text: monitor.name }),
      el('div', {
        class: 'mono',
        text: monitor.kind === 'internal' ? 'GET /api/_target/' + (monitor.target || 'stable') : `${monitor.method} ${monitor.url}`,
      }),
    ),
    el('td', {}, pill(monitor.state), el('div', { class: 'meta', text: `间隔 ${monitor.intervalSec}s · 期望 ${monitor.expectedStatus}` })),
    el(
      'td',
      {},
      el('div', { text: percent(monitor.uptime && monitor.uptime.h24 && monitor.uptime.h24.percent) }),
      el('div', { class: 'meta', text: `7 天 ${percent(monitor.uptime && monitor.uptime.d7 && monitor.uptime.d7.percent)}` }),
    ),
    el(
      'td',
      {},
      el('div', { class: 'meta', text: `上次 ${timeAgo(monitor.lastCheckAt)}` }),
      el('div', { class: 'meta', text: monitor.lastLatencyMs == null ? '—' : monitor.lastLatencyMs + 'ms' }),
    ),
    el(
      'td',
      {},
      el(
        'div',
        { class: 'toolbar' },
        el('button', {
          type: 'button',
          class: 'small',
          text: '立即检测',
          disabled: busy,
          onclick: () => withBusy(async () => {
            const result = await api(`/api/monitors/${monitor.id}/check`, { method: 'POST' })
            toast(`已检测：HTTP ${result.result.status}，耗时 ${result.result.latencyMs}ms`)
            await refreshAdmin()
          }),
        }),
        el('button', {
          type: 'button',
          class: 'small',
          text: monitor.enabled ? '暂停' : '启用',
          disabled: busy,
          onclick: () => withBusy(async () => {
            await api(`/api/monitors/${monitor.id}`, { method: 'POST', body: { enabled: !monitor.enabled } })
            await refreshAdmin()
          }),
        }),
        el('button', {
          type: 'button',
          class: 'small danger',
          text: '删除',
          disabled: busy,
          onclick: () => withBusy(async () => {
            await api(`/api/monitors/${monitor.id}`, { method: 'DELETE' })
            toast('监控已删除')
            await refreshAdmin()
          }),
        }),
      ),
    ),
  )
}

function newMonitorForm(targets) {
  const name = el('input', { placeholder: '例如：测试接口 /api/_target/stable' })
  const kind = el(
    'select',
    {},
    el('option', { value: 'internal', text: '内置测试接口' }),
    el('option', { value: 'http', text: '外部 / 本机 HTTP 地址' }),
  )
  const target = el(
    'select',
    {},
    targets.map((entry) => el('option', { value: entry.id, text: `${entry.label} · ${entry.path}` })),
  )
  const url = el('input', { placeholder: 'https://example.com/health 或 http://127.0.0.1:3000/api/ping' })
  // type=text with inputmode: the runtime's number input does not paint its value
  // and collapses to a 16px row, so numbers are plain text fields here.
  const interval = el('input', { type: 'text', inputmode: 'numeric', value: '30', placeholder: '30' })
  const threshold = el('input', { type: 'text', inputmode: 'numeric', value: '2', placeholder: '2' })
  const expected = el('input', { type: 'text', inputmode: 'numeric', value: '200', placeholder: '200' })
  const timeout = el('input', { type: 'text', inputmode: 'numeric', value: '8000', placeholder: '8000' })
  const error = el('p', { class: 'error' })

  const internalFields = field('内置测试接口', target)
  const httpFields = field('监控地址', url, { hidden: true })

  function syncKind() {
    const internal = kind.value === 'internal'
    internalFields.hidden = !internal
    httpFields.hidden = internal
  }
  kind.addEventListener('change', syncKind)
  syncKind()

  const form = el(
    'form',
    {
      class: 'panel',
      id: 'new-monitor-form',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        try {
          await withBusy(async () => {
            const body = {
              name: name.value,
              kind: kind.value,
              target: target.value,
              url: url.value,
              intervalSec: Number(interval.value),
              failureThreshold: Number(threshold.value),
              expectedStatus: Number(expected.value),
              timeoutMs: Number(timeout.value),
            }
            const created = await api('/api/monitors', { method: 'POST', body })
            toast(`已新建监控，首次检测 HTTP ${created.firstCheck.status}，耗时 ${created.firstCheck.latencyMs}ms`)
            name.value = ''
            url.value = ''
            await refreshAdmin()
            await refreshStatus()
          })
        } catch (problem) {
          error.textContent = problem.message || '新建失败'
        }
      },
    },
    el(
      'div',
      { class: 'panel-head' },
      el('h2', { text: '新建监控' }),
      el('span', { class: 'spacer' }),
      el('span', { class: 'hint', text: '内置测试接口让应用在离线环境里也能被监控。' }),
    ),
    el(
      'div',
      { class: 'row' },
      field('名称', name, { style: 'flex:2 1 260px' }),
      field('类型', kind, { style: 'flex:1 1 180px' }),
    ),
    internalFields,
    httpFields,
    el(
      'div',
      { class: 'row' },
      field('检测间隔（秒）', interval),
      field('连续失败几次算故障', threshold),
      field('期望状态码', expected),
      field('超时（毫秒）', timeout),
    ),
    error,
    el('button', { class: 'primary', type: 'submit', text: '新建并立即检测' }),
  )
  return form
}

function newIncidentForm(monitors) {
  const title = el('input', { placeholder: '例如：数据库连接超时' })
  const message = el('textarea', { rows: '3', placeholder: '现象、影响范围、正在做什么' })
  const monitor = el(
    'select',
    {},
    el('option', { value: '', text: '全部服务' }),
    monitors.map((entry) => el('option', { value: entry.id, text: entry.name })),
  )
  const impact = el(
    'select',
    {},
    el('option', { value: 'minor', text: '轻微 minor' }),
    el('option', { value: 'major', text: '严重 major' }),
    el('option', { value: 'critical', text: '致命 critical' }),
  )
  const error = el('p', { class: 'error' })

  return el(
    'form',
    {
      class: 'panel',
      id: 'new-incident-form',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        try {
          await withBusy(async () => {
            await api('/api/incidents', {
              method: 'POST',
              body: {
                title: title.value,
                message: message.value,
                monitorId: monitor.value,
                impact: impact.value,
                status: 'investigating',
              },
            })
            toast('故障已登记，状态页已更新')
            title.value = ''
            message.value = ''
            await refreshAdmin()
            await refreshStatus()
          })
        } catch (problem) {
          error.textContent = problem.message || '登记失败'
        }
      },
    },
    el('div', { class: 'panel-head' }, el('h2', { text: '登记一次故障' })),
    field('故障标题', title),
    el(
      'div',
      { class: 'row' },
      field('关联监控', monitor),
      field('影响', impact),
    ),
    field('故障说明', message),
    error,
    el('button', { class: 'primary', type: 'submit', text: '登记故障' }),
  )
}

function incidentAdminRow(incident) {
  const update = el('input', { placeholder: '补充一条更新（可选）' })
  return incidentRow(incident, {
    actions: el(
      'div',
      { class: 'toolbar', style: 'margin-top:8px' },
      update,
      el('button', {
        type: 'button',
        class: 'small',
        text: '加更新',
        disabled: state.busy,
        onclick: () => withBusy(async () => {
          await api(`/api/incidents/${incident.id}`, {
            method: 'POST',
            body: { status: incident.resolvedAt ? 'resolved' : incident.status, update: update.value },
          })
          toast('已追加更新')
          await refreshAdmin()
          await refreshStatus()
        }),
      }),
      incident.resolvedAt
        ? el('button', {
            type: 'button',
            class: 'small',
            text: '重开',
            disabled: state.busy,
            onclick: () => withBusy(async () => {
              await api(`/api/incidents/${incident.id}`, { method: 'POST', body: { status: 'investigating', update: '故障重新打开。' } })
              toast('已重开')
              await refreshAdmin()
              await refreshStatus()
            }),
          })
        : el('button', {
            type: 'button',
            class: 'small primary',
            text: '标记恢复',
            disabled: state.busy,
            onclick: () => withBusy(async () => {
              await api(`/api/incidents/${incident.id}`, { method: 'POST', body: { status: 'resolved', update: '已恢复。' } })
              toast('已标记恢复')
              await refreshAdmin()
              await refreshStatus()
            }),
          }),
      el('button', {
        type: 'button',
        class: 'small danger',
        text: '删除',
        disabled: state.busy,
        onclick: () => withBusy(async () => {
          await api(`/api/incidents/${incident.id}`, { method: 'DELETE' })
          toast('故障记录已删除')
          await refreshAdmin()
          await refreshStatus()
        }),
      }),
    ),
  })
}

async function withBusy(task) {
  state.busy = true
  try {
    await task()
  } catch (problem) {
    toast(problem.message || '操作失败')
  } finally {
    state.busy = false
  }
}

function settingsForm(overview) {
  const siteName = el('input', { value: (overview.settings && overview.settings.siteName) || '' })
  const description = el('input', { value: (overview.settings && overview.settings.siteDescription) || '' })
  const autoIncidents = el('input', { type: 'checkbox' })
  autoIncidents.checked = !overview.settings || overview.settings.autoIncidents !== false
  return el(
    'form',
    {
      class: 'panel',
      onsubmit: async (event) => {
        event.preventDefault()
        await withBusy(async () => {
          await api('/api/admin/settings', {
            method: 'POST',
            body: {
              siteName: siteName.value,
              siteDescription: description.value,
              autoIncidents: autoIncidents.checked,
            },
          })
          toast('设置已保存')
          await refreshAdmin()
          await refreshStatus()
        })
      },
    },
    el('div', { class: 'panel-head' }, el('h2', { text: '站点设置' })),
    el(
      'div',
      { class: 'row' },
      field('状态页标题', siteName),
      field('副标题', description),
    ),
    el(
      'label',
      { class: 'toolbar', style: 'font-size:13px;color:var(--text)' },
      autoIncidents,
      el('span', { text: '监控连续失败时自动登记故障' }),
    ),
    el('div', { style: 'height:12px' }),
    el('button', { class: 'primary', type: 'submit', text: '保存设置' }),
  )
}

function passwordForm() {
  const current = el('input', { type: 'password', autocomplete: 'current-password' })
  const next = el('input', { type: 'password', autocomplete: 'new-password' })
  const error = el('p', { class: 'error' })
  return el(
    'form',
    {
      class: 'panel',
      onsubmit: async (event) => {
        event.preventDefault()
        error.textContent = ''
        try {
          await api('/api/admin/password', {
            method: 'POST',
            body: { currentPassword: current.value, newPassword: next.value },
          })
          toast('密码已更新')
          current.value = ''
          next.value = ''
          await refreshAdmin()
        } catch (problem) {
          error.textContent = problem.message || '修改失败'
        }
      },
    },
    el('div', { class: 'panel-head' }, el('h2', { text: '修改管理员密码' })),
    el(
      'div',
      { class: 'row' },
      field('当前密码', current),
      field('新密码（至少 6 位）', next),
    ),
    error,
    el('button', { type: 'submit', text: '更新密码' }),
  )
}

function targetsPanel() {
  const targets = state.targets.length ? state.targets : []
  return el(
    'div',
    { class: 'panel' },
    el('div', { class: 'panel-head' }, el('h2', { text: '内置测试接口' }), el('span', { class: 'spacer' })),
    el('p', { class: 'hint', text: '应用自带这些接口，用来在干净环境里演示监控、可用率和故障。' }),
    el(
      'div',
      { class: 'grid', style: 'margin-top:12px' },
      targets.map((entry) =>
        el(
          'div',
          { class: 'card' },
          el('h3', { text: entry.label }),
          el('div', { class: 'mono', text: entry.path }),
          el('p', { class: 'hint', style: 'margin-top:6px', text: entry.detail }),
        ),
      ),
    ),
  )
}

function renderAdmin() {
  const view = q1('#view-admin')
  view.replaceChildren()
  if (!state.session.authenticated) {
    renderLogin(view)
    return
  }

  const overview = state.overview || { monitors: [], incidents: [], settings: {} }
  const monitors = overview.monitors || []
  const incidents = overview.incidents || []
  const defaultWarning =
    state.session.admin && state.session.admin.usingDefaultPassword
      ? el('div', { class: 'banner degraded' }, el('span', { text: '还在用默认密码 admin123，请到下方「修改管理员密码」改掉。' }))
      : null

  if (defaultWarning) view.append(defaultWarning)

  view.append(
    newMonitorForm(state.targets),
    el(
      'div',
      { class: 'panel' },
      el(
        'div',
        { class: 'panel-head' },
        el('h2', { text: '监控列表' }),
        el('span', { class: 'spacer' }),
        el('span', { class: 'meta', text: `${monitors.length} 个` }),
        el('button', { type: 'button', class: 'small', text: '刷新', onclick: () => refreshAdmin() }),
      ),
      monitors.length
        ? el(
            'table',
            { class: 'table' },
            el('thead', {}, el('tr', {}, ['名称', '状态', '24 小时可用率', '最近一次', '操作'].map((label) => el('th', { text: label })))),
            el('tbody', {}, monitors.map(monitorAdminRow)),
          )
        : el('p', { class: 'empty', text: '还没有监控。' }),
    ),
    newIncidentForm(monitors),
    el(
      'div',
      { class: 'panel' },
      el(
        'div',
        { class: 'panel-head' },
        el('h2', { text: '故障记录' }),
        el('span', { class: 'spacer' }),
        el('span', { class: 'meta', text: `${incidents.length} 条` }),
      ),
      incidents.length
        ? incidents.map(incidentAdminRow)
        : el('p', { class: 'empty', text: '还没有故障记录。上面可以手动登记一次。' }),
    ),
    targetsPanel(),
    settingsForm(overview),
    passwordForm(),
    el(
      'div',
      { class: 'panel' },
      el('div', { class: 'panel-head' }, el('h2', { text: '数据' })),
      el('p', {
        class: 'hint',
        text: '所有数据都存在应用自己的数据目录里（data.json），关掉应用再打开仍在。',
      }),
      el(
        'div',
        { class: 'toolbar', style: 'margin-top:10px' },
        el('button', {
          type: 'button',
          text: '退出登录',
          onclick: async () => {
            await api('/api/admin/logout', { method: 'POST' }).catch(() => {})
            await refreshSession()
            renderAdmin()
          },
        }),
      ),
    ),
  )
}

/* ------------------------------------------------------------------ */
/* Data flow                                                          */
/* ------------------------------------------------------------------ */

async function refreshStatus(silent) {
  try {
    state.overview = await api('/api/status')
    renderStatus()
    paintOverall()
    if (!silent && state.view === 'admin') await refreshAdmin()
  } catch (problem) {
    if (!silent) toast(problem.message || '读取状态失败')
  }
}

/** Refresh whatever the current view shows; the window menu calls this. */
async function refreshAll() {
  await refreshStatus(true)
  await refreshSession()
  if (state.session.authenticated) await refreshAdmin()
  else renderAdmin()
  toast('已刷新')
}

/** Focus the "new monitor" form, opening the admin view first. */
function focusNewMonitor() {
  setView('admin')
  const form = q1('#new-monitor-form')
  if (!form) return
  form.scrollIntoView({ block: 'start' })
  const input = form.querySelector('input')
  if (input) input.focus()
}

/** Focus the "record an incident" form, opening the admin view first. */
function focusNewIncident() {
  setView('admin')
  const form = q1('#new-incident-form')
  if (!form) return
  form.scrollIntoView({ block: 'start' })
  const input = form.querySelector('input')
  if (input) input.focus()
}

async function refreshSession() {
  try {
    state.session = await api('/api/admin/session')
  } catch {
    state.session = { authenticated: false }
  }
  paintWho()
}

async function refreshAdmin() {
  if (!state.session.authenticated) {
    // The target list is what fills the "built-in test endpoint" picker, so the
    // form is usable the moment it appears.
    if (!state.targets.length) await loadTargets()
    renderAdmin()
    return
  }
  try {
    const [overview, targets] = await Promise.all([
      api('/api/admin/overview'),
      state.targets.length ? Promise.resolve({ targets: state.targets }) : api('/api/admin/targets'),
    ])
    state.overview = overview
    state.targets = targets.targets || []
    renderStatus()
    paintOverall()
    renderAdmin()
  } catch (problem) {
    if (problem.status === 401) {
      state.session = { authenticated: false }
      paintWho()
      renderAdmin()
      return
    }
    toast(problem.message || '读取管理数据失败')
  }
}

function paintOverall() {
  const dot = q1('#overall-dot')
  const state_ = state.overview ? state.overview.overviewState : 'unknown'
  dot.className = 'dot ' + state_
  if (state.overview) q1('#site-name').textContent = state.overview.site || 'Kener 状态页'
}

function paintWho() {
  const who = q1('#who')
  if (state.session.authenticated) {
    who.textContent = '已登录：' + state.session.username
  } else {
    who.textContent = ''
  }
}

function setView(view) {
  state.view = view
  for (const tab of qa('.tab')) tab.setAttribute('aria-selected', String(tab.dataset.view === view))
  q1('#view-status').hidden = view !== 'status'
  q1('#view-admin').hidden = view !== 'admin'
  if (view === 'admin') renderAdmin()
}

function startAutoRefresh() {
  if (state.timer) clearInterval(state.timer)
  state.timer = setInterval(() => {
    if (state.view === 'status' || state.session.authenticated) refreshStatus(true)
  }, 10000)
}

async function boot() {
  for (const tab of qa('.tab')) tab.addEventListener('click', () => setView(tab.dataset.view))
  await refreshSession()
  await refreshStatus(true)
  // The picker of built-in endpoints needs the list before the admin view opens.
  await loadTargets()
  renderAdmin()
  setView('status')
  startAutoRefresh()
  await connectWindow()
}

/* ------------------------------------------------------------------ */
/* Window: title, menus, and the requests another app (or the Dopame   */
/* supervisor) can send us. acde:window is available to every app.     */
/* ------------------------------------------------------------------ */

let selfWindow = null

async function connectWindow() {
  let self = null
  try {
    const mod = await import('acde:window')
    self = mod.window || mod.default
  } catch {
    return
  }
  if (!self) return
  selfWindow = self

  try {
    self.setTitle('Kener 状态页')
    self.setMenus([
      {
        id: 'view',
        label: '视图',
        items: [
          { id: 'status', label: '状态页', shortcut: 'Ctrl+1', onSelect: () => setView('status') },
          { id: 'admin', label: '管理', shortcut: 'Ctrl+2', onSelect: () => setView('admin') },
          { type: 'separator' },
          { id: 'refresh', label: '立即刷新', shortcut: 'Ctrl+R', onSelect: () => refreshAll() },
        ],
      },
      {
        id: 'actions',
        label: '操作',
        items: [
          { id: 'new-monitor', label: '新建监控', shortcut: 'Ctrl+N', onSelect: () => focusNewMonitor() },
          { id: 'new-incident', label: '登记故障', shortcut: 'Ctrl+I', onSelect: () => focusNewIncident() },
        ],
      },
    ])
  } catch {
    // Menus are a nicety: a window without them still shows the page.
  }

  // Requests from the desktop or another app, checked against config.requests.
  self.on('request', (request) => handleRequest(request))
}

async function handleRequest(request) {
  if (!request || typeof request !== 'object') return
  if (request.kind === 'show-status') {
    setView('status')
    return
  }
  if (request.kind === 'add-monitor' || request.kind === 'record-incident') {
    setView('admin')
    if (!state.session.authenticated) {
      toast('请先在「管理」里登录管理员，再发这个请求')
      const form = q1('#view-admin form.login')
      const password = form && form.querySelector('input[type=password]')
      if (password) password.focus()
      return
    }
    if (request.kind === 'add-monitor') {
      try {
        const created = await api('/api/monitors', {
          method: 'POST',
          body: {
            name: request.name || '来自请求的监控',
            kind: request.target ? 'internal' : 'http',
            target: request.target || 'stable',
            url: request.url || '',
            intervalSec: Number(request.intervalSec) || 30,
            failureThreshold: Number(request.failureThreshold) || 2,
            expectedStatus: Number(request.expectedStatus) || 200,
          },
        })
        await refreshAdmin()
        await refreshStatus(true)
        toast(`已新建监控「${created.monitor.name}」`)
      } catch (problem) {
        toast(problem.message || '新建监控失败')
      }
      return
    }
    try {
      const created = await api('/api/incidents', {
        method: 'POST',
        body: {
          title: request.title || '来自请求的故障',
          message: request.message || '',
          impact: request.impact || 'major',
          status: 'investigating',
        },
      })
      await refreshAdmin()
      await refreshStatus(true)
      toast(`已登记故障「${created.incident.title}」`)
    } catch (problem) {
      toast(problem.message || '登记故障失败')
    }
  }
}

async function loadTargets() {
  try {
    const data = await api('/api/admin/targets')
    state.targets = (data && data.targets) || []
  } catch {
    state.targets = []
  }
  return state.targets
}

boot()
