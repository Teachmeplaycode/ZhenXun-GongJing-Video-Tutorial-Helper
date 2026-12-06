import { beforeEach, expect, it, vi } from 'vitest'
import { retryOrganizingStudySet } from './indexedDb'
import type { StudySet } from '../../types'

const { get, put, transaction } = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  transaction: vi.fn(),
}))

vi.mock('idb', () => ({ openDB: async () => ({ transaction }) }))

const bank: StudySet = {
  id: 'test-bank', title: '题库', sourceFile: '题库.docx', sourceAssetId: 'test-source',
  questions: [], createdAt: 1, updatedAt: 2,
}

beforeEach(() => {
  get.mockReset()
  put.mockReset()
  transaction.mockReset()
  transaction.mockReturnValue({ store: { get, put }, done: Promise.resolve() })
})

it('keeps the request and remote job after an uncertain transport failure', async () => {
  get.mockResolvedValue({
    ...bank,
    aiOrganization: {
      status: 'failed', requestId: 'same-request', jobId: 'known-job',
      retrySameRequest: true, completedBatches: 2, totalBatches: 5, error: 'connection interrupted',
    },
  })
  const result = await retryOrganizingStudySet(bank.id, 'same-request', 'unused-new-request')
  expect(transaction).toHaveBeenCalledWith('studySets', 'readwrite')
  expect(result).toEqual({
    ...bank,
    aiOrganization: {
      status: 'queued', requestId: 'same-request', jobId: 'known-job', completedBatches: 2, totalBatches: 5,
    },
  })
  expect(put).toHaveBeenCalledOnce()
  expect(put).toHaveBeenCalledWith(result)
})

it.each([
  { status: 'failed', requestId: 'different-request' },
  { status: 'processing', requestId: 'clicked-request' },
])('does not replace a request from stale UI ($status)', async (aiOrganization) => {
  get.mockResolvedValue({ ...bank, aiOrganization })
  expect(await retryOrganizingStudySet(bank.id, 'clicked-request', 'new-request')).toBeUndefined()
  expect(put).not.toHaveBeenCalled()
})

it('only creates a fresh request when the previous job is definitively failed', async () => {
  get.mockResolvedValue({ ...bank, aiOrganization: { status: 'failed', requestId: 'failed-request', jobId: 'failed-job' } })
  const result = await retryOrganizingStudySet(bank.id, 'failed-request', 'new-request')
  expect(result).toEqual({ ...bank, aiOrganization: { status: 'queued', requestId: 'new-request' } })
  expect(put).toHaveBeenCalledWith(result)
})
