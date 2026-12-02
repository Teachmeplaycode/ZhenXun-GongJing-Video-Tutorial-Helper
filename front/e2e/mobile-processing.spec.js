import { test, expect } from '@playwright/test'
import { MockApi, video } from './mock-api.js'

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

// Hold real UI states deterministically: the job uses the normal API mock, while its SSE
// response remains open so frames / warnings / completion can arrive in separate batches.
async function setup(page, { total = 24, delayLink = false, theme = 'light', start = true } = {}) {
  await page.addInitScript(({ theme }) => {
    localStorage.setItem('gongjing.theme', theme)
    localStorage.setItem('zhenxun.guide.v1', '1')
    const originalFetch = window.fetch.bind(window)
    window.processingFeeds = []
    window.fetch = (input, options) => {
      const url = typeof input === 'string' ? input : input.url
      if (/\/link-jobs\/[^/]+\/events\?/.test(url)) {
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) { window.processingFeeds.push(controller) },
        }), { headers: { 'Content-Type': 'text/event-stream' } }))
      }
      return originalFetch(input, options)
    }
  }, { theme })
  const mock = new MockApi(page)
  mock.frames = total
  await mock.install()
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/link-jobs', async route => {
    if (delayLink) await gate
    await route.fulfill({ json: mock.snapshot('job1', { v: video({ title: '从建模到渲染：一段很长的教程标题，用来确认手机端换行后不会挤压进度与操作按钮' }) }) })
  })
  await page.goto('/')
  if (start) {
    await page.locator('.import-control__link').fill('https://www.bilibili.com/video/BV1TEST00001')
    await page.locator('.import-control__submit').click()
  }
  return { mock, release }
}

async function emit(page, events, { feed = 0, close = false } = {}) {
  await expect.poll(() => page.evaluate(() => window.processingFeeds.length)).toBeGreaterThan(feed)
  await page.evaluate(({ events, feed, close }) => {
    const controller = window.processingFeeds[feed]
    controller.enqueue(new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')))
    if (close) controller.close()
  }, { events, feed, close })
}
const frames = (start, count) => Array.from({ length: count }, (_, i) => ({ type: 'frame', index: start + i, time: (start + i) * 5 }))
const done = (ok, missing = 0) => ({ type: 'done', coverage: { ok, missing, total: ok + missing, pending: 0, missing_ranges: missing ? [[115, 120]] : [], reasons: {} } })

test('mobile: opens chat while resolving, then streams frame and speech stages', async ({ page }) => {
  const { release } = await setup(page, { delayLink: true })
  const activity = page.locator('.import-activity__source')
  await expect(page.locator('.composer__input')).toBeVisible()
  await expect(activity.getByRole('status')).toHaveText('解析链接')
  await expect(page.locator('.upload-mask, .processing')).toHaveCount(0)
  release()
  await emit(page, frames(0, 4))
  await expect(activity).toContainText('画面 4/24')
  await emit(page, [...frames(4, 20), done(24)])
  await expect(activity.getByRole('status')).toHaveText('转写语音')
  await expect(activity).toHaveAttribute('data-status', 'reading')
  await emit(page, [{ type: 'transcript', status: 'done', count: 12 }], { close: true })
  await expect(activity).toHaveAttribute('data-status', 'done')
  await expect(activity).toContainText('语音 12 句')
})

test('mobile: returning during resolution aborts the flow and failures stay visible in chat', async ({ page }) => {
  const { release } = await setup(page, { delayLink: true })
  await page.getByRole('button', { name: '返回首页', exact: true }).click()
  await expect(page.locator('.import-control__link')).toBeVisible()
  release()
  await expect(page.locator('.import-activity')).toHaveCount(0)
  await page.route('**/api/link-jobs', route => route.fulfill({ status: 422, json: { detail: '无法解析此视频，请检查链接' } }))
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.import-activity').getByRole('alert')).toHaveText('无法解析此视频，请检查链接')
})

test('mobile: a local upload uses the same chat progress and frame stream', async ({ page }) => {
  const { mock } = await setup(page, { total: 8, start: false })
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/videos', async route => {
    await gate
    await route.fulfill({ json: mock.snapshot('upload1', { v: video({ platform: 'local' }) }) })
  })
  await page.locator('input[type="file"]').setInputFiles('e2e/fixtures/playback.mp4')
  await page.locator('.import-control__submit').click()
  const activity = page.locator('.import-activity__source')
  await expect(activity.getByRole('status')).toContainText('正在上传')
  await expect(activity).toContainText('playback.mp4')
  release()
  await emit(page, [...frames(0, 8), { type: 'transcript', status: 'done', count: 12 }, done(8)], { close: true })
  await expect(activity).toContainText('画面 8/8')
  await expect(page.locator('.composer__input')).toBeVisible()
})

for (const [width, theme] of [[360, 'light'], [390, 'dark'], [430, 'light']]) {
  test(`mobile: ${width}px ${theme} keeps source cards inside the viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await setup(page, { total: 8, theme })
    await emit(page, [...frames(0, 8), { type: 'transcript', status: 'done', count: 12 }, done(8)], { close: true })
    await expect(page.locator('.import-activity__source')).toContainText('画面 8/8')
    expect(await page.locator('.import-activity__source').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}
