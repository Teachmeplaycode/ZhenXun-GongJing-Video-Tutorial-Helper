import { test, expect } from '@playwright/test'
import { MockApi, video } from './mock-api.js'

test.use({ reducedMotion: 'no-preference' })

async function openImport(page, { pictures = false } = {}) {
  const mock = new MockApi(page)
  mock.frames = 2
  mock.pictures = pictures
  const title = pictures ? '解析转场图文' : '解析转场教程'
  const source = pictures ? { ...mock.pictureVideo(), title } : video({ title })
  const snapshot = mock.snapshot('job1', { v: source })
  await mock.install()
  await page.addInitScript(({ pictures, snapshot }) => {
    const original = window.fetch.bind(window)
    const outcome = new Promise(resolve => {
      window.releaseImport = () => resolve(Response.json(snapshot))
    })
    const trace = { requestStartedOnHome: [], coveredHome: false, coveredDestination: false, sameWipeRevealed: false }
    window.importHandoff = trace
    window.observeImportHandoff = () => {
      const app = document.querySelector('.app')
      const wipe = app.querySelector('.wipe')
      const pixel = wipe.querySelector('.wipe__pixel:nth-child(81)')
      const destination = pictures ? '.app--pictures .composer__input' : '.app--chat .composer__input'
      // Observe the browser's actual layout changes so Node-side polling cannot miss the swap.
      const observer = new MutationObserver(() => {
        const isHome = app.classList.contains('app--idle')
        const inDestination = Boolean(document.querySelector(destination)?.getClientRects().length)
        const pixelsVisible = pixel.getBoundingClientRect().width > 10
        if (isHome && pixelsVisible) trace.coveredHome = true
        if (inDestination && pixelsVisible) trace.coveredDestination = true
        if (trace.coveredDestination && inDestination && !wipe.getClientRects().length) {
          trace.sameWipeRevealed = wipe.isConnected && wipe === app.querySelector('.wipe')
          observer.disconnect()
        }
      })
      observer.observe(app, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'style'] })
    }
    window.fetch = (input, options) => {
      const pathname = new URL(typeof input === 'string' ? input : input.url, location.href).pathname
      if (pathname === '/api/link-jobs' && options?.method === 'POST') {
        trace.requestStartedOnHome.push(Boolean(document.querySelector('.app--idle .import-control__link')?.getClientRects().length))
        return pictures ? Promise.resolve(Response.json(snapshot)) : outcome
      }
      if (pathname === '/api/link-jobs/job1/events') {
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) { window.importFeed = controller },
        }), { headers: { 'Content-Type': 'text/event-stream' } }))
      }
      return original(input, options)
    }
  }, { pictures, snapshot })
  await page.goto('/')
  const input = page.locator('.import-control__link')
  await input.fill('https://www.bilibili.com/video/BV1TEST00001')
  await page.evaluate(() => window.observeImportHandoff())
  return { input, title, events: mock.jobEvents(source) }
}

async function expectHandoff(page) {
  await expect.poll(() => page.evaluate(() => window.importHandoff)).toEqual({
    requestStartedOnHome: [true],
    coveredHome: true,
    coveredDestination: true,
    sameWipeRevealed: true,
  })
}

async function sendEvents(page, events, { close = false } = {}) {
  await expect.poll(() => page.evaluate(() => Boolean(window.importFeed))).toBe(true)
  await page.evaluate(({ events, close }) => {
    const feed = window.importFeed
    feed.enqueue(new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')))
    if (close) feed.close()
  }, { events, close })
}

test('real import starts under the homepage, crosses the pixel wipe, and keeps streaming in chat', async ({ page }) => {
  const { input, title, events } = await openImport(page)
  await input.evaluate(element => {
    // Both Enter events arrive before the transition has removed the focused homepage input.
    for (let index = 0; index < 2; index += 1) {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    }
  })
  await expectHandoff(page)

  const activity = page.locator('.import-activity__source')
  await expect(activity.getByRole('status')).toHaveText('解析链接')
  await expect(page.locator('.composer__input')).toBeVisible()
  await page.evaluate(() => window.releaseImport())
  await sendEvents(page, events.slice(0, 2))
  await expect(activity).toContainText(title)
  await expect(activity).toContainText('画面 1/2')
  await expect(activity).toHaveAttribute('data-status', 'reading')
  await sendEvents(page, events.slice(2), { close: true })
  await expect(activity).toContainText('画面 2/2 · 语音 12 句')
  await expect(activity.getByRole('status')).toHaveText('解析完成')
})

test('an image result already available during the wipe reveals the picture workspace', async ({ page }) => {
  const { title, events } = await openImport(page, { pictures: true })
  await page.locator('.import-control__submit').click()
  await expectHandoff(page)

  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  await sendEvents(page, events, { close: true })
  await expect(page.locator('.import-activity__source').getByRole('status')).toHaveText('解析完成')
  await expect(page.locator('.app--pictures')).toBeVisible()
  await expect(page.locator('.app--chat')).toHaveCount(0)
})
