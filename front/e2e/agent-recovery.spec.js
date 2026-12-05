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

test('refresh restores an active answer and lets Stop retry before its stream attaches', async ({ page }) => {
  const mock = new MockApi(page)
  const question = '刷新后还在看的视频问题'
  const finding = '画面中已经确认了第一段证据。'
  const sessionId = 'resume1'
  mock.addSession(sessionId)
  await mock.install()
  await page.addInitScript(({ question, finding }) => {
    const original = window.fetch.bind(window)
    window.fetch = (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href)
      if (url.pathname !== '/api/agent/runs' || init?.method !== 'POST' || JSON.parse(init.body).question !== question) {
        return original(input, init)
      }
      const body = JSON.parse(init.body)
      window.requestForRefresh = body.request_id
      const count = Number(sessionStorage.getItem('test-refresh-run-posts') || 0)
      sessionStorage.setItem('test-refresh-run-posts', String(count + 1))
      return Promise.resolve(new Response(new ReadableStream({
        start(stream) {
          const event = { type: 'assistant.observation.delta', id: 'first', title: '第一段观察', delta: finding, seq: 0 }
          stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } }))
    }
  }, { question, finding })
  await page.goto('/')
  await page.locator('.btn--history').click()
  await page.locator('.session-item__open').click()
  const questionBox = page.locator('.composer__input')
  await questionBox.fill(question)
  await questionBox.press('Enter')
  await expect(page.getByText(finding, { exact: false })).toBeVisible()
  const id = await page.evaluate(() => window.requestForRefresh)
  const detail = mock.sessions[0].detail
  detail.messages.push({ id: 1, role: 'user', content: question, status: 'done' })
  detail.active_runs = [{
    request_id: id, user_message_id: 1, turn_id: null, source_order: 0, since: 1,
    source: { id: sessionId, title: '历史会话', duration: 120, kind: 'video' },
    events: [{ type: 'assistant.observation.delta', id: 'first', title: '第一段观察', delta: finding }],
  }]
  let stopCount = 0
  let replayCursors = []
  let releaseReplay
  const replayGate = new Promise(resolve => { releaseReplay = resolve })
  let allowStop
  const stopGate = new Promise(resolve => { allowStop = resolve })
  await page.route(url => url.pathname === `/api/agent/runs/${id}/events`, async (route) => {
    replayCursors.push(new URL(route.request().url()).searchParams.get('since'))
    await replayGate
    const stopped = { type: 'run.error', code: 'stopped', message: '已停止', seq: 1 }
    await route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(stopped)}\n\n` }).catch(() => {})
  })
  await page.route(url => url.pathname === `/api/agent/runs/${id}/stop`, async (route) => {
    stopCount += 1
    expect(route.request().method()).toBe('POST')
    expect(new URL(route.request().url()).searchParams.get('pending')).toBe('true')
    if (stopCount === 1) return route.fulfill({ status: 503, json: { detail: '暂时不可用' } })
    await stopGate
    await route.fulfill({ json: { ok: true } })
    releaseReplay()
  })
  try {
    await page.reload()
    const stop = page.getByRole('button', { name: '停止', exact: true })
    await expect(stop).toBeEnabled()
    await expect(page.getByText(finding, { exact: false })).toBeVisible()
    await expect(page.locator('.msg--user')).toHaveCount(1)
    await expect(page.locator('.msg--assistant')).toHaveCount(1)
    await expect.poll(() => replayCursors).toEqual(['1'])
    await stop.click()
    await expect(page.getByRole('alert').filter({ hasText: '未确认停止' })).toBeVisible()
    await expect(stop).toBeEnabled()
    await expect(page.getByText(finding, { exact: false })).toBeVisible()
    await stop.click()
    await expect(stop).toBeDisabled()
    allowStop()
    await expect(page.getByText('已停止', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
    expect(stopCount).toBe(2)
    expect(await page.evaluate(() => sessionStorage.getItem('test-refresh-run-posts'))).toBe('1')
  } finally {
    allowStop()
    releaseReplay()
  }
})

test('Stop keeps listening when the server already finished the answer', async ({ page }) => {
  const mock = new MockApi(page)
  mock.addSession('finished1')
  await mock.install()
  const finalText = '任务已经完成，保留这段最终回答。'
  await page.route(url => /\/api\/agent\/runs\/[^/]+\/stop$/.test(url.pathname), route => (
    route.fulfill({ json: { ok: true, status: 'finished' } })
  ))
  await page.goto('/')
  await page.locator('.btn--history').click()
  await page.locator('.session-item__open').click()
  const release = mock.holdNextRun()
  mock.runs.push([{ type: 'assistant.message.delta', delta: finalText }, { type: 'run.completed', elapsed_ms: 1000 }])
  const composer = page.locator('.composer__input')
  await composer.fill('即将完成的回答')
  await composer.press('Enter')
  const stop = page.getByRole('button', { name: '停止', exact: true })
  const acknowledgement = page.waitForResponse(response => /\/api\/agent\/runs\/[^/]+\/stop\?/.test(response.url()))
  try {
    await stop.click()
    await acknowledgement
    await expect(stop).toBeDisabled()
    release()
    await expect(page.locator('.msg--assistant .streaming-text')).toHaveText(finalText)
    await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
    await expect(page.getByText('已停止', { exact: true })).toHaveCount(0)
  } finally {
    release()
  }
})
