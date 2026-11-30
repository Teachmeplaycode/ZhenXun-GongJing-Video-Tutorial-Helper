// The homepage says its three ways in (stages/ImportPanel.jsx): one tutorial, one with a question asked as
// soon as it's read, and several of the same task compared — checked first that they are the same task.
import { test, expect } from '@playwright/test'
import { MockApi } from './mock-api.js'

const LINK = 'https://www.bilibili.com/video/BV1TEST00001'

test('home: three ways in are named, one tutorial is the default', async ({ page }) => {
  await new MockApi(page).install()
  await page.goto('/')
  const usage = page.getByRole('radiogroup', { name: '怎么用' })
  await expect(usage.getByRole('radio')).toHaveText([/看一个教程/, /带着问题看/, /对比同类教程/])
  await expect(usage.getByRole('radio', { name: /看一个教程/ })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('tab', { name: '上传文件' })).toBeVisible()
})

test('home: 带着问题看 opens the question and asks it as soon as the video is read', async ({ page }) => {
  const api = new MockApi(page)
  api.source = null // A cancelled source response can leave no parsed playback metadata.
  await api.install()
  await page.goto('/')
  await page.getByRole('radio', { name: /带着问题看/ }).click()
  const question = page.locator('#import-question')
  await expect(question).toBeVisible()
  await expect(page.locator('#import-question-hint')).toContainText('导入完成后自动发出这个问题')
  await page.locator('.import-control__link').fill(LINK)
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.field-error')).toContainText('先写下你想问的问题')
  await question.fill('第三步的参数是多少？')
  await page.locator('.import-control__submit').click()
  await page.locator('.btn--next:not(.btn--early)').click({ timeout: 30_000 })
  await expect(page.locator('.msg--user .bubble__text').first()).toHaveText('第三步的参数是多少？') // sent, not just typed in
  await expect(page.locator('.msg--assistant .streaming-text').first()).toContainText('会影响部分药物')
})

test('home: comparing checks the tutorials teach the same task first', async ({ page }) => {
  const api = new MockApi(page)
  api.batch = {}
  await api.install()
  await page.goto('/')
  await page.getByRole('radio', { name: /对比同类教程/ }).click()
  await expect(page.getByRole('tab', { name: '上传文件' })).toBeHidden()
  const field = page.locator('.import-control__link')
  await field.fill(LINK)
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.field-error')).toContainText('对比要贴至少两个')
  // a modelling and a rendering tutorial: said plainly, and comparing needs a confirmation
  await field.fill(`${LINK}\nhttps://www.bilibili.com/video/BV1TEST00009`)
  const check = page.locator('.compare-check')
  await expect(check.locator('li')).toHaveCount(2)
  await expect(check.locator('li').nth(1)).toContainText('Blender 渲染设置')
  await expect(check.locator('.compare-check__verdict')).toHaveAttribute('data-same', 'no')
  await expect(check.locator('.compare-check__verdict')).toContainText('不是同一个任务')
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.field-error')).toContainText('仍然对比')
  await expect(page.locator('.compare-stage')).toHaveCount(0)
  // two of the same task: fine
  await field.fill(`${LINK}\nhttps://www.bilibili.com/video/BV1TEST00003`)
  await expect(check.locator('.compare-check__verdict')).toHaveText('这几个教程都在讲：Blender 甜甜圈建模')
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.compare-stage')).toBeVisible()
  await expect(page.locator('.compare-stage__topic')).toHaveText('这几个教程都在讲：Blender 甜甜圈建模')
})
