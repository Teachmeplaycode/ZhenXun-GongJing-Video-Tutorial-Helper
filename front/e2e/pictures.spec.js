import { test, expect } from '@playwright/test'
import { MockApi, openBench } from './mock-api.js'

const pictureAnswer = () => [
  { type: 'tool_call.started', call_id: 'frames', tool_name: 'frames.select', t: 0.01 },
  { type: 'tool_call.completed', call_id: 'frames', result_count: 2, t: 0.02 },
  { type: 'assistant.message.delta', delta: '第 2 张写着热量 320 千卡，第 1 张是燕麦。', t: 1 },
  { type: 'run.completed', steps: 1, elapsed_ms: 1000, summary: '2 张图片', t: 1.1 },
]

async function screenshot(page, name) {
  if (process.env.PICTURE_CHAT_SCREENSHOTS) {
    await page.screenshot({ path: `${process.env.PICTURE_CHAT_SCREENSHOTS}/${name}.png` })
  }
}

async function uploadPictures(page, mock) {
  await mock.install()
  await page.goto('/')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  await page.locator('input[type=file]').setInputFiles([
    { name: '早餐.png', mimeType: 'image/png', buffer: png },
    { name: '热量.png', mimeType: 'image/png', buffer: png },
  ])
  await expect(page.getByRole('list', { name: '已添加内容' })).toContainText('2 张图片')
  await page.locator('.import-control__submit').click()
}

