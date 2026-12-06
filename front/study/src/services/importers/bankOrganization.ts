import { onUnmounted, watch } from 'vue'
import type { AiImportJob, ImportedText, ParsedQuestion, QuestionOption, StudySet, StudySetAiOrganization } from '../../types'
import type { useReviewStore } from '../../stores/review'
import { getStoredStudySet, listStudyAssets, updateOrganizingStudySet, updateCompletedOrganization } from '../db/indexedDb'
import { applyOrganizationSnapshot } from '../db/organizationSnapshot'
import { normalizeAnswer } from '../grading/normalize'
import { canConfirmQuestionAnswer } from '../questions/questionTypes'
import { applyQuestionExplanation, explanationQuestionKey, normalizeQuestionText } from '../questions/questionExplanation'
import { questionFigureFields, questionFigureIds } from '../questions/questionFigureFields'
import { prepareQuestionFigureAssets } from './figureAssets'
import { buildQuestionsFromImport } from './importedQuestions'
import { aiRequest, isRetryableOrganizationTransport, startAiImport, waitForAiImport } from './aiImporter'
import { applyChoiceSuggestion, canSuggestChoiceAnswer, choiceSuggestionInput, requestChoiceSuggestions } from './choiceSuggestions'

type ReviewStore = ReturnType<typeof useReviewStore>

function indexQuestions(questions: ParsedQuestion[]) {
  const byStem = new Map<string, ParsedQuestion | null>()
  for (const question of questions) {
    const key = explanationQuestionKey(question)
    byStem.set(key, byStem.has(key) ? null : question)
  }
  return byStem
}

function matchingChoiceKey(answer: string, source: QuestionOption[], target: QuestionOption[]): string {
  if (source.length !== target.length) return ''
  const matchingLabels = new Map<string, string>()
  for (const option of source) {
    const text = normalizeQuestionText(option.text)
    const matches = target.filter((candidate) => normalizeQuestionText(candidate.text) === text)
    if (matches.length !== 1) return ''
    matchingLabels.set(option.label.trim().toUpperCase(), matches[0].label.trim().toUpperCase())
  }
  if (new Set(matchingLabels.values()).size !== target.length) return ''
  const labels = [...normalizeAnswer(answer).toUpperCase()].map((label) => matchingLabels.get(label))
  return labels.every(Boolean) ? labels.join('') : ''
}

function applySuggestion(question: ParsedQuestion, candidate: ParsedQuestion) {
  if (!(question.answerNeedsReview || question.optionNeedsReview) || question.answer.trim() || question.ignored) return false
  const answer = candidate.suggestedAnswer || candidate.answer
  const options = candidate.suggestedOptions ?? candidate.options
  if (!canConfirmQuestionAnswer({ ...candidate, options, answer })) return false
  const suggestedAnswer = question.optionNeedsReview ? answer : matchingChoiceKey(answer, options, question.options)
  const suggestedOptions = question.optionNeedsReview ? options : undefined
  if (!canConfirmQuestionAnswer({ ...question, options: suggestedOptions ?? question.options, answer: suggestedAnswer })) return false
  question.suggestedAnswer = suggestedAnswer
  question.suggestedOptions = suggestedOptions
  question.answerRepairNote = candidate.answerRepairNote
  return true
}

function mergeResult(set: StudySet, result: ImportedText, figureIds: Map<string, string>) {
  const rows = buildQuestionsFromImport(result)
  const refs = (ids: string[] | undefined) => (ids ?? []).flatMap((id) => {
    const stored = figureIds.get(id)
    return stored ? [stored] : []
  })
  let suggestedCount = 0
  if (!set.questions.length) {
    set.questions = rows.map((question) => ({
      ...question,
      figureAssetIds: [...new Set(refs(question.figureAssetIds))],
      explanationFigureAssetIds: [...new Set(refs(question.explanationFigureAssetIds))],
    }))
    suggestedCount = set.questions.filter((question) => question.answerNeedsReview && question.suggestedAnswer).length
    if (result.typeReview) set.typeReview = result.typeReview
  } else {
    const candidates = indexQuestions(rows)
    const sources = indexQuestions(set.questions)
    const assigned = new Set(set.questions.flatMap(questionFigureIds))
    for (const question of set.questions) {
      const key = explanationQuestionKey(question)
      const candidate = sources.get(key) === question ? candidates.get(key) : null
      if (!candidate || question.ignored) continue
      applyQuestionExplanation(question, candidate)
      suggestedCount += Number(applySuggestion(question, candidate))
      for (const field of questionFigureFields) {
        for (const id of new Set(refs(candidate[field]))) {
          if (assigned.has(id)) continue
          question[field] = [...(question[field] ?? []), id]
          assigned.add(id)
        }
      }
    }
  }
  const assigned = new Set(set.questions.flatMap(questionFigureIds))
  const known = new Set([...(set.unassignedFigureAssetIds ?? []), ...figureIds.values()])
  set.unassignedFigureAssetIds = [...known].filter((id) => !assigned.has(id))
  return suggestedCount
}

