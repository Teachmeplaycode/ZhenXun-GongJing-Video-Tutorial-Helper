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
  await expect(dialog).toContainText('本地运行环境已全部就绪')
  expect(installRequests).toEqual(['alcedo', 'study'])

  await dialog.getByRole('button', { name: '开始使用' }).click()
  await expect(dialog).toBeHidden()
})

test('lazy one-click local AI setup installs Ollama, pulls recommended model, and saves pure-local routing', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zhenxun.guide.v1', '1'))
  const mock = new MockApi(page)
  mock.settingsValues.LLM_API_KEY = { configured: false, source: null, overridden_by_env: false }
  await mock.install()

  let ollamaRunning = false
  let pulledModels = []
  let localJob = null
  const actions = []

  await page.route('**/api/environment/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        platform: 'darwin',
        arch: 'arm64',
        uvAvailable: true,
        items: [
          { id: 'ffmpeg', label: 'FFmpeg', purpose: '视频抽帧与切片', installed: true, installable: true, optional: false },
          { id: 'alcedo', label: 'Alcedo 多平台解析器', purpose: '核心兜底', installed: true, installable: true, optional: false },
          { id: 'study', label: '学习工作台组件', purpose: 'PyMuPDF', installed: true, installable: true, optional: false },
          { id: 'playwright', label: 'Chromium', purpose: '查证', installed: true, installable: true, optional: false },
          { id: 'asr_local', label: 'Whisper', purpose: '转写', installed: true, installable: true, optional: false },
        ],
        job: null,
      }),
    })
  })

  await page.route('**/api/study/recall/api/local-models/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        installed: ollamaRunning,
        running: ollamaRunning,
        setupSupported: true,
        catalog: [{ model: 'qwen3.5:9b', label: 'Qwen 3.5 9B', recommended: true, fits: true, sizeBytes: 5600000000 }],
        job: localJob,
      }),
    })
  })

  await page.route('**/api/study/recall/api/ai/ollama', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ running: ollamaRunning, models: pulledModels }),
    })
  })

  await page.route('**/api/study/recall/api/local-models/setup', async (route) => {
    actions.push('setup')
    ollamaRunning = true
    localJob = { kind: 'setup', status: 'complete', message: 'Ollama 已启动', progress: 100 }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ job: { ...localJob, status: 'running' } }) })
  })

  await page.route('**/api/study/recall/api/local-models/pull', async (route) => {
    const body = route.request().postDataJSON()
    actions.push(`pull:${body.model}`)
    pulledModels = [{ name: body.model, size: 5600000000 }]
    localJob = { kind: 'pull', model: body.model, status: 'complete', message: '下载完成', progress: 100 }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ job: { ...localJob, status: 'running' } }) })
  })

  await page.goto('/')
  const dialog = page.getByRole('dialog', { name: '运行环境缺失提醒' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Ollama + qwen3.5:9b')

  await dialog.getByRole('button', { name: '一键配好纯本地模式（免 Key）' }).click()
  await expect(dialog).toContainText('本地运行环境已全部就绪')
  expect(actions).toEqual(['setup', 'pull:qwen3.5:9b'])

  const savedPut = mock.requests.find((r) => r.method === 'PUT' && r.path === '/api/settings')
  expect(savedPut.body.values).toMatchObject({
    ROUTE_CHAT: 'local',
    ROUTE_VISION: 'local',
    ASR_BACKEND: 'auto',
    LOCAL_LLM_MODEL: 'qwen3.5:9b',
    ROUTE_FALLBACK_CLOUD: 'off',
  })
})
