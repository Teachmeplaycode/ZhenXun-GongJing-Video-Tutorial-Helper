import { test, expect } from '@playwright/test'
import { MockApi } from './mock-api.js'

const LINK = 'https://www.bilibili.com/video/BV1TEST00001'

test('home submits a source and question directly to chat before the link has resolved', async ({ page }) => {
  const api = new MockApi(page)
  await api.install()
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/link-jobs', async route => {
    await gate
    await route.fallback()
  })
  await page.goto('/')
  await expect(page.getByRole('combobox', { name: '怎么用' })).toHaveCount(0)
  await page.locator('#import-question').fill(`${LINK}\n第三步的参数是多少？`)
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.composer__input')).toBeVisible()
  await expect(page.locator('.import-activity__source')).toContainText('解析链接')
  await expect(page.locator('.msg--user .bubble__text')).toHaveText('第三步的参数是多少？')
  release()
  await expect(page.locator('.msg--assistant .streaming-text')).toContainText('会影响部分药物')
  await expect(page.locator('.msg--user')).toHaveCount(1)
  expect(api.runsSent().map(request => request.question)).toEqual(['第三步的参数是多少？'])
})

test('home imports multiple links without a compare preflight, and one failed source does not stop the others', async ({ page }) => {
  const api = new MockApi(page)
  api.batch = { fail: [2] }
  await api.install()
  await page.goto('/')
  await page.locator('#import-question').fill(`${LINK}\nhttps://www.bilibili.com/video/BV1TEST00009\nhttps://www.bilibili.com/video/BV1TEST00003\n分别总结主要内容`)
  await page.locator('.import-control__submit').click()

  const activity = page.getByRole('region', { name: '来源和解析进度' })
  await expect(activity.getByRole('listitem')).toHaveCount(3)
  await expect(activity.getByRole('alert')).toHaveText('链接解析失败')
  await expect(activity.locator('[data-status="done"]')).toHaveCount(2)
  await expect(page.locator('.msg--user .bubble__text')).toHaveText('分别总结主要内容')
  await expect(page.locator('.msg--assistant .streaming-text')).toHaveCount(2)
  await expect(page.locator('.chat__answer-source')).toHaveText(['教程1', '教程3'])
  expect(api.runsSent().map(request => request.video_id).sort()).toEqual(['multi1', 'multi3'])
  expect(api.sessions.map((session) => session.summary.id)).toEqual(['multi1'])
  expect(api.sourceJobs.get('multi3')?.sessionId).toBe('multi1')
  expect(api.requests.some(r => r.path.startsWith('/api/compare'))).toBe(false)
})