export async function recoverBankExplanations(set: StudySet) {
  const organization = set.aiOrganization
  if (organization?.status !== 'complete' || !organization.jobId || organization.explanationsMerged) return
  const { requestId, jobId } = organization
  const latest = await getStoredStudySet(set.id)
  if (!latest || latest.aiOrganization?.requestId !== requestId || latest.aiOrganization.jobId !== jobId) return
  if (latest.aiOrganization.explanationsMerged) return latest

  let job: AiImportJob | undefined
  try {
    job = await aiRequest<AiImportJob>(`/imports/${encodeURIComponent(jobId)}`, { signal: AbortSignal.timeout(8000) })
    if (job.status !== 'complete') return
  } catch (error) {
    if (!error || typeof error !== 'object' || !('status' in error) || error.status !== 404) throw error
  }
  const candidates = indexQuestions(job?.result ? buildQuestionsFromImport(job.result) : [])
  return updateCompletedOrganization(set.id, requestId, jobId, (bank) => {
    const sources = indexQuestions(bank.questions)
    for (const question of bank.questions) {
      const key = explanationQuestionKey(question)
      const candidate = sources.get(key) === question ? candidates.get(key) : null
      if (candidate) applyQuestionExplanation(question, candidate)
    }
  })
}

const pending = (state?: StudySetAiOrganization) => state?.status === 'queued' || state?.status === 'processing'

async function retryTransport<T>(request: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted()
    try {
      return await request()
    } catch (error) {
      if (attempt === 2 || signal.aborted || !isRetryableOrganizationTransport(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 1000))
    }
  }
}

