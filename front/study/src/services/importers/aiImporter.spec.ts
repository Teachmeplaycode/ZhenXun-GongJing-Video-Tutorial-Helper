import { expect, it, vi } from 'vitest'
import { isRetryableOrganizationTransport, waitForAiImport } from './aiImporter'

it.each([408, 429, 500, 502, 503, 599])('retains the request after HTTP %i', (status) => {
  expect(isRetryableOrganizationTransport(Object.assign(new Error('upstream unavailable'), { status }))).toBe(true)
})

it('distinguishes a lost network response from definitive HTTP and job failures', async () => {
  expect(isRetryableOrganizationTransport(new TypeError('Failed to fetch'))).toBe(true)
  expect(isRetryableOrganizationTransport({ status: 404 })).toBe(false)
  expect(isRetryableOrganizationTransport({ status: 400 })).toBe(false)
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
    status: 'failed', error: 'model failed',
  })))
  try {
    const result = waitForAiImport('model-job', () => {})
    await expect(result).rejects.toMatchObject({ terminal: true, message: 'model failed' })
    await result.catch((error) => expect(isRetryableOrganizationTransport(error)).toBe(false))
  } finally {
    fetchMock.mockRestore()
  }
})
