import { expect, test } from '@playwright/test'
import { MockApi } from './mock-api.js'

test('auto-prompts environment setup dialog when required alcedo or study components are missing and installs all', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  await mock.install()

  const installed = new Set(['ffmpeg', 'playwright', 'asr_local'])
  let lastJob = null
  const installRequests = []

  await page.route('**/api/environment/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        platform: 'darwin',
        arch: 'arm64',
        uvAvailable: true,
        items: [
          { id: 'ffmpeg', label: 'FFmpeg', purpose: '视频抽帧与切片', installed: installed.has('ffmpeg'), installable: true, optional: false },
          { id: 'alcedo', label: 'Alcedo 多平台解析器', purpose: '35+ 平台与解析兜底核心组件', installed: installed.has('alcedo'), installable: true, optional: false },
          { id: 'study', label: '学习工作台组件', purpose: 'PyMuPDF / Pillow', installed: installed.has('study'), installable: true, optional: false },
          { id: 'playwright', label: 'Chromium 浏览器组件', purpose: '扫码与查证', installed: installed.has('playwright'), installable: true, optional: false },
          { id: 'asr_local', label: '本机语音转写与 OCR', purpose: 'Whisper', installed: installed.has('asr_local'), installable: true, optional: false },
          { id: 'qwen_asr', label: 'Qwen3-ASR', purpose: '可选', installed: false, installable: true, optional: true },
        ],
        job: lastJob,
      }),
    })
  })

  await page.route('**/api/environment/install', async (route) => {
    const body = route.request().postDataJSON()
    installRequests.push(body.target)
    installed.add(body.target)
    lastJob = {
      target: body.target,
      status: 'complete',
      message: `安装 ${body.target} 完成`,
      exitCode: 0,
      log: [`downloaded ${body.target}`],
    }
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ job: { ...lastJob, status: 'running' } }),
    })
  })

  await page.goto('/')
  const dialog = page.getByRole('dialog', { name: '运行环境缺失提醒' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Alcedo 多平台解析器')
  await expect(dialog).toContainText('学习工作台组件')
  await expect(dialog).not.toContainText('Qwen3-ASR')

  await dialog.getByRole('button', { name: /一键安装全部（2）/ }).click()
  await expect(dialog).toContainText('核心运行环境已全部就绪')
  expect(installRequests).toEqual(['alcedo', 'study'])

  await dialog.getByRole('button', { name: '开始使用' }).click()
  await expect(dialog).toBeHidden()
})
