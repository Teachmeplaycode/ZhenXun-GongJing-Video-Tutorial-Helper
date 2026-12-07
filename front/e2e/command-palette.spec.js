import { expect, test } from '@playwright/test'
import { MockApi } from './mock-api.js'

test('Cmd/Ctrl+K opens global command palette and jumps across sessions and views', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  mock.addSession('calc', { title: '多元函数微积分', author: '张老师' })
  mock.addSession('blender', { title: 'Blender 几何节点入门', author: '李老师' })
  await mock.install()
  await page.goto('/')

  // Open via keyboard shortcut (Control+k works cross-platform in headless Chromium)
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: '全局快捷搜索' })
  await expect(dialog).toBeVisible()

  const input = dialog.getByRole('combobox')
  await expect(input).toBeFocused()
  const listBox = await dialog.getByRole('listbox').boundingBox()
  expect(listBox.height).toBeGreaterThan(180)

  // Search for a historical session and open it with Enter
  await input.fill('几何节点')
  await expect(dialog.getByRole('option', { name: /Blender 几何节点入门/ })).toBeVisible()
  await expect(dialog.getByRole('option', { name: /多元函数微积分/ })).toHaveCount(0)
  await page.keyboard.press('Enter')

  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Blender 几何节点入门', exact: true })).toBeVisible()

  // Reopen via rail button and navigate to 错题本
  await page.getByRole('navigation', { name: '工作区导航' }).getByRole('button', { name: '快捷搜索' }).click()
  await expect(dialog).toBeVisible()
  await input.fill('错题本')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('navigation', { name: '工作区导航' }).getByRole('button', { name: '错题本' })).toHaveAttribute('aria-current', 'page')

  // Escape closes cleanly
  await page.keyboard.press('Control+k')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})
