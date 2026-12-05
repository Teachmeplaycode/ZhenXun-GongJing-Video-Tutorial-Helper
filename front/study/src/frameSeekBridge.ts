import { onMounted, onUnmounted, watch } from 'vue'
import type { useReviewStore } from './stores/review'
import type { ImportedText, StudySet } from './types'

const CHANNEL = 'frameseek-study'
const MATERIAL_LIMIT = 12_000
type ReviewStore = ReturnType<typeof useReviewStore>
type StudyView = 'knowledge' | 'practice' | 'mistakes'

function currentMaterial(set: StudySet | null) {
  if (!set) return null
  const points = (set.knowledge || []).slice(0, 40).map((point) =>
    [point.title, point.summary, ...(point.keyPoints || [])].filter(Boolean).join('：'),
  )
  const questions = set.questions.filter((question) => question.enabled && !question.ignored).slice(0, 30).map((question) => [
    question.stem,
    ...question.options.map((option) => `${option.label}. ${option.text}`),
    question.answer && `参考答案：${question.answer}`,
    question.explanation,
  ].filter(Boolean).join('\n'))
  const text = [set.sourceFile && `资料：${set.sourceFile}`, ...points, ...questions].filter(Boolean).join('\n\n').slice(0, MATERIAL_LIMIT)
  return { setId: set.id, title: set.title, text }
}

async function navigate(store: ReviewStore, view: StudyView) {
  if (view === 'practice') {
    store.goTo(store.slideIndex)
    return
  }
  if (!store.currentSet) {
    const candidate = view === 'knowledge'
      ? store.recentSets.find((set) => Boolean(set.knowledge?.length))
      : store.recentSets.find((set) => Boolean(store.setSummaries[set.id]?.mistakes)) || store.recentSets[0]
    if (candidate && !store.importing && !store.submitting) await store.loadStudySet(candidate)
  }
  if (store.currentSet && (view === 'mistakes' || store.hasKnowledge)) {
    store.openStation(view === 'knowledge' ? 'graph' : 'mistakes')
  } else {
    store.openLibrary()
  }
}

function isQuizPayload(payload: unknown): payload is ImportedText {
  if (!payload || typeof payload !== 'object') return false
  const candidate = payload as Partial<ImportedText>
  return typeof candidate.title === 'string' && typeof candidate.sourceFile === 'string'
    && Array.isArray(candidate.questions) && candidate.questions.length > 0
}

export function useFrameSeekBridge(store: ReviewStore) {
  const embedded = window.parent !== window
  let ready = false
  let disposed = false
  let queue = Promise.resolve()

  const send = (message: Record<string, unknown>) => {
    if (embedded && !disposed) window.parent.postMessage({ channel: CHANNEL, ...message }, window.location.origin)
  }

  const receive = (event: MessageEvent) => {
    if (!ready || event.origin !== window.location.origin || event.source !== window.parent || event.data?.channel !== CHANNEL) return
    const message = event.data
    queue = queue.then(async () => {
      if (disposed) return
      if (message.type === 'navigate' && ['knowledge', 'practice', 'mistakes'].includes(message.view)) {
        await navigate(store, message.view)
        return
      }
      if (message.type !== 'import-quiz' || typeof message.requestId !== 'string' || !message.requestId || message.requestId.length > 128) return
      const { requestId } = message
      try {
        if (!isQuizPayload(message.payload)) throw new Error('出题结果不完整')
        if (store.importing || store.submitting) throw new Error('请等待当前学习任务结束，再接收题目')
        const set = await store.persistImportedFile({ ...message.payload, text: message.payload.text || '' }, `video_${requestId}`)
        await store.loadStudySet(set)
        store.goTo(1)
        void store.loadSetSummaries()
        send({ type: 'import-result', requestId, ok: true, setId: set.id })
      } catch (error) {
        send({ type: 'import-result', requestId, ok: false, error: error instanceof Error ? error.message : '无法保存出题结果' })
      }
    }).catch((error) => { store.error = error instanceof Error ? error.message : '无法打开学习工作区' })
  }

  watch(() => store.currentSet, (set) => {
    if (ready) send({ type: 'material', material: currentMaterial(set) })
  })

  onMounted(async () => {
    try {
      await store.init()
    } catch (error) {
      store.error = error instanceof Error ? error.message : '无法读取本机题库'
    }
    if (!embedded || disposed) return
    ready = true
    window.addEventListener('message', receive)
    send({ type: 'ready' })
    send({ type: 'material', material: currentMaterial(store.currentSet) })
  })

  onUnmounted(() => {
    disposed = true
    window.removeEventListener('message', receive)
  })
}
