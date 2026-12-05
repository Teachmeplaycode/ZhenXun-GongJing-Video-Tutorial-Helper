import { expect, test } from '@playwright/test'
import { MockApi } from './mock-api.js'

const destinations = ['首页', '对话', '个人知识库', '学习练习', '错题本']

async function openWorkspace(page) {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  mock.addSession('lesson', { title: '多元函数课' })
  await mock.install()
  await page.goto('/')
  return page.getByRole('navigation', { name: '工作区导航' })
}

test('fixed workspace navigation keeps chat and its contextual sidebar available', async ({ page }) => {
  const rail = await openWorkspace(page)
  await expect(rail.getByRole('button')).toHaveCount(destinations.length)
  for (const name of destinations) await expect(rail.getByRole('button', { name, exact: true })).toBeVisible()
  await expect(rail).toHaveCSS('position', 'fixed')
  await expect(rail.getByRole('button', { name: '首页' })).toHaveAttribute('aria-current', 'page')
  const railBox = await rail.boundingBox()
  expect(railBox.x).toBe(0)
  expect((await page.locator('.app').boundingBox()).x).toBeGreaterThanOrEqual(railBox.width)

  await rail.getByRole('button', { name: '对话' }).click()
  await page.locator('.history .session-item__open', { hasText: '多元函数课' }).click()
  const lesson = page.getByRole('heading', { name: '多元函数课', exact: true })
  const sidebar = page.getByRole('complementary', { name: '会话侧栏' })
  await expect(lesson).toBeVisible()
  await expect(sidebar).toBeVisible()

  for (const name of ['个人知识库', '学习练习', '错题本']) {
    await rail.getByRole('button', { name }).click()
    await expect(rail.getByRole('button', { name })).toHaveAttribute('aria-current', 'page')
    await expect(lesson).toBeHidden()
    expect(await rail.boundingBox()).toEqual(railBox)
  }

  await rail.getByRole('button', { name: '对话' }).click()
  await expect(lesson).toBeVisible()
  await expect(sidebar).toBeVisible()

  await rail.getByRole('button', { name: '首页' }).click()
  await expect(page.locator('.home-composer__input')).toBeVisible()
  await rail.getByRole('button', { name: '对话' }).click()
  await expect(lesson).toBeVisible()
})

test('mobile keeps the five entries visible and reserves space for them below the composer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const rail = await openWorkspace(page)
  const position = await rail.boundingBox()
  expect(position.x).toBe(0)
  expect(position.width).toBe(390)
  expect(position.y + position.height).toBe(844)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  await rail.getByRole('button', { name: '对话' }).click()
  await page.locator('.history .session-item__open', { hasText: '多元函数课' }).click()
  const composer = page.locator('.composer')
  await expect(composer).toBeVisible()
  const composerBox = await composer.boundingBox()
  expect(composerBox.y + composerBox.height).toBeLessThanOrEqual(position.y)
  expect(await rail.boundingBox()).toEqual(position)
})
