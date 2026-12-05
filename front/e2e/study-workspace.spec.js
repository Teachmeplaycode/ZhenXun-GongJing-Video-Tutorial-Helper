import { expect, test } from '@playwright/test'
import { MockApi } from './mock-api.js'

const VIDEO = 'https://www.bilibili.com/video/BV1TEST00001'
const POINT = {
  id: 'video-01', title: '观察操作顺序', chapter: '视频教程', summary: '先对齐物体，再应用变换。',
  keyPoints: ['选中物体', '确认变换'], terms: ['变换'], importance: 2, prerequisites: [], related: [],
}

function draft(count) {
  return {
    title: '测试视频练习',
    sourceFile: '测试视频',
    text: '先对齐物体，再应用变换。',
    knowledge: [POINT],
    importWarnings: [],
    questions: Array.from({ length: count }, (_, index) => ({
      id: `q-${index + 1}`, type: 'short', stem: `第 ${index + 1} 道，先做什么？`,
      answer: '选中并对齐物体', explanation: '对齐后再应用变换。', options: [], knowledgeIds: [POINT.id], raw: '', confidence: 0.9, warnings: [], enabled: true,
    })),
  }
}

function openPractice(page) {
  const rail = page.getByRole('navigation', { name: '工作区导航' })
  return rail.getByRole('button', { name: '学习练习' }).click().then(() => ({
    rail,
    study: page.getByRole('region', { name: '学习练习' }),
    embed: page.frameLocator('iframe[title="学习工作台"]'),
  }))
}

async function captureQuestions(page) {
  const requests = []
  await page.route('**/api/study/questions', async (route) => {
    const body = route.request().postDataJSON()
    requests.push(body)
    await route.fulfill({ json: draft(body.question_count) })
  })
  return requests
}

