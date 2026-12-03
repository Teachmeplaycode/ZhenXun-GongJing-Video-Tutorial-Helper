import { expect, test } from '@playwright/test'
import { MockApi, video } from './mock-api.js'

const TITLE = '原教程'
const OTHER = '另一个会话'
const CHILD = '附加教程'
const ASR_ERROR = '千问语音转写请求失败（HTTP 400）'
const LINK = 'https://www.bilibili.com/video/BV1TEST00001'

async function reopen(page, { hasChild = false } = {}) {
  const api = new MockApi(page)
  api.addSession('primary', { title: TITLE })
  api.addSession('other', { title: OTHER })
  const failed = { status: 'failed', message: ASR_ERROR, count: 0 }
  if (hasChild) {
    const snapshot = { ...api.snapshot('child', { done: true, v: video({ title: CHILD }) }), transcript: failed }
    api.sourceJobs.set('child', { sessionId: 'primary', order: 1, snapshot })
  } else {
    api.sessions.find(({ summary }) => summary.id === 'primary').detail.transcript = failed
  }
  await api.install()
  await page.goto('/')
  await page.locator('.btn--history').click()
  await page.locator('.history .session-item__open', { hasText: TITLE }).click()
  await expect(page.getByRole('heading', { name: TITLE, exact: true })).toBeVisible()
  return api
}

const row = (page, title) => page.locator('.import-activity__source').filter({ hasText: title })
const conversation = (page, title) => page.getByRole('complementary', { name: '会话侧栏' })
  .getByRole('button', { name: title, exact: true })

test('reopened source exposes a dedicated retry and reports a rejected or successful retry', async ({ page }) => {
  const api = await reopen(page)
  const source = row(page, TITLE)
  const retry = source.getByRole('button', { name: '重试语音转写' })
  let attempts = 0
  await page.route('**/api/link-jobs/primary/retry', (route) => {
    attempts += 1
    return attempts === 1
      ? route.fulfill({ status: 409, json: { detail: '语音任务繁忙，请稍后再试' } })
      : route.fulfill({ json: { retrying: 0, transcript: true, screentext: false, since: 14 } })
  })
  await page.route('**/api/link-jobs/primary/events?since=14', (route) => {
    const transcript = { type: 'transcript', status: 'done', count: 5 }
    api.sessions.find(({ summary }) => summary.id === 'primary').detail.transcript = transcript
    return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(transcript)}\n\n` })
  })

  await expect(source).toContainText(ASR_ERROR)
  await expect(source).not.toContainText('解析完成')
  await retry.click()
  await expect(source).toContainText('语音任务繁忙，请稍后再试')
  await expect(retry).toBeEnabled()
  await retry.click()
  await expect(source).toContainText('语音 5 句')
  await expect(source.getByRole('alert')).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  expect(attempts).toBe(2)
})

test('retrying an attached source survives switching and preserves the other source', async ({ page }) => {
  const api = await reopen(page, { hasChild: true })
  const child = row(page, CHILD)
  const parent = row(page, TITLE)
  const requests = []
  let finish
  const gate = new Promise((resolve) => { finish = resolve })
  await page.route('**/api/link-jobs/*/retry', (route) => {
    requests.push(new URL(route.request().url()).pathname)
    return route.fulfill({ json: { retrying: 0, transcript: true, screentext: false, since: 14 } })
  })
  await page.route('**/api/link-jobs/child/events?since=14', async (route) => {
    await gate
    const transcript = { type: 'transcript', status: 'done', count: 7 }
    api.sourceJobs.get('child').snapshot.transcript = transcript
    return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(transcript)}\n\n` })
  })
  try {
    await child.getByRole('button', { name: '重试语音转写' }).click()
    await expect(child).toContainText('正在重新转写')
    await expect(child.getByRole('button', { name: '正在重试…' })).toBeDisabled()
    await expect(parent).toContainText('语音 12 句')
    await conversation(page, OTHER).click()
    await expect(page.getByRole('heading', { name: OTHER, exact: true })).toBeVisible()
    await conversation(page, TITLE).click()
    await expect(child.getByRole('button', { name: '正在重试…' })).toBeDisabled()
    finish()
    await expect(child).toContainText('语音 7 句')
    await expect(child.getByRole('alert')).toHaveCount(0)
    expect(requests).toEqual(['/api/link-jobs/child/retry'])
  } finally {
    finish()
  }
})

test('a failed link can be resolved again on its original source card', async ({ page }) => {
  const api = await reopen(page)
  api.batch = { fail: [1] }
  await page.locator('.composer__input').fill(LINK)
  await page.locator('.composer__input').press('Enter')
  const failed = row(page, LINK)
  await expect(failed).toContainText('链接解析失败')
  await failed.getByRole('button', { name: '重试链接' }).click()
  await expect(row(page, '教程2')).toContainText('解析完成')
  await expect(failed).toHaveCount(0)
  expect(api.requests.filter(({ method, path }) => method === 'POST' && path === '/api/link-jobs')
    .map(({ body }) => [body.url, body.session_id])).toEqual([[LINK, 'primary'], [LINK, 'primary']])
})

test('a failed first link can be retried before the conversation gets an ID', async ({ page }) => {
  const api = new MockApi(page)
  api.batch = { fail: [1] }
  await api.install()
  await page.goto('/')
  await page.locator('#import-question').fill(LINK)
  await page.locator('.import-control__submit').click()
  const failed = row(page, LINK)
  await expect(failed).toContainText('链接解析失败')
  await failed.getByRole('button', { name: '重试链接' }).click()
  await expect(row(page, '教程2')).toContainText('解析完成')
  await expect(page.getByRole('heading', { name: '教程2', exact: true })).toBeVisible()
  const creates = api.requests.filter(({ method, path }) => method === 'POST' && path === '/api/link-jobs')
  expect(creates.map(({ body }) => body.url)).toEqual([LINK, LINK])
  expect(creates.every(({ body }) => !body.session_id)).toBe(true)
})

test('a retry stream cut off before completion can reconnect without resubmitting the retry', async ({ page }) => {
  const api = await reopen(page)
  const source = row(page, TITLE)
  let attempts = 0
  await page.route('**/api/link-jobs/primary/retry', (route) => {
    attempts += 1
    return route.fulfill({ json: { retrying: 0, transcript: true, screentext: false, since: 14 } })
  })
  await page.route('**/api/link-jobs/primary', (route) => route.fulfill({ json: {
    ...api.snapshot('primary', { done: true, v: video({ title: TITLE }) }),
    seq: 17, transcript: { status: 'running', message: '正在转写语音', count: 0 },
  } }))
  const events = (event) => `data: ${JSON.stringify(event)}\n\n`
  await page.route('**/api/link-jobs/primary/events?since=14', (route) => route.fulfill({
    contentType: 'text/event-stream', body: events({ type: 'transcript', status: 'running', count: 0 }),
  }))
  await page.route('**/api/link-jobs/primary/events?since=17', (route) => route.fulfill({
    contentType: 'text/event-stream', body: events({ type: 'transcript', status: 'done', count: 11 }),
  }))

  await source.getByRole('button', { name: '重试语音转写' }).click()
  await expect(source).toContainText('与解析服务的连接中断')
  await source.getByRole('button', { name: '恢复解析' }).click()
  await expect(source).toContainText('语音 11 句')
  await expect(source.getByRole('alert')).toHaveCount(0)
  expect(attempts).toBe(1)
})
