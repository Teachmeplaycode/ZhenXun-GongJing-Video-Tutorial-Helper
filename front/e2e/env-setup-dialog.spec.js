import { expect, test } from '@playwright/test'
import { MockApi } from './mock-api.js'

test('does not pop up mandatory runtime download dialog when a cloud API key is already configured', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  mock.settingsValues.LLM_API_KEY = { configured: true, source: 'local', overridden_by_env: false }
  await mock.install()

  await page.goto('/')
  await expect(page.getByRole('dialog', { name: '配置云端 API 推荐' })).toBeHidden()
})

test('recommends configuring a cloud API key (qianwenai.com) when no key or local model is configured', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  mock.settingsValues.LLM_API_KEY = { configured: false, source: null, overridden_by_env: false }
  await mock.install()

  await page.route('**/api/study/recall/api/ai/ollama', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ running: false, models: [] }),
    })
  })

  await page.goto('/')
  const dialog = page.getByRole('dialog', { name: '配置云端 API 推荐' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('千问 AI 平台（qianwenai.com）')
  await expect(dialog.getByRole('link', { name: '获取 Key' })).toHaveAttribute(
    'href',
    'https://platform.qianwenai.com/home/api-keys',
  )

  await dialog.getByRole('button', { name: '去配置云端 API Key' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible()
})
