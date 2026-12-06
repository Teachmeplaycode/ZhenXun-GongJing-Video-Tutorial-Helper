const STORAGE_KEY = 'frameseek.study.quiz-prefs.v1'
const PREFS_EVENT = 'frameseek:study-prefs'
const MODELS_EVENT = 'frameseek:study-models-updated'

export const MIN_QUIZ_COUNT = 1
export const MAX_QUIZ_COUNT = 30
export const DEFAULT_STUDY_PREFS = Object.freeze({ types: [], model: 'frameseek', count: '8' })

export const STUDY_MODEL_CHOICES = [
  { id: 'frameseek', label: '帧寻默认', hint: '复用主站模型配置' },
  { id: 'recall-api', label: '云端 API', hint: '使用学习工作台独立云端模型' },
  { id: 'recall-ollama', label: '本地 Ollama', hint: '使用本机 Ollama 模型' },
]

export const QUESTION_TYPE_GROUPS = [
  {
    label: '常用题型',
    options: [
      { value: 'single_choice', label: '单选题' },
      { value: 'multiple_choice', label: '多选题' },
      { value: 'true_false', label: '判断题' },
      { value: 'blank', label: '填空题' },
      { value: 'short', label: '简答题' },
    ],
  },
  {
    label: '理工科',
    options: [
      { value: 'calculation', label: '计算题' },
      { value: 'drawing', label: '作图题' },
      { value: 'proof', label: '证明题' },
    ],
  },
  {
    label: '阅读与表达',
    options: [
      { value: 'reading', label: '阅读理解' },
      { value: 'writing', label: '写作' },
      { value: 'cloze', label: '完形填空' },
      { value: 'translation', label: '翻译' },
      { value: 'vocabulary', label: '词汇' },
    ],
  },
]

const VALID_TYPES = new Set(QUESTION_TYPE_GROUPS.flatMap((group) => group.options.map((option) => option.value)))
const VALID_MODELS = new Set(STUDY_MODEL_CHOICES.map((choice) => choice.id))

export function normalizeStudyPrefs(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const types = Array.isArray(input.types)
    ? [...new Set(input.types.filter((item) => typeof item === 'string' && VALID_TYPES.has(item)))]
    : []
  const model = typeof input.model === 'string' && VALID_MODELS.has(input.model)
    ? input.model
    : DEFAULT_STUDY_PREFS.model
  const parsedCount = Number(input.count)
  const count = Number.isFinite(parsedCount)
    ? String(Math.min(MAX_QUIZ_COUNT, Math.max(MIN_QUIZ_COUNT, Math.round(parsedCount))))
    : DEFAULT_STUDY_PREFS.count
  return { types, model, count }
}

export function loadStudyPrefs(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const raw = storage?.getItem(STORAGE_KEY)
    return raw ? normalizeStudyPrefs(JSON.parse(raw)) : { ...DEFAULT_STUDY_PREFS, types: [] }
  } catch {
    return { ...DEFAULT_STUDY_PREFS, types: [] }
  }
}

export function saveStudyPrefs(patch, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const current = loadStudyPrefs(storage)
  const next = normalizeStudyPrefs({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) })
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage quota or private-mode restrictions; runtime listeners still receive updates.
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: next }))
  }
  return next
}

export function subscribeStudyPrefs(listener) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {}
  const onPrefs = (event) => listener(normalizeStudyPrefs(event?.detail || loadStudyPrefs()))
  const onStorage = (event) => {
    if (event.key === STORAGE_KEY) listener(loadStudyPrefs())
  }
  window.addEventListener(PREFS_EVENT, onPrefs)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(PREFS_EVENT, onPrefs)
    window.removeEventListener('storage', onStorage)
  }
}

export function notifyStudyModelsUpdated() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(MODELS_EVENT))
  }
}

export function subscribeStudyModelsUpdated(listener) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {}
  window.addEventListener(MODELS_EVENT, listener)
  return () => window.removeEventListener(MODELS_EVENT, listener)
}
