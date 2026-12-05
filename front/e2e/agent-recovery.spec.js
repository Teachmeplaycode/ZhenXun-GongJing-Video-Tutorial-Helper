import { expect, test } from '@playwright/test'
import { MockApi } from './mock-api.js'

test('manually reconnects an interrupted answer in the same message and run', async ({ page }) => {
  const mock = new MockApi(page)
  const question = '请按顺序解释这个视频'
  await mock.install()
  await page.addInitScript((question) => {
    const fetchApi = window.fetch.bind(window)
    const encode = new TextEncoder()
    const send = (stream, event) => stream.enqueue(encode.encode(`data: ${JSON.stringify(event)}\n\n`))
    window.answerRequests = []
    window.answerOnline = false
    window.fetch = (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href)
      if (url.pathname !== '/api/agent/runs' || init?.method !== 'POST') return fetchApi(input, init)
      const body = JSON.parse(init.body)
      if (body.question !== question) return fetchApi(input, init)
      window.answerRequests.push({ requestId: body.request_id, since: url.searchParams.get('since'), resume: url.searchParams.get('resume') })
      if (window.answerRequests.length > 1 && !window.answerOnline) return Promise.reject(new TypeError('Load failed'))
      return Promise.resolve(new Response(new ReadableStream({
        start(stream) {
          if (window.answerOnline) {
            send(stream, { seq: 1, type: 'assistant.message.delta', delta: '接着说第二段。' })
            send(stream, { seq: 2, type: 'run.completed', steps: 2, elapsed_ms: 1000 })
            stream.close()
          } else {
            send(stream, { seq: 0, type: 'assistant.message.delta', delta: '已完成第一段。' })
            window.interruptAnswer = () => stream.error(new TypeError('Load failed'))
          }
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } }))
    }
  }, question)
  await page.goto('/')
  await page.locator('.import-control__link').fill('https://www.bilibili.com/video/BV1TEST00001')
  await page.locator('.import-control__submit').click()
  const answers = page.locator('.msg--assistant')
  await expect(answers.last().locator('.streaming-text')).toHaveText('视频概览已完成。')
  const composer = page.locator('.composer__input')
  await composer.fill(question)
  await composer.press('Enter')
  await expect(answers.last().locator('.streaming-text')).toContainText('已完成第一段。')
  await page.evaluate(() => window.interruptAnswer())
  const resume = answers.last().getByRole('button', { name: '续接回答' })
  await expect(resume).toBeVisible()
  await expect(answers.last().locator('.streaming-text')).toHaveText('已完成第一段。')
  await page.evaluate(() => { window.answerOnline = true })
  await resume.click()
  await expect(answers.last().locator('.streaming-text')).toHaveText('已完成第一段。接着说第二段。')
  await expect(answers).toHaveCount(2)
  const requests = await page.evaluate(() => window.answerRequests)
  expect(requests[0].requestId).toMatch(/^[0-9a-f-]{36}$/i)
  expect(requests.slice(1)).toEqual(requests.slice(1).map(() => ({ requestId: requests[0].requestId, since: '1', resume: 'true' })))
  expect(requests.length).toBeGreaterThan(2)
})
