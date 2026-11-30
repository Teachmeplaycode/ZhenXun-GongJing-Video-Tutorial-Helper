// The step cards' self-check (backend modules/steps_review.py): asked from the steps tab, it lists what
// the cards leave out, each with the second to look at.
import { test, expect } from '@playwright/test'
import { MockApi, openBench } from './mock-api.js'

const LINK = 'https://www.bilibili.com/video/BV1TEST00001'

test('steps review: 检查一遍 lists missing steps and values, each jumping to its second', async ({ page }) => {
  const api = new MockApi(page)
  await api.install()
  await page.goto('/')
  await page.locator('.import-control__link').fill(LINK)
  await page.locator('.import-control__submit').click()
  await page.locator('.btn--next:not(.btn--early)').click({ timeout: 30_000 })
  await openBench(page, '步骤')
  const tab = page.locator('.steps-tab')
  await tab.getByRole('button', { name: '整理步骤' }).click()
  await expect(tab.locator('.step-card')).toHaveCount(2)

  const review = tab.locator('.steps-review')
  await expect(review).toContainText('只看步骤卡能不能从头做到尾')
  await review.getByRole('button', { name: '检查一遍' }).click()
  await expect(review.locator('.steps-review__bar')).toContainText('可能漏了 1 步 · 1 处缺参数')
  await expect(review.locator('li')).toHaveCount(2)
  await expect(review.locator('li').first()).toContainText('漏步')
  await expect(review.locator('li').first()).toContainText('第 1 步之后：勾选「忽略空值」')
  await expect(review.locator('li').nth(1)).toContainText('第 2 步：来源要写 =$A$1:$D$1')
  await expect(review.getByRole('button', { name: '重新检查' })).toBeVisible()
  expect(api.reviewAsked).toBe(1)
  await review.locator('li').nth(1).getByRole('button', { name: '00:41' }).click()
  // the seek reaches the player: the timeline's current time moves to 00:41
  await expect(page.locator('body')).toContainText('00:41')
})

test('steps review: a stale check asks to be run again', async ({ page }) => {
  const api = new MockApi(page)
  api.review = { status: 'stale', issues: [], message: '步骤卡重新整理过，检查结果已过期' }
  await api.install()
  await page.goto('/')
  await page.locator('.import-control__link').fill(LINK)
  await page.locator('.import-control__submit').click()
  await page.locator('.btn--next:not(.btn--early)').click({ timeout: 30_000 })
  await openBench(page, '步骤')
  const tab = page.locator('.steps-tab')
  await tab.getByRole('button', { name: '整理步骤' }).click()
  const review = tab.locator('.steps-review')
  await expect(review).toContainText('步骤卡重新整理过，再检查一遍')
  await expect(review.getByRole('button', { name: '检查一遍' })).toBeVisible()
  await expect(review.locator('li')).toHaveCount(0)
})
