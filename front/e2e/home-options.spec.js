import { test, expect } from '@playwright/test'
import { MockApi } from './mock-api.js'

const LINK = 'https://www.bilibili.com/video/BV1TEST00001'
const SHORT = 'https://b23.tv/demo01'

function paste(locator, text) {
  return locator.evaluate((element, value) => {
    const data = new DataTransfer()
    data.setData('text/plain', value)
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
}

test('home: pasted links are removable platform labels until the draft is sent', async ({ page }) => {
  const mock = new MockApi(page)
  await mock.install()
  await page.goto('/')
  const input = page.getByRole('textbox', { name: '视频链接或问题' })
  await input.fill('第三步点哪个按钮？')
  await paste(input, `【教程】${LINK}`)
  await paste(input, SHORT)
  await paste(input, LINK)
  const attachments = page.getByRole('list', { name: '已添加内容' })
  await expect(attachments.getByRole('listitem')).toHaveCount(2)
  await expect(attachments).toContainText('B 站链接')
  await expect(input).toHaveValue('第三步点哪个按钮？')
  expect(mock.requests.filter(r => r.method === 'POST' && r.path === '/api/link-jobs')).toHaveLength(0)
  await attachments.getByRole('button', { name: '移除B 站链接 2' }).click()
  await expect(input).toBeFocused()
  await expect(attachments.getByRole('listitem')).toHaveCount(1)
  await input.press('Enter')
  await expect(page.locator('.chat-shell')).toBeVisible()
  expect(mock.requests.filter(r => r.method === 'POST' && r.path === '/api/link-jobs')).toHaveLength(1)
})

test('home: newlines and IME confirmation do not send the draft', async ({ page }) => {
  const mock = new MockApi(page)
  await mock.install()
  await page.goto('/')
  const input = page.getByRole('textbox', { name: '视频链接或问题' })
  await paste(input, LINK)
  await input.fill('手机上的问题')
  await input.evaluate(el => el.setSelectionRange(el.value.length, el.value.length))
  await input.press('Shift+Enter')
  await input.press('a')
  await expect(input).toHaveValue('手机上的问题\na')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  expect(mock.requests.filter(r => r.method === 'POST' && r.path === '/api/link-jobs')).toHaveLength(0)
  await expect(page.locator('.import-slide')).toBeVisible()
})

test('home: typed links and ordinary questions share the input', async ({ page }) => {
  await new MockApi(page).install()
  await page.goto('/')
  const input = page.getByRole('textbox', { name: '视频链接或问题' })
  await input.fill('我的问题还没写完')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await input.fill(LINK)
  await expect(page.getByRole('list', { name: '已添加内容' })).toContainText('B 站链接')
  await page.getByRole('button', { name: '移除B 站链接' }).click()
  await expect(input).toBeEmpty()
})

test('home: sampling opens in a modal without resizing the composer', async ({ page }) => {
  await new MockApi(page).install()
  await page.goto('/')
  const box = page.locator('.home-composer__box')
  await expect(box).toHaveCSS('backdrop-filter', 'blur(18px)')
  const control = box.getByRole('button', { name: /解析设置/ })
  const before = await box.boundingBox()
  await control.click()
  const dialog = page.getByRole('dialog', { name: '视频解析设置' })
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate(element => element.matches(':modal'))).toBe(true)
  expect(await box.boundingBox()).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(control).toBeFocused()
})