export function useBankOrganization(store: ReviewStore) {
  const abort = new AbortController()
  let running = false
  const unavailable = new Set<string>()

  function publish(saved: StudySet) {
    store.recentSets = store.recentSets.map((set) => set.id === saved.id ? saved : set)
    const current = store.currentSet
    if (current?.id !== saved.id) return
    if (saved.aiOrganization?.status === 'complete' &&
      (current.aiOrganization?.requestId !== saved.aiOrganization.requestId || current.aiOrganization.status !== 'complete')) {
      const wasEmpty = current.questions.length === 0
      applyOrganizationSnapshot(current, saved)
      if (wasEmpty) store.quizConfig.count = Math.min(20, Math.max(1, store.enabledQuestions.length))
      store.clampQuizCount()
      void store.loadAssetUrls(saved.id)
    }
    current.aiOrganization = saved.aiOrganization
  }

  async function organize(id: string, requestId: string) {
    const set = await getStoredStudySet(id)
    if (set?.aiOrganization?.requestId !== requestId || !pending(set.aiOrganization)) return
    const assets = await listStudyAssets(id)
    const original = assets.find((asset) => asset.id === set.sourceAssetId)
    let state = set.aiOrganization
    const update = async (next: StudySetAiOrganization) => {
      if (JSON.stringify(next) === JSON.stringify(state)) return
      const saved = await updateOrganizingStudySet(id, requestId, (bank) => { bank.aiOrganization = next })
      state = next
      if (saved) publish(saved)
    }
    try {
      if (!original) throw new Error('找不到已保存的源文件')
      let jobId = state.jobId
      if (!jobId) {
        await update({ ...state, status: 'processing', stage: '正在提交已保存的题库' })
        const file = new File([original.blob], set.sourceFile, { type: original.mimeType })
        const job = await retryTransport(
          () => startAiImport(file, 'questions', undefined, { requestId, signal: abort.signal }),
          abort.signal,
        )
        jobId = job.id
        await update({ ...state, jobId })
      }
      const progress = (job: AiImportJob) => update({
        ...state, status: 'processing',
        stage: job.typeReview?.total ? `${job.stage} ${job.typeReview.reviewed}/${job.typeReview.total} 题` : job.stage,
        completedBatches: job.completedBatches, totalBatches: job.totalBatches,
      })
      const activeJobId = jobId
      const result = await retryTransport(() => waitForAiImport(activeJobId, progress, abort.signal), abort.signal)
      if (!result.questions?.length) throw Object.assign(new Error('AI 未返回可核对的题目'), { terminal: true })
      const figures = await prepareQuestionFigureAssets(set, result, assets)
      const warnings = result.importWarnings?.filter((notice) => /批未完整整理|缺少可用题目字段/.test(notice)) ?? []
      if (result.typeReview?.interrupted) warnings.push(`题型复核检查了 ${result.typeReview.reviewed}/${result.typeReview.total} 题后中断。`)
      const preview = await getStoredStudySet(id)
      if (!preview || preview.aiOrganization?.requestId !== requestId) return
      mergeResult(preview, result, figures.byId)
      const missing = preview.questions.filter((question) =>
        question.answerNeedsReview && !question.suggestedAnswer && canSuggestChoiceAnswer(question)
          && !store.answerSuggestionsPending[`${id}:${question.id}`],
      )
      const directSuggestions: Awaited<ReturnType<typeof requestChoiceSuggestions>>['suggestions'] = {}
      if (missing.length) {
        await update({ ...state, stage: 'AI 正在补全缺失的答案' })
        for (let index = 0; index < missing.length; index += 12) {
          const group = missing.slice(index, index + 12)
          try {
            const response = await requestChoiceSuggestions(group, abort.signal)
            Object.assign(directSuggestions, response.suggestions)
          } catch {
            if (abort.signal.aborted) return
            warnings.push('部分缺答案题可在题目卡中单独请求 AI 解答。')
            break
          }
        }
      }
      const saved = await updateOrganizingStudySet(id, requestId, (bank) => {
        let suggestedCount = mergeResult(bank, result, figures.byId)
        const fingerprints = new Map(missing.map((question) => [question.id, JSON.stringify(choiceSuggestionInput(question))]))
        for (const question of bank.questions) {
          if (!question.suggestedAnswer && fingerprints.get(question.id) === JSON.stringify(choiceSuggestionInput(question))) {
            suggestedCount += Number(applyChoiceSuggestion(question, directSuggestions[question.id]))
          }
        }
        bank.aiOrganization = { requestId, jobId, status: 'complete', explanationsMerged: true, suggestedCount, warning: warnings.join(' ') || undefined }
      }, figures.assets)
      if (saved) publish(saved)
    } catch (error) {
      if (abort.signal.aborted) return
      await update({
        ...state, status: 'failed',
        error: error instanceof Error ? error.message : 'AI 整理暂时失败',
        retrySameRequest: isRetryableOrganizationTransport(error),
      })
    }
  }

  async function run() {
    if (running || abort.signal.aborted || store.importing) return
    const request = store.recentSets.find((set) =>
      pending(set.aiOrganization) && set.aiOrganization && !unavailable.has(set.aiOrganization.requestId),
    )
    if (!request?.aiOrganization) return
    const { id } = request
    const { requestId } = request.aiOrganization
    running = true
    try {
      const work = () => organize(id, requestId)
      if (navigator.locks) {
        await navigator.locks.request(`recall-organize-${id}`, { signal: abort.signal }, work)
      } else await work()
      // Another tab may have finished the job while this tab waited for its lock.
      const saved = await getStoredStudySet(id)
      if (saved && !pending(saved.aiOrganization)) publish(saved)
      else unavailable.add(requestId)
    } catch {
      // If the local DB cannot be updated, resume from its last checkpoint after reopening.
      unavailable.add(requestId)
    } finally {
      running = false
      void run()
    }
  }

  watch(() => [store.importing, store.recentSets], () => void run(), { flush: 'post', immediate: true })
  onUnmounted(() => abort.abort())
}
