import { expect, test } from '@playwright/test'
import { MockApi, openBench } from './mock-api.js'

const PRIMARY = '现有教程会话'
const SECONDARY = '另一条会话'
const LINKS = Array.from({ length: 5 }, (_, i) => `https://www.bilibili.com/video/BV1TEST0000${i + 1}`)

async function openPrimary(page) {
  const api = new MockApi(page)
  api.addSession('primary', {
    title: PRIMARY,
    messages: [
      { role: 'user', content: '原有问题', status: 'done' },
      { role: 'assistant', content: '原有回答', status: 'done', events: [] },
    ],
  })
  api.addSession('secondary', { title: SECONDARY })
  await api.install()
  await page.goto('/')
  await page.locator('.btn--history').click()
  await page.locator('.history .session-item__open', { hasText: PRIMARY }).click()
  await expect(page.getByRole('heading', { name: PRIMARY, exact: true })).toBeVisible()
  return api
}

const sidebar = (page) => page.getByRole('complementary', { name: '会话侧栏' })
const conversation = (page, title) => sidebar(page).getByRole('button', { name: title, exact: true })

async function send(page, text) {
  await page.locator('.composer__input').fill(text)
  await page.locator('.composer__input').press('Enter')
}

test('five video jobs stay with the current conversation through switching and reopening', async ({ page }, testInfo) => {
  const api = await openPrimary(page)
  api.batch = {}
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await page.route('**/api/link-jobs/multi*/events*', async (route) => {
    await gate
    await route.fallback()
  })

  const imports = () => api.requests.filter(({ path, method }) => path === '/api/link-jobs' && method === 'POST')
  const progress = page.getByRole('region', { name: '来源和解析进度' })
  const completed = progress.locator('.import-activity__source[data-status="done"]')
  const checkAttachedSources = async () => {
    await expect(completed.locator('strong').filter({ hasText: /^教程[1-5]$/ })).toHaveCount(5)
    await expect(sidebar(page).locator('.session-item__open')).toHaveCount(2)
  }

  try {
    await send(page, LINKS.join('\n'))
    await expect.poll(() => imports().map(({ body }) => body.url).sort()).toEqual([...LINKS].sort())
    expect(imports().map(({ body }) => body.session_id)).toEqual(Array(5).fill('primary'))

    await expect(sidebar(page).locator('[data-current]')).toContainText(PRIMARY)
    await expect(page.locator('.msg--assistant .streaming-text').first()).toHaveText('原有回答')
    await expect(progress.locator('.import-activity__source[data-status="reading"]')).toHaveCount(5)

    await conversation(page, SECONDARY).click()
    await expect(page.getByRole('heading', { name: SECONDARY, exact: true })).toBeVisible()
    await expect(progress).toHaveCount(0)
    release()
    await expect.poll(() => [...api.sourceJobs.values()].filter(({ snapshot }) => !snapshot.running).length).toBe(5)

    await conversation(page, PRIMARY).click()
    await expect(sidebar(page).locator('[data-current]')).toContainText(PRIMARY)
    await checkAttachedSources()
    await expect(page.locator('.msg--assistant .streaming-text').first()).toHaveText('原有回答')

    await page.reload()
    await page.locator('.btn--history').click()
    await page.locator('.history .session-item__open', { hasText: PRIMARY }).click()
    await checkAttachedSources()
    await progress.screenshot({ path: testInfo.outputPath('five-sources-after-reopen.png') })
    expect(api.runsSent()).toEqual([])
    expect(api.requests.some(({ path }) => path.startsWith('/api/compare'))).toBe(false)

    await openBench(page, '对照')
    const compare = page.locator('.compare-tab')
    const build = compare.getByRole('button', { name: /对照这|先选/ })
    await expect(build).toBeDisabled()
    await compare.getByRole('checkbox', { name: PRIMARY }).uncheck()
    for (let i = 1; i <= 5; i += 1) {
      await compare.getByRole('checkbox', { name: `教程${i}`, exact: true }).check()
    }
    await expect(build).toHaveText('对照这 5 个教程')
    await build.click()
    await expect(compare.locator('.compare-row')).toHaveCount(2)
    expect(api.compared.ids).toEqual(['multi1', 'multi2', 'multi3', 'multi4', 'multi5'])
    await compare.locator('.compare-row').first().locator('.compare-cell').first().click()
    await expect(page.getByRole('heading', { name: '教程1', exact: true })).toBeVisible()
    await expect(sidebar(page).locator('[data-current]')).toContainText(PRIMARY)
    await expect(page.locator('.msg--assistant .streaming-text').first()).toHaveText('原有回答')
  } finally {
    release()
  }
})

