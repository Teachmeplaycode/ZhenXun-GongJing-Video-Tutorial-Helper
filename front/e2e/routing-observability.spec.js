import { test, expect } from '@playwright/test'
import { MockApi } from './mock-api.js'

const LINK = 'https://www.bilibili.com/video/BV1ROUTING96'

test('对话回答展示本地回退云端提示，正常回答不展示', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  mock.runs.push([
    { type: 'assistant.message.delta', delta: '已完成分析。', t: 0.2 },
    {
      type: 'run.completed',
      steps: 1,
      elapsed_ms: 1200,
      model: 'deepseek-chat',
      summary: '分析 4 帧 · 2 行语音 · qwen3.5:9b → deepseek-chat（本地回退云端） · 输入 200 · 输出 40 tokens',
      fallback: { from: 'qwen3.5:9b', to: 'deepseek-chat' },
      t: 1.2,
    },
  ])
  await mock.install()
  await page.goto('/')

  await page.locator('.import-control__link').fill(LINK)
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.composer__input')).toBeVisible()
  await expect(page.locator('.msg--assistant').last().locator('.msg-footer__fallback')).toHaveCount(0)

  await page.locator('.composer__input').fill('这里点击哪个按钮？')
  await page.locator('.composer__input').press('Enter')

  const fallbackBadge = page.locator('.msg--assistant').last().locator('.msg-footer__fallback')
  await expect(fallbackBadge).toBeVisible()
  await expect(fallbackBadge).toContainText('本地不可用 · 已回退云端 deepseek-chat')
})

test('设置页用途分配展示 /api/health 生效路由总览与本机 Ollama 连通状态', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  mock.routing = {
    chat: 'cloud',
    notes: 'local',
    quiz: 'local',
    vision: 'off',
    light: 'cloud',
    fallback_cloud: true,
    custom: ['notes', 'quiz', 'vision'],
  }
  const probedUrls = []
  await page.route('**/api/study/recall/api/ai/ollama*', (route) => {
    const u = new URL(route.request().url()).searchParams.get('url')
    if (u) probedUrls.push(u)
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, running: true, models: [{ name: 'qwen3.5:9b' }, { name: 'qwen2.5:7b' }] }),
    })
  })
  await mock.install()
  await page.goto('/#/settings/routing')

  const overview = page.getByRole('region', { name: '当前生效路由总览' })
  await expect(overview).toBeVisible()
  await expect(overview).toContainText('本机 Ollama：已连接（2 个模型）')
  expect(probedUrls).toContain('http://127.0.0.1:11434')
  await expect(overview).toContainText('自动回退云端：已开启')
  await expect(overview.locator('[data-task="chat"]')).toContainText('对话：云端')
  await expect(overview.locator('[data-task="notes"]')).toContainText('笔记：本地')
  await expect(overview.locator('[data-task="quiz"]')).toContainText('出题：本地')
  await expect(overview.locator('[data-task="vision"]')).toContainText('视觉：关闭')
  await expect(overview.locator('[data-task="light"]')).toContainText('轻量：云端')
})

test('公开演示模式不展示服务端路由总览', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  mock.publicDemo = true
  await mock.install()
  await page.goto('/#/settings/routing')

  await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '当前生效路由总览' })).toHaveCount(0)
})
