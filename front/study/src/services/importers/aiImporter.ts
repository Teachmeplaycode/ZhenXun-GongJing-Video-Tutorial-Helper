import { recallApiUrl } from '../recallApi'
import type { AiImportJob, AiSettings, ImportedText, ImportMode, ParsedQuestion, QuestionType } from '../../types'
import { readLocal, removeLocal, writeLocal } from '../db/browserStorage'

export const PENDING_IMPORT_KEY = 'review.pending-ai-import'

export async function aiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(recallApiUrl(`/api/ai${path}`), init)
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    throw Object.assign(new Error(typeof payload?.detail === 'string' ? payload.detail : 'AI 服务暂时不可用，请确认后端已启动'), { status: response.status })
  }
  return payload as T
}

export function getAiSettings(): Promise<AiSettings> {
  return aiRequest('/settings')
}

export type MaterialOptions = { perPoint: number; types: QuestionType[]; search: boolean }

export async function startAiImport(
  file: File,
  mode: ImportMode = 'questions',
  options?: MaterialOptions,
  background?: { requestId: string; signal: AbortSignal },
): Promise<AiImportJob> {
  if (file.size > 25 * 1024 * 1024) throw new Error('文件不能超过 25MB')
  const body = new FormData()
  body.append('file', file)
  body.append('mode', mode)
  if (options) {
    body.append('perPoint', String(options.perPoint))
    body.append('types', options.types.join(','))
  }
  if (mode === 'material') body.append('search', String(options?.search ?? false))
  if (background) body.append('request_id', background.requestId)
  const job = await aiRequest<AiImportJob>('/imports', { method: 'POST', body, signal: background?.signal })
  if (!background) writeLocal(PENDING_IMPORT_KEY, job.id)
  return job
}

export async function waitForAiImport(id: string, onProgress: (job: AiImportJob) => void | Promise<void>, signal?: AbortSignal): Promise<ImportedText> {
  while (true) {
    let job: AiImportJob
    try {
      job = await aiRequest<AiImportJob>(`/imports/${encodeURIComponent(id)}`, { signal })
    } catch (error) {
      if (error instanceof Error && 'status' in error && error.status === 404 && readLocal(PENDING_IMPORT_KEY) === id) removeLocal(PENDING_IMPORT_KEY)
      throw error
    }
    await onProgress(job)
    if (job.status === 'complete' && job.result) return job.result
    if (job.status === 'failed' || job.status === 'cancelled') {
      if (readLocal(PENDING_IMPORT_KEY) === id) removeLocal(PENDING_IMPORT_KEY)
      throw new Error(job.error || '已取消导入')
    }
    await new Promise((resolve) => setTimeout(resolve, 1400))
  }
}

export async function startKnowledgeImport(sourceFile: string, questions: ParsedQuestion[]): Promise<AiImportJob> {
  const job = await aiRequest<AiImportJob>('/imports/knowledge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sourceFile,
      questions: questions.slice(0, 1500).map((question) => ({ id: question.id, stem: question.stem.slice(0, 4000), answer: question.answer.slice(0, 4000) })),
    }),
  })
  writeLocal(PENDING_IMPORT_KEY, job.id)
  return job
}
