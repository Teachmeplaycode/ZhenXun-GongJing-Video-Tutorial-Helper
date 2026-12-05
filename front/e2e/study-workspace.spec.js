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
      answer: '选中并对齐物体', explanation: '对齐后再应用变换。', options: [],
      knowledgeIds: [POINT.id], raw: '', confidence: 0.9, warnings: [], enabled: true,
    })),
  }
}

test('video questions enter the original workbench and follow-up instructions reuse the draft', async ({ page }) => {
  const mock = new MockApi(page)
  await mock.install()
  const requests = []
  await page.route('**/api/study/questions', async (route) => {
    const data = route.request().postDataJSON()
    requests.push(data)
    await route.fulfill({ json: draft(data.question_count) })
  })
  await page.goto('/')
  await page.locator('.import-control__link').fill(VIDEO)
  await page.locator('.import-control__submit').click()
  await expect(page.locator('.composer__input')).toBeVisible()

  const rail = page.getByRole('navigation', { name: '工作区导航' })
  await rail.getByRole('button', { name: '学习练习' }).click()
  const study = page.getByRole('complementary', { name: '对话出题' })
  await study.getByLabel('题数').fill('3')
  await study.getByLabel('出题要求').fill('优先考操作顺序')
  const embed = page.frameLocator('iframe[title="Recall 学习工作台"]')
  await study.getByRole('button', { name: '生成题目' }).click()
  await expect(study.getByText('已生成 3 道题')).toBeVisible()
  expect(requests[0]).toMatchObject({ session_id: 'job1', question_count: 3, instruction: '优先考操作顺序' })
  await expect(embed.getByText('测试视频练习', { exact: true }).first()).toBeVisible()

  await study.getByLabel('出题要求').fill('加一题并把难度提高')
  await study.getByLabel('题数').fill('4')
  await study.getByRole('button', { name: '按要求调整' }).click()
  await expect(study.getByText('已生成 4 道题')).toBeVisible()
  expect(requests[1]).toMatchObject({ question_count: 4, instruction: '优先考操作顺序\n加一题并把难度提高' })
  expect(requests[1].previous_questions).toHaveLength(3)
  const railBackground = await rail.evaluate((node) => getComputedStyle(node).backgroundColor)
  await expect(study).toHaveCSS('background-color', railBackground)
  await page.screenshot({ path: test.info().outputPath('study-workspace.png') })

  await rail.getByRole('button', { name: '个人知识库' }).click()
  const point = embed.getByRole('button', { name: /^观察操作顺序/ })
  await point.press('Enter')
  await expect(embed.getByRole('heading', { name: '观察操作顺序' })).toBeVisible()
  await embed.getByRole('button', { name: /开始背诵/ }).click()
  await embed.getByRole('button', { name: '闪卡', exact: true }).click()
  await embed.getByRole('button', { name: '翻面' }).click()
  await embed.getByRole('button', { name: /^记得/ }).click()
  await rail.getByRole('button', { name: '错题本' }).click()
  await expect(embed.getByRole('heading', { name: '错题本' })).toBeVisible()
  await rail.getByRole('button', { name: '对话' }).click()
  await expect(page.locator('.composer__input')).toBeVisible()
})

test('an existing text question bank opens in the embedded native import review', async ({ page }) => {
  const mock = new MockApi(page)
  await mock.install()
  await page.goto('/')
  await page.getByRole('navigation', { name: '工作区导航' }).getByRole('button', { name: '学习练习' }).click()
  const embed = page.frameLocator('iframe[title="Recall 学习工作台"]')
  await embed.getByRole('radio', { name: '现成题库' }).click()
  await embed.getByRole('checkbox', { name: '用 AI 整理题干、选项和答案' }).uncheck()
  await embed.locator('input[type="file"]').setInputFiles({
    name: '预编题库.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('1. 三加二等于几？\nA. 4\nB. 5\nC. 6\n答案：B\n'),
  })
  await expect(embed.getByRole('textbox', { name: '题干' }).first()).toHaveValue(/三加二等于几/)
})