async function openQuestionSettings(page, study) {
  await study.getByRole('button', { name: /出题设置/ }).click()
  const dialog = page.getByRole('dialog', { name: '出题设置', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

test('video questions and follow-up instructions run in the same conversation', async ({ page }) => {
  const mock = new MockApi(page)
  await mock.install()
  const requests = await captureQuestions(page)
  await page.goto('/')
  await page.locator('.import-control__link').fill(VIDEO)
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.composer__input')).toBeVisible()

  const { rail, study, embed } = await openPractice(page)
  const settings = await openQuestionSettings(page, study)
  await settings.getByRole('radio', { name: /测试视频：柚子与药物/ }).check()
  await settings.getByLabel('题目数量').fill('3')
  await page.screenshot({ path: test.info().outputPath('question-settings-desktop.png'), animations: 'disabled' })
  await settings.getByRole('button', { name: '确认', exact: true }).click()
  await expect(settings).toBeHidden()
  expect(requests).toHaveLength(0)
  await study.getByLabel('练习要求').fill('优先考操作顺序')
  await study.getByRole('button', { name: '发送' }).click()
  await expect(study.getByText('已生成 3 道题')).toBeVisible()
  expect(requests[0]).toMatchObject({ session_id: 'job1', question_count: 3, instruction: '优先考操作顺序' })

  await study.getByLabel('练习要求').fill('难度提高，改成 4 道')
  await study.getByRole('button', { name: '发送' }).click()
  await expect(study.getByText('已生成 4 道题')).toBeVisible()
  expect(requests[1]).toMatchObject({ session_id: 'job1', question_count: 4, instruction: '优先考操作顺序\n难度提高，改成 4 道' })
  expect(requests[1].previous_questions).toHaveLength(3)
  const railBackground = await rail.evaluate((node) => getComputedStyle(node).backgroundColor)
  await expect(study).toHaveCSS('background-color', railBackground)
  await page.screenshot({ path: test.info().outputPath('study-conversation.png') })

  await study.getByRole('button', { name: '打开题库' }).last().click()
  await expect(embed.getByRole('textbox', { name: '题干' }).first()).toHaveValue(/先做什么/)
  await study.getByRole('button', { name: '返回练习对话' }).click()
  await expect(study.getByText('已生成 4 道题')).toBeVisible()

  await rail.getByRole('button', { name: '个人知识库' }).click()
  await expect(embed.getByRole('button', { name: '知识图谱', exact: true })).toBeVisible()
  await expect(embed.getByRole('button', { name: '记忆曲线', exact: true })).toBeVisible()
  await rail.getByRole('button', { name: '错题本' }).click()
  await expect(embed.getByRole('heading', { name: '错题本' })).toBeVisible()
  await rail.getByRole('button', { name: '对话' }).click()
  await expect(page.locator('.composer__input')).toBeVisible()
})

test('an uploaded question bank retains the original questions', async ({ page }) => {
  const mock = new MockApi(page)
  await mock.install()
  const requests = await captureQuestions(page)
  await page.goto('/')
  const { study, embed } = await openPractice(page)
  await study.locator('input[type="file"]').setInputFiles({
    name: '预编题库.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('1. 三加二等于几？\nA. 4\nB. 5\nC. 6\n答案：B\n'),
  })
  await study.getByRole('button', { name: '发送' }).click()
  await expect(study.getByText('已整理 1 道题')).toBeVisible()
  expect(requests).toHaveLength(0)
  await study.getByRole('button', { name: '打开题库' }).click()
  await expect(embed.getByRole('textbox', { name: '题干' }).first()).toHaveValue(/三加二等于几/)
})

test('lecture notes generate questions and a new topic can search the web', async ({ page }) => {
  const mock = new MockApi(page)
  await mock.install()
  const requests = await captureQuestions(page)
  await page.goto('/')
  const { study } = await openPractice(page)
  await study.locator('input[type="file"]').setInputFiles({
    name: '归一化讲义.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('第一章 归一化\n归一化把特征值映射到指定区间。最大最小值会影响这个过程。'),
  })
  const settings = await openQuestionSettings(page, study)
  await settings.getByLabel('题目数量').fill('2')
  await settings.getByRole('button', { name: '确认', exact: true }).click()
  await expect(settings).toBeHidden()
  await study.getByRole('button', { name: '发送' }).click()
  await expect(study.getByText('已生成 2 道题')).toBeVisible()
  expect(requests[0]).toMatchObject({ question_count: 2, material: { text: expect.stringContaining('归一化把特征值映射') } })
  expect(requests[0]).not.toHaveProperty('topic')

  await study.getByRole('button', { name: '新对话' }).click()
  await study.getByLabel('练习要求').fill('线性方程怎么解？')
  await expect(study.getByRole('button', { name: '联网' })).toHaveAttribute('aria-pressed', 'true')
  await study.getByRole('button', { name: '发送' }).click()
  await expect(study.getByText('已生成 2 道题')).toBeVisible()
  expect(requests[1]).toMatchObject({ question_count: 2, topic: '线性方程怎么解？', web: true, previous_questions: [] })
  expect(requests[1]).not.toHaveProperty('material')
})

test('question settings fit on mobile and cancel preserves the applied source and count', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const mock = new MockApi(page)
  mock.addSession('history-alpha', { title: '第一堂视频课' })
  mock.addSession('history-beta', { title: '第二堂视频课' })
  await mock.install()
  const requests = await captureQuestions(page)
  await page.goto('/')
  const { study } = await openPractice(page)

  await study.getByRole('button', { name: '从历史对话出题', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '出题设置', exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog.and(page.locator('dialog:modal'))).toBeVisible()
  const count = dialog.getByLabel('题目数量')
  const firstVideo = dialog.getByRole('radio', { name: /第一堂视频课/ })
  const secondVideo = dialog.getByRole('radio', { name: /第二堂视频课/ })
  await expect(dialog.getByRole('radio', { name: '不指定历史对话', exact: true })).toBeChecked()
  await expect(count).toHaveValue('8')
  await dialog.getByRole('button', { name: '增加题目' }).click()
  await expect(count).toHaveValue('9')
  await dialog.getByRole('button', { name: '减少题目' }).click()
  await expect(count).toHaveValue('8')

  await firstVideo.check()
  await count.fill('5')
  await dialog.getByRole('button', { name: '确认', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(requests).toHaveLength(0)

  await openQuestionSettings(page, study)
  await secondVideo.check()
  await count.fill('11')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).toBeHidden()

  await openQuestionSettings(page, study)
  await expect(firstVideo).toBeChecked()
  await expect(secondVideo).not.toBeChecked()
  await expect(count).toHaveValue('5')
  await expect.poll(async () => {
    const box = await dialog.boundingBox()
    const { width, height } = page.viewportSize()
    return Boolean(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height)
  }).toBe(true)
  await expect(dialog.getByRole('button', { name: '确认', exact: true })).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath('question-settings-mobile.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: '确认', exact: true }).click()
  await expect(dialog).toBeHidden()

  await study.getByRole('button', { name: '发送' }).click()
  await expect(study.getByText('已生成 5 道题')).toBeVisible()
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ session_id: 'history-alpha', question_count: 5 })
})

test('a pasted video is parsed and used without leaving the study conversation', async ({ page }) => {
  const mock = new MockApi(page)
  await mock.install()
  const requests = await captureQuestions(page)
  await page.goto('/')
  const { study } = await openPractice(page)
  await study.getByLabel('练习要求').fill(`${VIDEO} 出 2 道题`)
  await study.getByRole('button', { name: '发送' }).click()
  await expect(study.getByText('已生成 2 道题')).toBeVisible()
  expect(requests[0]).toMatchObject({ session_id: 'job1', question_count: 2 })
})