test('an ongoing answer keeps running through switching conversations and shows its final answer when reopened', async ({ page }) => {
  const api = await openPrimary(page)
  const release = api.holdNextRun()
  const question = '请继续理解原教程'
  const stop = page.getByRole('button', { name: '停止', exact: true })

  try {
    await send(page, question)
    await expect(stop).toBeVisible()
    await expect.poll(() => api.runsSent().map(({ question }) => question)).toEqual([question])

    await conversation(page, SECONDARY).click()
    await expect(page.getByRole('heading', { name: SECONDARY, exact: true })).toBeVisible()
    await expect(stop).toHaveCount(0)
    await expect(page.getByText(question, { exact: true })).toHaveCount(0)

    await conversation(page, PRIMARY).click()
    await expect(page.getByRole('heading', { name: PRIMARY, exact: true })).toBeVisible()
    await expect(stop).toBeVisible()
    await expect(page.getByText(question, { exact: true })).toHaveCount(1)
    await expect(page.getByText('已停止', { exact: true })).toHaveCount(0)

    release()
    await expect(page.locator('.msg--assistant .streaming-text').last()).toContainText('会影响部分药物')
    await expect(stop).toHaveCount(0)
    expect(api.runsSent().map(({ video_id }) => video_id)).toEqual(['primary'])
  } finally {
    release()
  }
})

test('explicit Stop only stops the selected conversation', async ({ page }) => {
  const api = await openPrimary(page)
  const releasePrimary = api.holdNextRun()
  const stop = page.getByRole('button', { name: '停止', exact: true })
  let releaseSecondary
  try {
    await send(page, '继续读第一条')
    await expect.poll(() => api.runsSent().map(({ video_id }) => video_id)).toEqual(['primary'])
    await conversation(page, SECONDARY).click()
    await expect(page.getByRole('heading', { name: SECONDARY, exact: true })).toBeVisible()

    releaseSecondary = api.holdNextRun()
    await send(page, '看看第二条')
    await expect.poll(() => api.runsSent().map(({ video_id }) => video_id)).toEqual(['primary', 'secondary'])
    await stop.click()
    await expect(page.getByText('已停止', { exact: true })).toBeVisible()

    await conversation(page, PRIMARY).click()
    await expect(stop).toBeVisible()
    await expect(page.getByText('已停止', { exact: true })).toHaveCount(0)
    releasePrimary()
    await expect(page.locator('.msg--assistant .streaming-text').last()).toContainText('会影响部分药物')
    await expect(stop).toHaveCount(0)
  } finally {
    releasePrimary()
    releaseSecondary?.()
  }
})

test('a question submitted with five links persists once with five answers even when the runs finish in the background', async ({ page }, testInfo) => {
  const api = await openPrimary(page)
  api.batch = {}
  const question = '分别总结这五段视频'
  const submitted = []
  const resolving = []
  let releaseImports
  let releaseAgents
  const importGate = new Promise((resolve) => { releaseImports = resolve })
  const agentGate = new Promise((resolve) => { releaseAgents = resolve })
  await page.route('**/api/link-jobs', async (route) => {
    resolving.push(route.request().postDataJSON().url)
    await importGate
    await route.fallback()
  })
  await page.route('**/api/agent/runs', async (route) => {
    const body = route.request().postDataJSON()
    if (body.question === question) {
      submitted.push(body)
      await agentGate
    }
    await route.fallback()
  })

  const assertAnswers = async () => {
    await expect(page.locator('.msg--user .bubble__text', { hasText: question })).toHaveCount(1)
    await expect(page.locator('.chat__answer-source', { hasText: /^教程[1-5]$/ })).toHaveCount(5)
    await expect(page.locator('.msg--assistant .streaming-text', { hasText: '会影响部分药物' })).toHaveCount(5)
    await expect(page.getByText('已停止', { exact: true })).toHaveCount(0)
  }

  try {
    await send(page, [...LINKS, question].join('\n'))
    await expect.poll(() => [...resolving].sort()).toEqual([...LINKS].sort())
    await conversation(page, SECONDARY).click()
    await expect(page.getByRole('heading', { name: SECONDARY, exact: true })).toBeVisible()
    expect(submitted).toEqual([])
    releaseImports()

    await expect.poll(() => submitted.map(({ video_id }) => video_id).sort()).toEqual(['multi1', 'multi2', 'multi3', 'multi4', 'multi5'])
    expect(submitted.every(({ session_id }) => session_id === 'primary')).toBe(true)
    expect(new Set(submitted.map(({ turn_id }) => turn_id)).size).toBe(1)
    expect(submitted[0].turn_id).toBeTruthy()
    expect(submitted.map(({ source_order }) => source_order).sort()).toEqual([0, 1, 2, 3, 4])
    await expect(page.getByText(question, { exact: true })).toHaveCount(0)
    releaseAgents()

    await expect.poll(() => api.sessions.find(({ summary }) => summary.id === 'primary').detail.messages
      .filter((message) => message.role === 'assistant' && message.turn_id === submitted[0].turn_id).length).toBe(5)
    await conversation(page, PRIMARY).click()
    await assertAnswers()
    await page.reload()
    await page.locator('.btn--history').click()
    await page.locator('.history .session-item__open', { hasText: PRIMARY }).click()
    await assertAnswers()
    await page.screenshot({ path: testInfo.outputPath('grouped-answer-after-reload.png') })
  } finally {
    releaseImports()
    releaseAgents()
  }
})
