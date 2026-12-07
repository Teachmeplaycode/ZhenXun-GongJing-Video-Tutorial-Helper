import { expect, test } from '@playwright/test'
import { MockApi } from './mock-api.js'

test('desktop app hides home, opens directly in chat, and renders a full-width chat composer', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => {
    localStorage.setItem('zhenxun.guide.v1', '1')
    window.frameSeekDesktop = { platform: 'darwin' }
    window.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.desktop = 'darwin'
    })
  })
  const mock = new MockApi(page)
  await mock.install()
  await page.goto('/')

  const rail = page.getByRole('navigation', { name: '工作区导航' })
  const navButtons = rail.locator('.workspace-rail__nav').getByRole('button')
  await expect(navButtons).toHaveCount(4)
  await expect(rail.getByRole('button', { name: '首页' })).toHaveCount(0)
  await expect(rail.getByRole('button', { name: '对话' })).toHaveAttribute('aria-current', 'page')

  const region = page.getByRole('region', { name: '新会话素材' })
  await expect(region).toBeVisible()
  await expect(region.locator('.home-composer__header')).toHaveCount(0)

  const box = await region.locator('.home-composer__box').boundingBox()
  const input = await region.getByRole('textbox').boundingBox()
  const send = await region.locator('.home-composer__send').boundingBox()
  expect(box.width).toBeGreaterThan(560)
  expect(input.width).toBeGreaterThan(box.width - 60)
  expect(send.x + send.width).toBeGreaterThan(box.x + box.width - 28)

  if (process.env.DESKTOP_SHOT) {
    await page.screenshot({ path: process.env.DESKTOP_SHOT })
  }

  // Command palette also hides 首页 in desktop mode
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: '全局快捷搜索' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('option', { name: /^首页/ })).toHaveCount(0)
})
