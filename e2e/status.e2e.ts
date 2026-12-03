import { test, expect } from 'acdev/test'

/**
 * The four things the app has to do, end to end in the real runtime:
 *   1. an administrator signs in
 *   2. a monitor for a test endpoint is created and starts checking
 *   3. the status page shows the availability
 *   4. an incident is recorded and shown on the status page
 */

async function signIn(app: any) {
  await app.locator('[data-view="admin"]').click()
  await app.getByLabel('用户名').fill('admin')
  await app.getByLabel('密码（回车登录）').fill('admin123')
  await app.getByRole('button', { name: '登录' }).click()
  await expect(app.locator('.who')).toContainText('已登录')
}

test('administrator signs in, and a wrong password is refused', async ({ app }) => {
  await app!.locator('[data-view="admin"]').click()
  await app!.getByLabel('用户名').fill('admin')
  await app!.getByLabel('密码（回车登录）').fill('wrong-password')
  await app!.getByRole('button', { name: '登录' }).click()
  await expect(app!.locator('.error')).toContainText('不对')

  await app!.getByLabel('密码（回车登录）').fill('admin123')
  await app!.getByRole('button', { name: '登录' }).click()
  await expect(app!.locator('.who')).toContainText('已登录：admin')
})

test('creates a monitor for a test endpoint and sees it checked', async ({ app }) => {
  await signIn(app!)

  const name = 'e2e · 内置稳定接口'
  await app!.getByLabel('名称').fill(name)
  await app!.getByLabel('类型').selectOption('internal')
  await app!.getByLabel('内置测试接口').selectOption('stable')
  await app!.getByRole('button', { name: '新建并立即检测' }).click()

  // The monitor shows up in the admin table with a first check already done.
  const row = app!.locator('tbody tr').filter({ hasText: name })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('正常')
  await expect(row).toContainText('100.00%')

  // And the same monitor is on the status page with its availability.
  await app!.locator('[data-view="status"]').click()
  const card = app!.locator('.monitor').filter({ hasText: name })
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('24 小时 100.00%')
  await expect(card).toContainText('/api/_target/stable')
})

test('the status page shows availability for the monitor that ships with the app', async ({ app }) => {
  // The default monitor checks the built-in endpoint once per interval.
  const card = app!.locator('.monitor').first()
  await expect(card).toBeVisible({ timeout: 20000 })
  await expect(card).toContainText('演示监控')
  await expect(card).toContainText('24 小时')
  await expect(card).not.toContainText('从未')
})

test('records an incident and shows it on the status page', async ({ app }) => {
  await signIn(app!)

  const title = 'e2e · 数据库连接超时'
  await app!.getByLabel('故障标题').fill(title)
  await app!.getByLabel('故障说明').fill('连接池耗尽，正在扩容。')
  await app!.getByRole('button', { name: '登记故障' }).click()

  // In the admin list…
  const row = app!.locator('#view-admin .incident').filter({ hasText: title })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('进行中')

  // …and on the status page, which anyone can read.
  await app!.locator('[data-view="status"]').click()
  const shown = app!.locator('#view-status .incident').filter({ hasText: title })
  await expect(shown).toHaveCount(1)
  await expect(shown).toContainText('连接池耗尽')
  await expect(app!.locator('#view-status .banner')).toContainText('有服务正在故障')

  // Marking it recovered takes it out of the active banner state.
  await app!.locator('[data-view="admin"]').click()
  await app!.locator('#view-admin .incident')
    .filter({ hasText: title })
    .getByRole('button', { name: '标记恢复' })
    .click()
  await app!.locator('[data-view="status"]').click()
  const resolved = app!.locator('#view-status .incident').filter({ hasText: title })
  await expect(resolved).toContainText('已恢复')
})
