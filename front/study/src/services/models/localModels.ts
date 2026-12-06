import { recallApiUrl } from '../recallApi'
export const LOCAL_OLLAMA_URL = 'http://127.0.0.1:11434'
export const OLLAMA_LIBRARY_URL = 'https://ollama.com/search'

const OLLAMA_REGISTRY_PREFIX = /^registry\.ollama\.ai\//i
const OLLAMA_MODEL_ID = /^(?:([a-z0-9][a-z0-9_-]*)\/)?([a-z0-9][a-z0-9._-]*)(?::([a-z0-9][a-z0-9._-]*))?$/i

export type ModelRoleId = 'generator' | 'codeReviewer' | 'assistProvider' | 'completionProvider' | 'typeReviewProvider' | 'visionReviewer'

export type ModelRecommendation = {
  model: string
  label: string
  sizeBytes: number
  roles: ModelRoleId[]
  minMemoryBytes: number
  fits: boolean | null
  recommendedFor: ModelRoleId[]
}

export type LocalModelJob = {
  kind: 'setup' | 'pull'
  status: 'running' | 'complete' | 'failed' | 'cancelled'
  model?: string
  message: string
  progress: number | null
}

export type LocalModelStatus = {
  installed: boolean
  running: boolean
  setupSupported: boolean
  setupHint: string
  machine: {
    platform: 'macos' | 'linux' | 'windows' | 'other'
    arch: string
    memoryBytes: number | null
    freeDiskBytes: number | null
    profile: 'light' | 'balanced' | 'large' | 'unknown'
  }
  recommendations: ModelRecommendation[]
  job: LocalModelJob | null
}

export function isManagedOllamaUrl(url: string): boolean {
  const cleaned = url.trim().replace(/\/+$/, '')
  return cleaned === LOCAL_OLLAMA_URL || cleaned === 'http://localhost:11434'
}

export function formatModelSize(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}

export function ollamaModelPage(value: string, catalogue: readonly Pick<ModelRecommendation, 'model'>[]): string | null {
  const modelId = value.trim().replace(OLLAMA_REGISTRY_PREFIX, '').toLowerCase()
  const parts = modelId.length <= 240 ? OLLAMA_MODEL_ID.exec(modelId) : null
  if (!parts) return null
  const [, namespace, name, tag] = parts
  const path = encodeURIComponent(name)
  if (namespace && namespace !== 'library') return `https://ollama.com/${encodeURIComponent(namespace)}/${path}`

  const entries = catalogue.map(({ model }) => model.toLowerCase())
  if (!entries.some((model) => model.split(':', 1)[0] === name)) return null
  const exactTag = tag && entries.includes(`${name}:${tag}`)
  return `https://ollama.com/library/${path}${exactTag ? `:${encodeURIComponent(tag)}` : ''}`
}

async function localModelsRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(recallApiUrl(`/api/local-models/${path}`), init)
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) {
    const detail = typeof payload?.detail === 'string' ? payload.detail : ''
    const fallback = response.status === 422 && path === 'pull'
      ? '请填写 Ollama 模型库中的名称，例如 qwen3.5:9b。'
      : '本地模型服务暂时不可用，请确认后端已启动。'
    throw new Error(detail || fallback)
  }
  return payload as T
}

export function getLocalModelStatus(signal: AbortSignal): Promise<LocalModelStatus> {
  return localModelsRequest('status', { signal, cache: 'no-store' })
}

export async function updateLocalModelJob(action: 'setup' | 'pull' | 'cancel', model?: string): Promise<LocalModelJob> {
  const result = await localModelsRequest<{ job: LocalModelJob }>(action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(model ? { model } : {}),
  })
  return result.job
}