test('pictures: desktop opens the shared conversation workspace', async ({ page }) => {
  const mock = new MockApi(page)
  mock.frames = 2
  await uploadPictures(page, mock)
  const workspace = page.locator('.chat-shell')
  await expect(workspace).toHaveAttribute('data-desktop', 'true')
  const sidebar = page.getByRole('complementary', { name: '会话侧栏' })
  await expect(sidebar).toBeVisible()
  await expect(workspace.locator('.chat__reading')).toBeVisible()
  await expect(workspace.locator('.composer__input')).toBeVisible()
  await expect(page.getByRole('button', { name: '工作台', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('region', { name: '图文内容' })).toBeHidden()
  await screenshot(page, 'picture-desktop-chat')
  await sidebar.getByRole('button', { name: '新会话', exact: true }).click()
  await expect(page.locator('.home-composer__input')).toBeVisible()
  await expect(workspace).toBeHidden()
})

test('pictures: an upload opens the chat with images and post details in the workbench', async ({ page }) => {
  const mock = new MockApi(page)
  mock.frames = 2
  await uploadPictures(page, mock)
  await expect(page.locator('.chat__empty h1')).toHaveText('关于这组图片，你想知道什么？')
  expect(mock.uploadedImages).toBe(2)
  await expect(page.locator('.hud__step')).toHaveCount(0)
  await expect(page.locator('.btn--next')).toHaveCount(0)
  await expect(page.locator('.timeline, .timeline-tray')).toHaveCount(0)
  await openBench(page, '图文')
  await expect(page.getByRole('region', { name: '图文内容' })).toBeVisible()
  await expect(page.locator('.pics-post__tag')).toHaveText('上传 · 图文')
  await expect(page.locator('.pics-strip__thumb')).toHaveCount(2)
  await expect(page.locator('.pics-body__text')).toHaveText('燕麦加牛奶，早上十分钟搞定。') // the post's body, under the pictures
  await expect(page.locator('.pics-body__tags')).toHaveText('#早餐')
  await expect(page.locator('.pics-post__meta')).toContainText('赞 174')
  await expect(page.locator('.pics-view__count')).toHaveText('1 / 2')
  await expect(page.locator('.pics-text li')).toHaveText(['燕麦 50 克', '牛奶 250 毫升'])
  await page.getByRole('button', { name: '下一张' }).click()
  await expect(page.locator('.pics-view__count')).toHaveText('2 / 2')
  await expect(page.locator('.pics-text li')).toHaveText(['热量 320 千卡'])
  await screenshot(page, 'picture-desktop-gallery')
  await openBench(page, '笔记')
  await expect(page.getByRole('tab')).toHaveText(['图文', '笔记'])
})

test('pictures: pick a picture as an attachment; 第 n 张 in an answer shows that picture', async ({ page }) => {
  const mock = new MockApi(page)
  mock.frames = 2
  mock.runs.push(pictureAnswer())
  await uploadPictures(page, mock)
  await page.locator('.composer').getByRole('button', { name: '选图' }).click()
  await expect(page.getByRole('tab', { name: '图文' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: '下一张' }).click()
  await page.getByRole('button', { name: '选第 2 张作附件' }).click()
  await expect(page.locator('.composer__attach')).toContainText('第 2 张')
  await page.locator('.composer__input').fill('这张写了什么')
  await page.locator('.composer__input').press('Enter')
  await expect.poll(() => mock.runsSent()[0]?.scope).toEqual({ type: 'frames', frames: [1] })
  const chip = page.locator('.msg--assistant .streaming-text .ts-chip', { hasText: '第 1 张' })
  await expect(chip).toBeVisible()
  await expect(page.locator('.pics-view__count')).toHaveText('2 / 2')
  await page.getByRole('button', { name: '工作台', exact: true }).click()
  await expect(page.getByRole('region', { name: '图文内容' })).toBeHidden()
  await chip.click()
  await expect(page.getByRole('region', { name: '图文内容' })).toBeVisible()
  await expect(page.locator('.pics-view__count')).toHaveText('1 / 2')
})

test('pictures: a phone can open the gallery from chat and return to import', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const mock = new MockApi(page)
  mock.frames = 2
  await uploadPictures(page, mock)
  await expect(page.locator('.composer__input')).toBeVisible()
  await expect(page.getByRole('region', { name: '图文内容' })).toBeHidden()
  await screenshot(page, 'picture-mobile-chat')
  await page.locator('.composer').getByRole('button', { name: '选图' }).click()
  await expect(page.getByRole('region', { name: '图文内容' })).toBeVisible()
  await expect(page.locator('.pics-view__count')).toHaveText('1 / 2')
  await page.getByRole('button', { name: '下一张' }).click()
  await expect(page.locator('.pics-view__count')).toHaveText('2 / 2')
  await page.getByRole('button', { name: '放大第 2 张' }).click()
  const zoom = page.getByRole('dialog', { name: '放大查看 第 2 张' })
  await expect(zoom).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(zoom).toBeHidden()
  await expect(page.getByRole('region', { name: '图文内容' })).toBeVisible()
  await screenshot(page, 'picture-mobile-gallery')
  await page.locator('.bench__handle').click()
  await page.locator('.btn--back').click()
  await expect(page.locator('.chat-shell')).toBeHidden()
  await expect(page.getByRole('list', { name: '已添加内容' })).toContainText('2 张图片') // kept, like a pasted link
})

test('pictures: a linked post and saved video share the desktop sidebar', async ({ page }) => {
  const mock = new MockApi(page)
  mock.frames = 2
  mock.addSession('video1', { title: '街头视频教程' })
  await mock.install()
  const title = '燕麦早餐图文帖'
  const url = 'https://www.xiaohongshu.com/explore/67cd12345678901234567890'
  await page.route('**/api/link-jobs', async (route) => {
    const jobId = 'post1'
    const post = { ...mock.pictureVideo(), title, platform: 'redbook', video_id: 'redbook1', canonical_url: url }
    const transcript = { status: 'none', message: '图集没有语音', count: 0 }
    mock.pictures = true
    mock.addSession(jobId, { title })
    const session = mock.sessions.at(-1)
    Object.assign(session.summary, {
      platform: post.platform, video_id: post.video_id, kind: post.kind, image_count: post.image_count, duration: post.duration,
    })
    Object.assign(session.detail, mock.snapshot(jobId, { done: true, v: post }), { transcript })
    await route.fulfill({ json: { ...mock.snapshot(jobId, { v: post }), transcript } })
  })
  await page.goto('/')
  await page.locator('.import-control__link').fill(url)
  await page.locator('.import-control__submit').click()
  const sidebar = page.getByRole('complementary', { name: '会话侧栏' })
  const activeSessionTitle = sidebar.locator('[data-current] .session-item__title')
  await expect(page.locator('.desktop-topbar__title')).toHaveText(title)
  await expect(activeSessionTitle).toHaveText(title)
  await expect(page.locator('.timeline, .timeline-tray')).toHaveCount(0)
  await openBench(page, '图文')
  await expect(page.locator('.pics-post__tag')).toHaveText('小红书 · 图文')
  await screenshot(page, 'linked-post-desktop-gallery')

  await sidebar.getByRole('button', { name: '街头视频教程', exact: true }).click()
  await expect(page.locator('.desktop-topbar__title')).toHaveText('街头视频教程')
  await expect(page.locator('.timeline-tray')).toBeVisible()
  await sidebar.getByRole('button', { name: title, exact: true }).click()
  await expect(page.locator('.desktop-topbar__title')).toHaveText(title)
  await expect(activeSessionTitle).toHaveText(title)
  await expect(page.locator('.timeline, .timeline-tray')).toHaveCount(0)
})
