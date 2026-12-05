import { recallApiUrl } from '../recallApi'
import type { CodeLanguage, CodeReview, JudgeEnvironment } from '../../types'

export async function judgeRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(recallApiUrl(path), init)
  } catch {
    throw new Error('连接不到本地后端，请先运行 npm run dev:all')
  }
  if (response.status === 404) throw new Error('后端还是旧版本，请重启 npm run dev:all')
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof payload?.detail === 'string' ? payload.detail : '判题服务暂时不可用')
  return payload as T
}

export async function requestCodeReview(input: { language: CodeLanguage; source: string; problem: string; reference: string }): Promise<CodeReview> {
  const review = await judgeRequest<Omit<CodeReview, 'source' | 'language'>>('/api/judge/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, problem: input.problem.slice(0, 8000), reference: input.reference.slice(0, 16000) }),
  })
  return { ...review, source: input.source, language: input.language }
}

export function fetchJudgeEnvironment(): Promise<JudgeEnvironment> {
  return judgeRequest('/api/judge/environment')
}

export function buildJudgeEnvironment(): Promise<{ state: string }> {
  return judgeRequest('/api/judge/environment/build', { method: 'POST' })
}
