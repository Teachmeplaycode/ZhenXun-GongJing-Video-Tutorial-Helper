import { defineStore } from 'pinia'
import type {
  Attempt,
  CodeLanguage,
  CodeSubmission,
  GradedQuestion,
  ImportedText,
  KnowledgeMastery,
  KnowledgePoint,
  OcrBox,
  MistakeEntry,
  RecallRating,
  WebCheck,
  ParsedQuestion,
  QuestionOption,
  QuestionType,
  QuizQuestion,
  ReviewMode,
  StudySet,
  UserAnswer,
} from '../types'
import {
  clearStudySets,
  deleteStudySet as deleteStoredStudySet,
  listStudyAssets,
  listAttempts,
  listReviewStats,
  saveAttempt,
  saveStudyAssets,
  saveImportedStudySet,
  retryOrganizingStudySet,
  saveStudySet,
  listStudySets,
  recordReviewStats,
  reviseAttemptAssessment,
  reviseAttemptLanguageReviews,
  createKnowledgeStatId,
  listKnowledgeStats,
  saveKnowledgeStat,
  deleteMistake,
  listMistakes,
  listSnapshots,
  saveMistakes,
  saveSnapshot,
} from '../services/db/indexedDb'
import { applyLanguageReview, canSelfAssessResult, gradeQuestion, gradeQuiz, isManualAssessment, isScoreIncluded, summarizeScore, usesRuleBasedScore } from '../services/grading/grader'
import { normalizeAnswer } from '../services/grading/normalize'
import { PRACTICE_QUESTION_TYPES } from '../types'
import { defaultCodeLanguage, runCode } from '../services/judge/codeJudge'
import { rescanPageWithBrowserOcr } from '../services/importers/browserOcr'
import { fetchOcrUpdate, importStudyFile } from '../services/importers/fileImporter'
import { buildQuestionsFromImport, buildQuestionsFromOcrPages } from '../services/importers/importedQuestions'
import { importedAssetsToStudyAssets } from '../services/importers/ocrVisuals'
import { questionFigureFields, questionFigureIds } from '../services/questions/questionFigureFields'
import { restoreStoredDocxFigures } from '../services/importers/restoreStoredDocxFigures'
import { recoverBankExplanations } from '../services/importers/bankOrganization'
import { applyDocxFigureSnapshot, applyOrganizationExplanations } from '../services/db/organizationSnapshot'
import { createManualVisualQuestion } from '../services/questions/manualVisualQuestion'
import { canConfirmQuestionAnswer, canConfirmSuggestedAnswer, hasCompleteChoiceOptions, isPracticeQuestion, needsReadingPassage } from '../services/questions/questionTypes'
import { isChoiceQuestion } from '../services/questions/visualQuestion'
import { restoreLegacyWriting } from '../services/questions/legacyWriting'
import { buildQuizSession } from '../services/quiz/session'
import { aiRequest, getAiSettings, PENDING_IMPORT_KEY, startAiImport, startKnowledgeImport, waitForAiImport } from '../services/importers/aiImporter'
import { applyChoiceSuggestion, canSuggestChoiceAnswer, choiceSuggestionInput, requestChoiceSuggestions } from '../services/importers/choiceSuggestions'
import { canGenerateQuestionExplanation, questionExplanationInput, requestQuestionExplanation } from '../services/importers/questionExplanation'
import { fetchAssistStatus, hintPenalty, writeAssistSettings, type AssistSettings } from '../services/assist/answerAssist'
import { scheduleRecall } from '../services/knowledge/recall'
import { ratingsFromRound } from '../services/knowledge/roundMemory'
import { applyResults, mistakeId } from '../services/mistakes/mistakeBook'
import { computeMastery, graphMetrics as computeGraphMetrics, type GraphMetrics } from '../services/knowledge/mastery'
import { clearQuizDraft, readQuizDraft, writeQuizDraft } from '../services/quiz/draft'
import { readLocal, removeLocal, writeLocal } from '../services/db/browserStorage'
import {
  clampBox,
  cloneStudySet,
  createId,
  mergeOcrPages,
  nextOptionLabel,
} from './reviewHelpers'
import * as reviewGetters from './reviewGetters'
import { createReviewState, type FileBatchSettings, type SettingsTab, type Station } from './reviewState'
import { requestCodeReview } from '../services/judge/codeReview'
import { needsLanguageReview, requestLanguageReview } from '../services/judge/languageReview'
import { writeUiPrefs, type UiPrefs } from '../services/db/uiPrefs'

const PENDING_KNOWLEDGE_SET_KEY = 'review.pending-knowledge-set'

let ocrPollTimer: ReturnType<typeof setTimeout> | null = null
let ocrPollGeneration = 0
let fileImportController: AbortController | null = null
const retryingOrganizations = new Set<string>()
const recoveringExplanations = new Set<string>()

function canonicalChoiceKey(answer: string): string {
  return [...new Set(normalizeAnswer(answer).toUpperCase())].join('')
}

function validateIntakeQuestion(question: ParsedQuestion) {
  const partialLanguageOptions = ['reading', 'passage_cloze'].includes(question.type) && question.options.length === 1
  if (!isChoiceQuestion(question) && !partialLanguageOptions) return
  const completeOptions = hasCompleteChoiceOptions(question.options)
  if (completeOptions && canConfirmQuestionAnswer(question)) {
    question.answer = canonicalChoiceKey(question.answer)
    return
  }

  const originalAnswer = question.answer.trim()
  const detail = originalAnswer ? `本地读到的答案为「${originalAnswer.slice(0, 60)}」。` : ''
  const warning = !completeOptions
    ? `选择项不完整或重复：${detail}请对照原文核对。`
    : `答案与选项不匹配：${detail || '未读到标准答案。'}请对照原文核对。`
  question.answer = ''
  question.answerSource = 'missing'
  question.answerNeedsReview = true
  if (!completeOptions) question.optionNeedsReview = true
  question.warnings = [warning, ...question.warnings]
}

export const useReviewStore = defineStore('review', {
  state: createReviewState,

  getters: {
    enabledQuestions(state): ParsedQuestion[] {
      return reviewGetters.enabledQuestions(state)
    },
    totalAvailable(state): number {
      return reviewGetters.totalAvailable(state)
    },
    reviewQueueCount(state): number {
      return reviewGetters.reviewQueueCount(state)
    },
    availableQuizQuestions(state): ParsedQuestion[] {
      return reviewGetters.availableQuizQuestions(state)
    },
    answeredCount(state): number {
      return reviewGetters.answeredCount(state)
    },
    score(state): number {
      return reviewGetters.score(state)
    },
    filteredResults(state): GradedQuestion[] {
      return reviewGetters.filteredResults(state)
    },
    knowledgePoints(state): KnowledgePoint[] {
      return reviewGetters.knowledgePoints(state)
    },
    knowledgeMastery(state): Map<string, KnowledgeMastery> {
      return reviewGetters.knowledgeMastery(state)
    },
    graphMetrics(state): GraphMetrics {
      return reviewGetters.graphMetrics(state, this.knowledgeMastery)
    },
    recitationQueue(state): KnowledgePoint[] {
      return reviewGetters.recitationQueue(state, this.knowledgeMastery)
    },
    hasKnowledge(state): boolean {
      return Boolean(state.currentSet?.knowledge?.length)
    },
  },

  actions: {
    async init() {
      this.recentSets = await listStudySets()
      const draft = await readQuizDraft()
      const studySet = this.recentSets.find((item) => item.id === draft?.studySetId)
      if (draft && studySet) {
        await this.loadStudySet(studySet, true)
        this.quizQuestions = draft.questions.map((question) => restoreLegacyWriting(question, studySet.sourceFile))
          .filter((question) => !needsReadingPassage(question, studySet.origin))
        if (this.quizQuestions.length) {
          this.answers = draft.answers
          this.codeSubmissions = draft.codeSubmissions ?? {}
          this.codeReviews = draft.codeReviews ?? {}
          this.codeLanguages = draft.codeLanguages ?? {}
          this.hintUsage = draft.hintUsage ?? {}
          this.quizConfig = draft.config
          const activeId = draft.questions[draft.activeQuestionIndex]?.id
          this.activeQuestionIndex = Math.max(0, this.quizQuestions.findIndex((question) => question.id === activeId))
          this.unlockTo(3)
          this.persistQuizDraft()
        } else {
          this.goTo(1)
        }
      }
      const pendingId = readLocal(PENDING_IMPORT_KEY)
      if (pendingId) void this.resumeAiImport(pendingId)
      void this.refreshAssistStatus()
      void this.loadAiSettings()
      void this.loadSetSummaries()
    },

    async loadSetSummaries() {
      const entries = await Promise.all(this.recentSets.slice(0, 8).map(async (set) => {
        const [reviewStats, knowledgeStats, mistakes] = await Promise.all([listReviewStats(set.id), listKnowledgeStats(set.id), listMistakes(set.id)])
        const points = set.knowledge ?? []
        const metrics = computeGraphMetrics(points, computeMastery(points, set.questions, reviewStats, knowledgeStats), knowledgeStats)
        return [set.id, { sync: metrics.sync, due: metrics.due, explored: metrics.explored, total: metrics.total, attempted: reviewStats.length,
          mistakes: mistakes.filter((entry) => !entry.resolved).length }] as const
      }))
      this.setSummaries = Object.fromEntries(entries)
    },

    /** One entry point for practice: resume a running round, otherwise open the setup. */
    openPractice() {
      if (!this.currentSet) return
      if (this.quizQuestions.length && !this.results.length) {
        this.unlockTo(3)
        return
      }
      const { origin, questions } = this.currentSet
      if (!this.enabledQuestions.length && questions.some((question) =>
        !question.ignored && (question.answerNeedsReview || question.optionNeedsReview || needsReadingPassage(question, origin)))) {
        this.goTo(1)
        return
      }
      this.unlockedIndex = Math.max(this.unlockedIndex, 2)
      this.goTo(2)
    },

    goTo(index: number) {
      if (index < 0 || index > this.unlockedIndex) return
      this.station = null
      this.slideIndex = index
    },

    unlockTo(index: number) {
      this.unlockedIndex = Math.max(this.unlockedIndex, index)
      this.station = null
      this.slideIndex = index
    },

    openStation(station: Station, focusId: string | null = null) {
      if (!this.currentSet && station !== 'library' && station !== 'import') return
      this.station = station
      this.focusKnowledgeId = focusId
      window.scrollTo?.(0, 0)
    },

    openLibrary() {
      this.openStation('library')
    },

    async importFiles(files: File[]) {
      if (!files.length || this.importing || this.submitting) return
      const batchId = createId('import')
      this.importBatch = files.map((file, index) => ({ id: `${batchId}_${index}`, name: file.name, status: 'queued' }))
      this.importBatchFiles = Object.fromEntries(files.map((file, index) => [this.importBatch[index].id, file]))
      this.importBatchSettings = {
        mode: this.importMode,
        useAi: this.aiImportEnabled,
        textOcr: this.textOcrEnabled,
        material: { ...this.materialOptions, types: [...this.materialOptions.types] },
      }
      if (!this.materialOptions.types.includes('reading')) this.materialOptions.search = false
      await this.processFileImports(this.importBatchSettings)
    },

    async retryFailedImports() {
      if (this.importing || this.submitting || !this.importBatchSettings) return
      const failed = this.importBatch.filter((item) => item.status === 'failed' && this.importBatchFiles[item.id])
      if (!failed.length) return
      for (const item of failed) {
        item.status = 'queued'
        item.error = undefined
      }
      await this.processFileImports(this.importBatchSettings)
    },

    cancelFileImports() {
      if (!fileImportController) return
      this.importCancelRequested = true
      fileImportController.abort()
    },

    async processFileImports(settings: FileBatchSettings) {
      const controller = new AbortController()
      const { signal } = controller
      fileImportController = controller
      this.importing = true
      this.importCancelRequested = false
      this.error = ''
      const multiFile = this.importBatch.length > 1
      let singleResult: StudySet | undefined
      try {
        for (const item of this.importBatch) {
          if (item.status !== 'queued') continue
          if (signal.aborted) {
            item.status = 'cancelled'
            delete this.importBatchFiles[item.id]
            continue
          }
          item.status = 'processing'
          this.aiJob = null
          try {
            const file = this.importBatchFiles[item.id]
            if (file.size > 25 * 1024 * 1024) throw new Error('文件不能超过 25MB')
            let set: StudySet
            if (settings.mode === 'questions' && settings.useAi) {
              set = await this.intakeQuestionBank(file, settings.textOcr, signal)
            } else if (settings.useAi) {
              if (!item.jobId) {
                this.aiJob = await startAiImport(file, settings.mode, settings.mode === 'material' ? settings.material : undefined)
                item.jobId = this.aiJob.id
              } else {
                writeLocal(PENDING_IMPORT_KEY, item.jobId)
              }
              signal.throwIfAborted()
              const imported = await waitForAiImport(item.jobId, (job) => { this.aiJob = job }, signal)
              signal.throwIfAborted()
              set = await this.persistImportedFile(imported, item.jobId)
            } else {
              let imported = await importStudyFile(file, { textOcrEnabled: settings.textOcr }, signal)
              if (multiFile) imported = await this.collectOcrImport(imported, signal)
              signal.throwIfAborted()
              set = await this.persistImportedFile(imported, item.jobId,
                settings.mode === 'questions' ? { file, organize: false } : undefined)
            }
            item.studySetId = set.id
            item.importWarnings = set.importWarnings
            item.status = 'complete'
            delete this.importBatchFiles[item.id]
            if (item.jobId && readLocal(PENDING_IMPORT_KEY) === item.jobId) removeLocal(PENDING_IMPORT_KEY)
            if (!multiFile) singleResult = set
          } catch (cause) {
            if (signal.aborted) {
              item.status = 'cancelled'
              delete this.importBatchFiles[item.id]
              if (item.jobId) {
                await this.cancelAiImport(item.jobId)
                if (readLocal(PENDING_IMPORT_KEY) === item.jobId) removeLocal(PENDING_IMPORT_KEY)
              }
            } else {
              item.status = 'failed'
              item.error = cause instanceof Error ? cause.message : '导入失败'
              if (this.aiJob?.status === 'failed' || this.aiJob?.status === 'cancelled' || (cause instanceof Error && 'status' in cause && cause.status === 404)) {
                item.jobId = undefined
              }
            }
          }
        }
        if (singleResult) {
          this.quizConfig.reviewMode = 'random'
          await this.loadStudySet(singleResult)
        }
        void this.loadSetSummaries()
      } catch (error) {
        this.error = error instanceof Error ? error.message : '打开导入结果失败'
      } finally {
        fileImportController = null
        this.importing = false
        this.importCancelRequested = false
      }
    },

    async intakeQuestionBank(file: File, textOcrEnabled: boolean, signal: AbortSignal) {
      let imported: ImportedText = {
        title: file.name.replace(/\.[^.]+$/, '') || file.name,
        sourceFile: file.name,
        text: '',
      }
      // Initial intake uses browser parsing only. PDF and other OCR-based formats
      // go straight into the bank for independent background organization.
      if (/\.(?:docx|txt|md|markdown)$/i.test(file.name)) {
        try {
          imported = await importStudyFile(file, { textOcrEnabled }, signal)
        } catch {
          signal.throwIfAborted()
          imported.importWarnings = ['本地读取失败，原文件已保留，等待 AI 整理。']
        }
      }
      signal.throwIfAborted()
      return this.persistImportedFile(imported, undefined, { file, organize: true })
    },

    async retryAiOrganization(setId: string) {
      const saved = this.recentSets.find((set) => set.id === setId)
      if (!saved?.sourceAssetId || saved.aiOrganization?.status !== 'failed' || retryingOrganizations.has(setId)) return
      retryingOrganizations.add(setId)
      try {
        const updated = await retryOrganizingStudySet(setId, saved.aiOrganization.requestId, crypto.randomUUID())
        if (!updated?.aiOrganization) return
        const { aiOrganization } = updated
        this.recentSets = this.recentSets.map((set) => set.id === setId ? { ...set, aiOrganization } : set)
        if (this.currentSet?.id === setId) this.currentSet.aiOrganization = aiOrganization
      } catch (error) {
        this.error = error instanceof Error ? error.message : 'AI 整理重试保存失败'
      } finally {
        retryingOrganizations.delete(setId)
      }
    },

    async resumeAiImport(id = readLocal(PENDING_IMPORT_KEY)) {
      if (!id || this.importing) return
      this.importing = true
      this.error = ''
      try {
        const imported = await waitForAiImport(id, (job) => { this.aiJob = job })
        if (imported.questionLinks && !imported.questions) await this.applyKnowledgeResult(imported, readLocal(PENDING_KNOWLEDGE_SET_KEY))
        else {
          const set = await this.persistImportedFile(imported, id)
          this.quizConfig.reviewMode = 'random'
          await this.loadStudySet(set)
          void this.loadSetSummaries()
        }
        removeLocal(PENDING_IMPORT_KEY)
      } catch (error) {
        this.error = error instanceof Error ? error.message : '恢复导入失败'
      } finally {
        this.importing = false
      }
    },

    async cancelAiImport(jobId?: string) {
      const id = jobId ?? this.aiJob?.id ?? readLocal(PENDING_IMPORT_KEY)
      if (!id) return
      try {
        await aiRequest(`/imports/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
      } catch (error) {
        this.error = error instanceof Error ? error.message : '取消失败'
      }
    },

    async collectOcrImport(imported: ImportedText, signal: AbortSignal): Promise<ImportedText> {
      let ocr = imported.ocr
      if (!ocr?.jobId || ocr.status !== 'processing') return imported
      const jobId = ocr.jobId
      const assets = new Map(ocr.assets.map((asset) => [asset.id, asset]))
      let text = imported.text
      while (ocr.status === 'processing') {
        signal.throwIfAborted()
        const progress = await fetchOcrUpdate(jobId, ocr.processedPages ?? 0, signal)
        if (!progress.ocr) throw new Error('OCR 服务未返回页面')
        for (const asset of progress.ocr.assets) assets.set(asset.id, asset)
        ocr = { ...progress.ocr, pages: mergeOcrPages(ocr.pages, progress.ocr.pages) }
        text = progress.text
        if (ocr.status === 'processing') await new Promise((resolve) => setTimeout(resolve, 650))
      }
      if (ocr.status === 'failed') throw new Error(ocr.error || 'OCR 扫描失败')
      return { ...imported, text, ocr: { ...ocr, assets: [...assets.values()] } }
    },

    async persistImportedFile(imported: ImportedText, jobId?: string, source?: { file: File; organize: boolean }): Promise<StudySet> {
      const id = jobId ? `set_${jobId}` : createId('set')
      const existing = this.recentSets.find((set) => set.id === id)
      if (existing) return existing
      const questions = buildQuestionsFromImport(imported)
      const knowledge = imported.knowledge?.length ? imported.knowledge : undefined
      if (!questions.length && !knowledge && !imported.ocr?.pages.length && !source?.organize) {
        throw new Error('没有识别到题目，请检查文件内容或使用 AI 整理')
      }
      const now = Date.now()
      const sourceAssetId = source ? `${id}_source` : undefined
      const figureAssets = imported.figureAssets ?? []
      const figureIds = new Set(figureAssets.map(({ id }) => id))
      const pendingFigures = new Set(imported.unassignedFigureAssetIds)
      for (const question of questions) {
        if (source?.organize) validateIntakeQuestion(question)
        for (const field of questionFigureFields) {
          const ids = question[field]
          if (ids) question[field] = [...new Set(ids.filter((id) => figureIds.has(id) && !pendingFigures.has(id)))]
        }
      }
      const assignedFigures = new Set(questions.flatMap(questionFigureIds))
      const unassignedFigures = [...figureIds].filter((id) => !assignedFigures.has(id))
      const studySet: StudySet = {
        id,
        title: imported.title,
        sourceFile: imported.sourceFile,
        ...(sourceAssetId ? { sourceAssetId } : {}),
        ...(/\.docx$/i.test(imported.sourceFile) && figureAssets.length ? { docxFigureRecovery: { addedQuestionIds: [] } } : {}),
        ...(source?.organize ? { aiOrganization: { status: 'queued' as const, requestId: crypto.randomUUID() } } : {}),
        questions,
        knowledge,
        origin: knowledge ? 'material' : 'questions',
        typeReview: imported.typeReview,
        importWarnings: imported.importWarnings?.length ? imported.importWarnings : undefined,
        ...(unassignedFigures.length ? { unassignedFigureAssetIds: unassignedFigures } : {}),
        ocr: imported.ocr
          ? {
            enabled: true,
            mode: imported.ocr.mode,
            sourceKind: imported.ocr.sourceKind,
            jobId: imported.ocr.jobId,
            status: imported.ocr.status,
            processedPages: imported.ocr.processedPages,
            totalPages: imported.ocr.totalPages,
            error: imported.ocr.error,
            pages: imported.ocr.pages,
          }
          : undefined,
        createdAt: now,
        updatedAt: now,
      }
      const assets = importedAssetsToStudyAssets([...(imported.ocr?.assets ?? []), ...figureAssets], id, now)
      if (source && sourceAssetId) assets.push({
        id: sourceAssetId,
        studySetId: id,
        mimeType: source.file.type || 'application/octet-stream',
        width: 0,
        height: 0,
        blob: source.file,
        createdAt: now,
      })
      await saveImportedStudySet(studySet, assets)
      this.recentSets = [studySet, ...this.recentSets]
      return studySet
    },

    async loadStudySet(studySet: StudySet, restoringDraft = false) {
      this.stopOcrPolling()
      this.browserOcrDraft = null
      this.browserOcrMessage = ''
      if (!restoringDraft) void clearQuizDraft()
      this.quizQuestions = []
      this.results = []
      this.latestAttempt = null
      this.attemptId = ''
      this.answers = {}
      this.codeSubmissions = {}
      this.codeReviews = {}
      this.codeLanguages = {}
      this.hintUsage = {}
      this.unlockedIndex = 1
      this.currentSet = cloneStudySet(studySet)
      const activeSet = this.currentSet
      const questions = activeSet.questions.map((question) => restoreLegacyWriting(question, studySet.sourceFile))
      const repaired = questions.some((question, index) => question !== activeSet.questions[index])
      if (repaired) {
        activeSet.questions = questions
        this.recentSets = this.recentSets.map((set) => set.id === studySet.id ? { ...set, questions } : set)
      }
      this.quizConfig.count = Math.min(20, Math.max(1, studySet.questions.length))
      this.unlockTo(1)
      if (repaired) await saveStudySet(activeSet)
      if (studySet.sourceAssetId && !studySet.docxFigureRecovery && /\.docx$/i.test(studySet.sourceFile) &&
        (studySet.unassignedFigureAssetIds?.length || studySet.questions.some((question) => questionFigureIds(question).length))) {
        const saved = await restoreStoredDocxFigures(studySet).catch(() => undefined)
        if (saved) {
          this.recentSets = this.recentSets.map((set) => set.id === saved.id ? saved : set)
          if (this.currentSet === activeSet) {
            applyDocxFigureSnapshot(activeSet, saved)
            if (activeSet.questions.length > studySet.questions.length) void this.loadSetSummaries()
          }
        }
      }
      if (this.currentSet !== activeSet) return
      if (activeSet.aiOrganization?.status === 'complete' && activeSet.aiOrganization.jobId &&
        !activeSet.aiOrganization.explanationsMerged && !recoveringExplanations.has(activeSet.id) &&
        activeSet.questions.some((question) => !question.ignored && question.answer.trim() && !question.explanation?.trim())) {
        const requestId = activeSet.aiOrganization.requestId
        recoveringExplanations.add(activeSet.id)
        void recoverBankExplanations(activeSet).then((saved) => {
          if (!saved || saved.aiOrganization?.requestId !== requestId || !saved.aiOrganization.explanationsMerged) return
          this.recentSets = this.recentSets.map((set) => set.id === saved.id ? saved : set)
          const current = this.currentSet
          if (current?.id !== saved.id || current.aiOrganization?.requestId !== requestId) return
          applyOrganizationExplanations(current, saved)
          current.aiOrganization = saved.aiOrganization
        }).catch(() => {
          // Opening a saved bank does not depend on the AI service being available.
        }).finally(() => recoveringExplanations.delete(activeSet.id))
      }
      this.reviewStats = await listReviewStats(studySet.id)
      this.knowledgeStats = await listKnowledgeStats(studySet.id)
      ;[this.mistakes, this.snapshots] = await Promise.all([listMistakes(studySet.id), listSnapshots(studySet.id)])
      const [latest] = await listAttempts(studySet.id)
      if (this.currentSet?.id !== studySet.id) return
      this.latestAttempt = latest ?? null
      this.roundSummary = null
      if (studySet.knowledge?.length) this.openStation('graph')
      await this.loadAssetUrls(studySet.id)
      this.clampQuizCount()
      if (this.currentSet?.id === studySet.id && studySet.ocr?.jobId && studySet.ocr.status === 'processing') {
        this.startOcrPolling(studySet.ocr.jobId)
      }
    },

    async clearRecentSets() {
      await clearQuizDraft()
      await clearStudySets()
      this.recentSets = []
      this.setSummaries = {}
      this.resetActiveStudySet()
    },

    async renameStudySet(id: string, title: string) {
      if (this.importing || this.submitting) throw new Error('请等待当前操作结束后再改名')
      const name = title.trim()
      if (!name || name.length > 120) throw new Error('题库名称需为 1 至 120 个字符')
      const set = this.currentSet?.id === id ? this.currentSet : this.recentSets.find((item) => item.id === id)
      if (!set) throw new Error('题库已不存在')
      const updatedAt = Date.now()
      await saveStudySet({ ...set, title: name, updatedAt })
      if (this.currentSet?.id === id) Object.assign(this.currentSet, { title: name, updatedAt })
      this.recentSets = await listStudySets()
    },

    async deleteStudySet(id: string) {
      if (this.importing || this.submitting) throw new Error('请等待当前操作结束后再删除')
      const activeOcr = this.currentSet?.id === id ? this.currentSet.ocr : undefined
      if (activeOcr?.status === 'processing') this.stopOcrPolling()
      try {
        await deleteStoredStudySet(id)
      } catch (cause) {
        if (this.currentSet?.id === id && activeOcr?.status === 'processing' && activeOcr.jobId) this.startOcrPolling(activeOcr.jobId)
        throw cause
      }
      await clearQuizDraft(id)
      if (this.currentSet?.id === id) this.resetActiveStudySet()
      this.recentSets = this.recentSets.filter((set) => set.id !== id)
      delete this.setSummaries[id]
      this.openLibrary()
    },

    resetActiveStudySet() {
      this.stopOcrPolling()
      this.currentSet = null
      this.replaceAssetUrls({})
      this.reviewStats = []
      this.knowledgeStats = []
      this.mistakes = []
      this.snapshots = []
      this.roundSummary = null
      this.station = null
      this.focusKnowledgeId = null
      this.attemptId = ''
      this.latestAttempt = null
      this.hintUsage = {}
      this.quizQuestions = []
      this.answers = {}
      this.codeSubmissions = {}
      this.codeReviews = {}
      this.codeLanguages = {}
      this.results = []
      this.resultFilter = 'all'
      this.showStandardAnswers = false
      this.browserOcrDraft = null
      this.browserOcrMessage = ''
      this.slideIndex = 0
      this.unlockedIndex = 0
    },

    updateQuestion(id: string, patch: Partial<ParsedQuestion>) {
      const question = this.currentSet?.questions.find((item) => item.id === id)
      if (!question) return
      if (patch.answer !== undefined && !patch.blankAnswers) question.blankAnswers = undefined
      if (patch.type !== undefined) question.suggestedType = undefined
      Object.assign(question, patch)
      if (patch.enabled !== undefined && patch.enabled) {
        question.ignored = false
        question.ocrReviewState = question.ocrReviewState === 'ignored' ? 'needs_review' : question.ocrReviewState
      }
      question.confidence = Math.max(question.confidence, 0.7)
      this.touchCurrentSet()
    },

    async generateQuestionExplanation(id: string) {
      const set = this.currentSet
      const question = set?.questions.find((item) => item.id === id)
      if (!set || !question || !canGenerateQuestionExplanation(question) || needsReadingPassage(question, set.origin)) return
      const key = `${set.id}:${id}`
      if (this.explanationRequestsPending[key]) return
      const input = questionExplanationInput(question)
      const original = JSON.stringify(input)
      const type = question.type
      this.explanationRequestsPending[key] = true
      delete this.explanationErrors[key]
      try {
        const { explanation } = await requestQuestionExplanation(input)
        if (this.currentSet !== set || !set.questions.includes(question) || question.type !== type
          || !canGenerateQuestionExplanation(question)
          || JSON.stringify(questionExplanationInput(question)) !== original) return

        const text = explanation?.trim()
        if (!text) {
          this.explanationErrors[key] = 'AI 暂无足够依据生成解析。'
          return
        }
        question.explanation = text
        question.explanationSource = 'ai'
        await this.saveCurrentSet()
      } catch (error) {
        if (this.currentSet === set) this.explanationErrors[key] = error instanceof Error ? error.message : '暂时无法生成解析，请重试。'
      } finally {
        delete this.explanationRequestsPending[key]
      }
    },

    async suggestQuestionAnswer(id: string) {
      const set = this.currentSet
      const question = set?.questions.find((item) => item.id === id)
      if (!set || !question || !canSuggestChoiceAnswer(question)) return
      const key = `${set.id}:${id}`
      if (this.answerSuggestionsPending[key]) return
      const original = JSON.stringify(choiceSuggestionInput(question))
      this.answerSuggestionsPending[key] = true
      delete this.answerSuggestionErrors[key]
      try {
        const { suggestions } = await requestChoiceSuggestions([question])
        if (this.currentSet !== set || !set.questions.includes(question)
          || JSON.stringify(choiceSuggestionInput(question)) !== original) return
        if (!applyChoiceSuggestion(question, suggestions[id])) {
          this.answerSuggestionErrors[key] = 'AI 没有足够依据判断这道题。'
          return
        }
        await this.saveCurrentSet()
      } catch (error) {
        if (this.currentSet === set) this.answerSuggestionErrors[key] = error instanceof Error ? error.message : '暂时无法给出答案，请重试。'
      } finally {
        delete this.answerSuggestionsPending[key]
      }
    },

    confirmQuestionAnswer(id: string, useSuggestion = false) {
      const question = this.currentSet?.questions.find((item) => item.id === id)
      if (!question || !(question.answerNeedsReview || question.optionNeedsReview)) return
      if (useSuggestion) {
        if (!question.suggestedAnswer || !canConfirmSuggestedAnswer(question)) return
        if (question.suggestedOptions) question.options = question.suggestedOptions.map((option) => ({ ...option }))
        question.answer = question.suggestedAnswer
        question.answerSource = 'ai'
        const reason = question.answerRepairNote?.trim()
        if (reason && !question.explanation?.trim()) {
          question.explanation = reason
          question.explanationSource = 'ai'
        }
      } else {
        if (!canConfirmQuestionAnswer(question)) return
        if (question.answerSource === 'missing') delete question.answerSource
      }
      delete question.answerNeedsReview
      delete question.optionNeedsReview
      delete question.suggestedAnswer
      delete question.suggestedOptions
      delete question.answerRepairNote
      question.warnings = question.warnings.filter((warning) =>
        !['答案与选项不匹配', '选择项不完整或重复', '选项格式无效'].some((prefix) => warning.startsWith(prefix))
        && warning !== '未确定标准答案，提交后需自评' && warning !== '未识别到标准答案',
      )
      if (isChoiceQuestion(question)) question.answer = canonicalChoiceKey(question.answer)
      this.touchCurrentSet()
      this.clampQuizCount()
    },

    updateQuestionVisual(id: string, box: OcrBox) {
      const question = this.currentSet?.questions.find((item) => item.id === id)
      if (!question?.visual) return
      question.visual = {
        ...question.visual,
        source: 'manual',
        box: clampBox(box),
        engine: 'manual',
      }
      question.confidence = Math.max(question.confidence, 0.75)
      question.ocrReviewState = question.ignored ? 'ignored' : 'needs_review'
      this.touchCurrentSet()
    },

    addManualQuestionBox(pageNumber: number, box: OcrBox): string {
      if (!this.currentSet?.ocr) return ''
      const page = this.currentSet.ocr.pages.find((item) => item.pageNumber === pageNumber)
      if (!page) return ''

      const questions = this.currentSet.questions
      const pageQuestions = questions.filter((question) => question.visual?.pageNumber === pageNumber)
      const id = createId('q_manual')
      const question = createManualVisualQuestion(id, page, clampBox(box), pageQuestions.length + 1)

      const lastPageQuestionIndex = questions.reduce((lastIndex, item, index) => (
        item.visual?.pageNumber === pageNumber ? index : lastIndex
      ), -1)
      questions.splice(lastPageQuestionIndex + 1 || questions.length, 0, question)

      page.candidateCount = questions.filter((item) => item.visual?.pageNumber === pageNumber && !item.ignored).length
      page.pageReviewState = 'confirmed'
      this.touchCurrentSet()
      this.clampQuizCount()
      return id
    },

    setQuestionIgnored(id: string, ignored: boolean) {
      const question = this.currentSet?.questions.find((item) => item.id === id)
      if (!question) return
      question.ignored = ignored
      question.enabled = !ignored
      question.ocrReviewState = ignored ? 'ignored' : 'needs_review'
      this.touchCurrentSet()
      this.clampQuizCount()
    },

    setPageIgnored(pageNumber: number, ignored: boolean) {
      const questions = this.currentSet?.questions.filter((question) => question.visual?.pageNumber === pageNumber)
      if (!questions?.length) return
      questions.forEach((question) => {
        question.ignored = ignored
        question.enabled = !ignored
        question.ocrReviewState = ignored ? 'ignored' : 'needs_review'
      })

      const page = this.currentSet?.ocr?.pages.find((item) => item.pageNumber === pageNumber)
      if (page) {
        page.pageReviewState = ignored ? 'ignored' : 'needs_review'
      }

      this.touchCurrentSet()
      this.clampQuizCount()
    },

    updateOption(questionId: string, optionIndex: number, patch: Partial<QuestionOption>) {
      const question = this.currentSet?.questions.find((item) => item.id === questionId)
      const option = question?.options[optionIndex]
      if (!option) return
      Object.assign(option, patch)
      this.touchCurrentSet()
    },

    addOption(questionId: string) {
      const question = this.currentSet?.questions.find((item) => item.id === questionId)
      if (!question) return
      question.options.push({ label: nextOptionLabel(question.options), text: '' })
      this.touchCurrentSet()
    },

    removeOption(questionId: string, optionIndex: number) {
      const question = this.currentSet?.questions.find((item) => item.id === questionId)
      if (!question) return
      question.options.splice(optionIndex, 1)
      this.touchCurrentSet()
    },

    splitQuestion(id: string) {
      const questions = this.currentSet?.questions
      if (!questions) return

      const index = questions.findIndex((question) => question.id === id)
      const question = questions[index]
      if (!question) return

      const pieces = question.answer.split(/\n{2,}/).map((item) => item.trim()).filter(Boolean)
      if (pieces.length < 2) return

      question.answer = pieces[0]
      questions.splice(index + 1, 0, {
        ...structuredClone(question),
        id: createId('q'),
        answer: pieces.slice(1).join('\n\n'),
        raw: pieces.slice(1).join('\n\n'),
        confidence: 0.55,
        warnings: ['由拆分生成，请检查题干和答案'],
      })
      this.touchCurrentSet()
    },

    mergeWithNext(id: string) {
      const questions = this.currentSet?.questions
      if (!questions) return

      const index = questions.findIndex((question) => question.id === id)
      const current = questions[index]
      const next = questions[index + 1]
      if (!current || !next) return

      current.answer = [current.answer, next.answer].filter(Boolean).join('\n\n')
      current.raw = [current.raw, next.raw].filter(Boolean).join('\n\n')
      current.warnings = Array.from(new Set([...current.warnings, '已与下一题合并']))
      for (const field of questionFigureFields) {
        const ids = next[field]
        if (ids?.length) current[field] = [...new Set([...(current[field] ?? []), ...ids])]
      }
      questions.splice(index + 1, 1)
      this.touchCurrentSet()
    },

    moveQuestion(id: string, targetIndex: number) {
      const questions = this.currentSet?.questions
      if (!questions) return

      const fromIndex = questions.findIndex((question) => question.id === id)
      if (fromIndex < 0) return

      const [question] = questions.splice(fromIndex, 1)
      const nextIndex = Math.max(0, Math.min(targetIndex, questions.length))
      questions.splice(nextIndex, 0, question)
      this.touchCurrentSet()
    },

    setAllQuestionsEnabled(enabled: boolean) {
      const questions = this.currentSet?.questions
      if (!questions) return
      questions.forEach((question) => {
        question.enabled = enabled && !question.ignored
      })
      this.touchCurrentSet()
    },

    disableLowConfidence(threshold = 0.65) {
      const questions = this.currentSet?.questions
      if (!questions) return
      questions.forEach((question) => {
        if (question.confidence < threshold) {
          question.enabled = false
          question.ignored = true
          question.ocrReviewState = 'ignored'
        }
      })
      this.touchCurrentSet()
    },

    setMissingAnswerType(type: QuestionType) {
      const questions = this.currentSet?.questions
      if (!questions) return
      questions.forEach((question) => {
        if (!question.answer.trim()) {
          question.type = type
          question.confidence = Math.max(question.confidence, 0.7)
        }
      })
      this.touchCurrentSet()
    },

    async saveCurrentSet() {
      if (!this.currentSet) return
      this.currentSet.updatedAt = Date.now()
      await saveStudySet(this.currentSet)
      this.recentSets = await listStudySets()
    },

    startOcrPolling(jobId: string) {
      this.stopOcrPolling()
      const generation = ocrPollGeneration
      this.ocrPolling = true

      const tick = async () => {
        const done = await this.pollOcrJob(jobId).catch((error: unknown) => {
          if (generation === ocrPollGeneration && this.currentSet?.ocr?.jobId === jobId) {
            this.currentSet.ocr.status = 'failed'
            this.currentSet.ocr.error = error instanceof Error ? error.message : 'OCR 轮询失败'
            this.touchCurrentSet()
          }
          return true
        })

        if (generation !== ocrPollGeneration) return
        if (done || this.currentSet?.ocr?.jobId !== jobId) {
          this.ocrPolling = false
          ocrPollTimer = null
          return
        }

        ocrPollTimer = setTimeout(tick, 1400)
      }

      ocrPollTimer = setTimeout(tick, 650)
    },

    stopOcrPolling() {
      ocrPollGeneration += 1
      if (ocrPollTimer) {
        clearTimeout(ocrPollTimer)
        ocrPollTimer = null
      }
      this.ocrPolling = false
    },

    async pollOcrJob(jobId: string): Promise<boolean> {
      if (!this.currentSet?.ocr || this.currentSet.ocr.jobId !== jobId) return true

      const set = this.currentSet
      const imported = await fetchOcrUpdate(jobId, set.ocr?.processedPages ?? 0)
      if (!this.ocrPolling || this.currentSet !== set) return true
      await this.mergeOcrUpdate(imported)
      return imported.ocr?.status !== 'processing'
    },

    async mergeOcrUpdate(imported: ImportedText) {
      const set = this.currentSet
      const currentOcr = set?.ocr
      if (!set || !currentOcr || !imported.ocr) return

      const existingPages = currentOcr.pages
      const newlyRecognizedPages = imported.ocr.pages.filter((page) => {
        if (!page.lines.length) return false
        const existing = existingPages.find((item) => item.pageNumber === page.pageNumber)
        return !existing || existing.lines.length === 0
      })

      if (imported.ocr.assets.length) {
        await saveStudyAssets(importedAssetsToStudyAssets(imported.ocr.assets, set.id, Date.now()))
      }
      if (this.currentSet !== set || !this.ocrPolling) return

      set.ocr = {
        ...currentOcr,
        jobId: imported.ocr.jobId ?? currentOcr.jobId,
        status: imported.ocr.status,
        processedPages: imported.ocr.processedPages,
        totalPages: imported.ocr.totalPages,
        error: imported.ocr.error,
        pages: mergeOcrPages(existingPages, imported.ocr.pages),
      }

      if (newlyRecognizedPages.length) {
        const questions = buildQuestionsFromOcrPages(newlyRecognizedPages, 'ocr')
        set.questions.push(...questions)
        this.quizConfig.count = Math.min(20, Math.max(1, this.enabledQuestions.length))
      }

      await this.saveCurrentSet()
      if (imported.ocr.assets.length && this.currentSet === set) await this.loadAssetUrls(set.id)
    },

    async requestBrowserRescan(pageNumber: number) {
      if (!this.currentSet?.ocr) return
      const page = this.currentSet.ocr.pages.find((item) => item.pageNumber === pageNumber)
      if (!page) return
      const assetUrl = this.assetUrls[page.assetId]
      if (!assetUrl) {
        this.browserOcrMessage = '当前页图像尚未加载，稍后再试。'
        return
      }

      this.browserOcrBusy = true
      this.browserOcrMessage = '正在准备浏览器 OCR 重扫...'
      this.browserOcrDraft = null

      try {
        const draft = await rescanPageWithBrowserOcr(page, assetUrl)
        this.browserOcrDraft = {
          ...draft,
          engine: 'browser_onnx',
          pageReviewState: draft.pageReviewState ?? 'needs_review',
        }
        this.browserOcrMessage = `浏览器 OCR 已生成第 ${pageNumber} 页结果，确认后可采用。`
      } catch (error) {
        this.browserOcrMessage = error instanceof Error ? error.message : '浏览器 OCR 重扫失败。'
      } finally {
        this.browserOcrBusy = false
      }
    },

    async adoptBrowserOcrDraft() {
      if (!this.currentSet?.ocr || !this.browserOcrDraft) return
      const draft = this.browserOcrDraft
      this.currentSet.ocr.pages = mergeOcrPages(
        this.currentSet.ocr.pages.filter((page) => page.pageNumber !== draft.pageNumber),
        [draft],
      )
      this.currentSet.questions = [
        ...this.currentSet.questions.filter((question) => question.visual?.pageNumber !== draft.pageNumber),
        ...buildQuestionsFromOcrPages([draft], 'ocr'),
      ]
      this.browserOcrDraft = null
      this.browserOcrMessage = `已采用第 ${draft.pageNumber} 页的浏览器 OCR 结果。`
      this.quizConfig.count = Math.min(20, Math.max(1, this.enabledQuestions.length))
      this.touchCurrentSet()
      await this.saveCurrentSet()
    },

    async loadAssetUrls(studySetId: string) {
      const assets = await listStudyAssets(studySetId)
      if (this.currentSet?.id !== studySetId) return
      const urls = typeof URL.createObjectURL === 'function'
        ? Object.fromEntries(assets.filter((asset) => asset.id !== this.currentSet?.sourceAssetId)
          .map((asset) => [asset.id, URL.createObjectURL(asset.blob)]))
        : {}
      this.replaceAssetUrls(urls)
    },

    replaceAssetUrls(urls: Record<string, string>) {
      if (typeof URL.revokeObjectURL === 'function') {
        Object.values(this.assetUrls).forEach((url) => URL.revokeObjectURL(url))
      }
      this.assetUrls = urls
    },

    async finishPreview() {
      await this.saveCurrentSet()
      this.unlockTo(2)
    },

    setQuizTypes(types: QuestionType[]) {
      this.quizConfig.types = types
      this.clampQuizCount()
    },

    setReviewMode(mode: ReviewMode) {
      this.quizConfig.reviewMode = mode
      this.clampQuizCount()
    },

    clampQuizCount() {
      const max = this.availableQuizQuestions.length
      if (max <= 0) return
      this.quizConfig.count = Math.max(1, Math.min(this.quizConfig.count, max))
    },

    startQuiz(pool?: ParsedQuestion[]) {
      if (!this.currentSet || this.submitting) return
      this.clampQuizCount()
      const origin = this.currentSet.origin
      const questions = pool?.filter((question) => isPracticeQuestion(question, origin)) ?? this.enabledQuestions
      const config = pool
        ? { ...this.quizConfig, count: questions.length, reviewMode: 'mistakes_first' as const, types: [...PRACTICE_QUESTION_TYPES] }
        : this.quizConfig
      const quizQuestions = buildQuizSession(questions, config, this.reviewStats)
      if (!quizQuestions.length) return
      this.quizQuestions = quizQuestions
      this.answers = {}
      this.codeSubmissions = {}
      this.codeReviews = {}
      this.codeLanguages = {}
      this.hintUsage = {}
      this.results = []
      this.resultFilter = 'all'
      this.showStandardAnswers = false
      this.activeQuestionIndex = 0
      this.unlockedIndex = 3
      this.unlockTo(3)
      this.persistQuizDraft()
    },

    setAnswer(questionId: string, value: string | string[]) {
      if (this.submitting) return
      this.answers[questionId] = value
      if (this.codeSubmissions[questionId]?.source !== value) delete this.codeSubmissions[questionId]
      this.persistQuizDraft()
    },

    codeLanguageFor(question: QuizQuestion): CodeLanguage {
      return this.codeLanguages[question.id] ?? defaultCodeLanguage(question)
    },

    setCodeLanguage(questionId: string, language: CodeLanguage) {
      if (this.submitting) return
      this.codeLanguages[questionId] = language
      delete this.codeSubmissions[questionId]
      this.persistQuizDraft()
    },

    recordCodeSubmission(question: QuizQuestion, submission: CodeSubmission) {
      if (!this.quizQuestions.includes(question) || this.answers[question.id] !== submission.source || this.codeLanguageFor(question) !== submission.language) return
      this.codeSubmissions[question.id] = submission
      this.persistQuizDraft()
    },

    nextQuestion() {
      this.activeQuestionIndex = Math.min(this.activeQuestionIndex + 1, this.quizQuestions.length - 1)
      this.persistQuizDraft()
    },

    previousQuestion() {
      this.activeQuestionIndex = Math.max(this.activeQuestionIndex - 1, 0)
      this.persistQuizDraft()
    },

    async submitQuiz() {
      if (!this.currentSet || this.submitting || !this.quizQuestions.length) return
      this.submitting = true
      this.error = ''
      const questions = this.quizQuestions
      const studySetId = this.currentSet.id
      const masteryBefore = new Map([...this.knowledgeMastery].map(([id, entry]) => [id, entry.mastery]))
      try {
        const createdAt = Date.now()
        const answers = Object.entries(this.answers).map<UserAnswer>(([questionId, value]) => ({
          questionId,
          value,
        }))
        const results = gradeQuiz(questions, answers, this.codeSubmissions, this.codeReviews)
        for (const grade of results) {
          const { question, userAnswer } = grade
          if (question.type !== 'code' || !question.programming?.tests.length || grade.codeResult || typeof userAnswer !== 'string' || !userAnswer.trim()) continue
          const language = this.codeLanguageFor(question)
          try {
            const result = await runCode(language, userAnswer, question.programming.tests)
            if (this.quizQuestions !== questions) return
            this.recordCodeSubmission(question, { language, source: userAnswer, result })
            Object.assign(grade, gradeQuestion(question, userAnswer, this.codeSubmissions[question.id], this.codeReviews[question.id]))
          } catch (cause) {
            if (this.quizQuestions !== questions) return
            grade.detail = cause instanceof Error ? cause.message : '本地判题未完成，请对照参考解自评'
          }
        }
        // Code without stdin/stdout tests is judged by AI against a real run, unless it already was.
        for (const grade of results) {
          const { question, userAnswer } = grade
          if (question.type !== 'code' || question.programming?.tests.length || typeof userAnswer !== 'string' || !userAnswer.trim()) continue
          if (this.codeReviews[question.id]?.source === userAnswer) continue
          try {
            await this.reviewCode(question)
            if (this.quizQuestions !== questions) return
            Object.assign(grade, gradeQuestion(question, userAnswer, this.codeSubmissions[question.id], this.codeReviews[question.id]))
          } catch (cause) {
            if (this.quizQuestions !== questions) return
            grade.detail = `AI 评判未完成：${cause instanceof Error ? cause.message : '请对照参考解自评'}`
          }
        }
        const isCurrent = () => this.quizQuestions === questions && this.currentSet?.id === studySetId
        await this.reviewLanguageAnswers(results, isCurrent)
        if (!isCurrent()) return
        this.applyHintPenalty(results)
        this.results = results
        this.resultFilter = 'all'
        this.showStandardAnswers = true

        const attempt: Attempt = {
          id: createId('attempt'),
          studySetId,
          answers,
          results,
          score: summarizeScore(results),
          createdAt,
        }

        await saveAttempt(attempt)
        await recordReviewStats(studySetId, results, createdAt)
        const stats = await listReviewStats(studySetId)
        if (this.quizQuestions !== questions) return
        this.attemptId = attempt.id
        this.latestAttempt = attempt
        this.reviewStats = stats
        await this.afterRound(results, masteryBefore, createdAt)
        this.unlockTo(4)
        await clearQuizDraft(studySetId)
      } catch (error) {
        this.error = error instanceof Error ? error.message : '保存作答失败，请重试'
      } finally {
        this.submitting = false
      }
    },

    async reviewLanguageAnswers(results: GradedQuestion[], isCurrent: () => boolean, historical = false) {
      const candidates = results.filter(needsLanguageReview)
      if (!candidates.length) return
      this.answerReviewProgress = { completed: 0, total: candidates.length }
      try {
        for (let start = 0; start < candidates.length; start += 2) {
          if (!isCurrent()) return
          const batch = candidates.slice(start, start + 2)
          const keepScore = batch.map((result) => usesRuleBasedScore(result)
            || (historical && result.status !== 'review' && isScoreIncluded(result)))
          const reviews = await Promise.allSettled(batch.map((result, index) => {
            const visual = result.question.visual
            const savedScore = historical && keepScore[index] ? result.score / hintPenalty(result.hintsUsed ?? 0) : undefined
            return requestLanguageReview(result, visual ? this.assetUrls[visual.assetId] : undefined, savedScore)
          }))
          if (!isCurrent()) return
          reviews.forEach((review, index) => {
            const result = batch[index]
            if (review.status === 'fulfilled') {
              applyLanguageReview(result, review.value, keepScore[index])
              if (historical && !keepScore[index] && result.hintsUsed) {
                result.score *= hintPenalty(result.hintsUsed)
                result.detail += ` · 使用 ${result.hintsUsed} 次提示`
              }
            } else {
              const message = review.reason instanceof Error ? review.reason.message : '判题服务暂时不可用'
              result.detail = `AI 判题未完成：${message}`
            }
          })
          this.answerReviewProgress = { completed: Math.min(start + batch.length, candidates.length), total: candidates.length }
        }
      } finally {
        this.answerReviewProgress = null
      }
    },

    async openReview() {
      if (!this.currentSet || this.submitting) return
      if (this.results.length) this.goTo(4)
      const attempt = this.latestAttempt
      const showingAttempt = Boolean(this.results.length && this.attemptId === attempt?.id)
      if (!attempt || attempt.studySetId !== this.currentSet.id || (this.quizQuestions.length && !showingAttempt)) return
      const sourceFile = this.currentSet.sourceFile
      const results = (showingAttempt ? this.results : attempt.results).map((result) => {
        const question = restoreLegacyWriting(result.question, sourceFile)
        if (question === result.question || isManualAssessment(result)) return { ...result }
        return { ...gradeQuestion(question, result.userAnswer), hintsUsed: result.hintsUsed }
      })
      this.attemptId = attempt.id
      this.results = results
      this.resultFilter = 'all'
      this.showStandardAnswers = true
      this.unlockTo(4)
      this.error = ''
      if (!results.some(needsLanguageReview)) return
      this.submitting = true
      const isCurrent = () => this.attemptId === attempt.id && this.currentSet?.id === attempt.studySetId
      try {
        await this.reviewLanguageAnswers(results, isCurrent, true)
        if (!isCurrent()) return
        if (results.some((result, i) => {
          const prior = attempt.results[i]
          return result.languageReview && (!prior.languageReview || restoreLegacyWriting(prior.question, sourceFile) !== prior.question)
        })) {
          await reviseAttemptLanguageReviews({ ...attempt, results })
          const [attempts, stats, mistakes] = await Promise.all([
            listAttempts(attempt.studySetId), listReviewStats(attempt.studySetId), listMistakes(attempt.studySetId),
          ])
          if (!isCurrent()) return
          const saved = attempts.find((item) => item.id === attempt.id)
          this.latestAttempt = attempts[0] ?? null
          this.reviewStats = stats
          this.mistakes = mistakes
          if (saved) {
            const failures = new Map(results.filter((result) => result.detail.startsWith('AI 判题未完成')).map((result) => [result.question.id, result]))
            this.results = saved.results.map((result) => failures.get(result.question.id) ?? result)
          }
        } else {
          this.results = [...results]
        }
      } catch (error) {
        if (isCurrent()) this.error = error instanceof Error ? error.message : '本轮判题结果未保存'
      } finally {
        this.submitting = false
      }
    },

    async persistQuizDraft() {
      if (!this.currentSet || !this.quizQuestions.length || this.slideIndex !== 3) return
      const questions = this.quizQuestions
      const saved = await writeQuizDraft({
        studySetId: this.currentSet.id, questions: this.quizQuestions, answers: this.answers,
        codeSubmissions: this.codeSubmissions, codeReviews: this.codeReviews, codeLanguages: this.codeLanguages, hintUsage: this.hintUsage,
        activeQuestionIndex: this.activeQuestionIndex, config: this.quizConfig,
      })
      if (this.quizQuestions === questions) this.draftSaveError = saved ? '' : '浏览器存储空间不足，本轮进度暂未自动保存'
    },

    async selfAssessResult(questionId: string, status: 'correct' | 'review' | 'wrong') {
      if (this.submitting) return
      const result = this.results.find((item) => item.question.id === questionId)
      if (!result || !canSelfAssessResult(result)) return

      result.status = status
      result.score = status === 'correct' ? 1 : 0
      result.detail = status === 'correct'
        ? '已标记为掌握'
        : status === 'wrong'
          ? '已标记为未掌握'
          : '保留为待复习'
      try {
        await reviseAttemptAssessment(this.attemptId, questionId, status)
        if (this.currentSet) {
          this.reviewStats = await listReviewStats(this.currentSet.id)
          const { changed } = applyResults(this.mistakes, [result], this.currentSet.id)
          await saveMistakes(changed)
          const changedIds = new Set(changed.map((entry) => entry.id))
          this.mistakes = [...this.mistakes.filter((entry) => !changedIds.has(entry.id)), ...changed]
        }
      } catch {
        this.error = '本次自评尚未保存，请重试'
      }
    },

    restartRandom() {
      this.startQuiz()
    },

    async reviewCode(question: QuizQuestion) {
      const source = this.answers[question.id]
      if (typeof source !== 'string' || !source.trim()) throw new Error('请先写代码')
      this.reviewingCode = question.id
      try {
        const review = await requestCodeReview({ language: this.codeLanguageFor(question), source, problem: question.stem, reference: question.answer })
        this.codeReviews[question.id] = review
        this.persistQuizDraft()
        return review
      } finally {
        if (this.reviewingCode === question.id) this.reviewingCode = null
      }
    },

    setUiPrefs(patch: Partial<UiPrefs>) {
      this.uiPrefs = { ...this.uiPrefs, ...patch }
      writeUiPrefs(this.uiPrefs)
    },

    applyHintPenalty(results: GradedQuestion[]) {
      for (const result of results) {
        const hints = this.hintUsage[result.question.id] ?? 0
        if (!hints) continue
        result.hintsUsed = hints
        result.score *= hintPenalty(hints)
        result.detail = `${result.detail} · 使用 ${hints} 次提示`
      }
    },

    recordHint(questionId: string) {
      if (this.submitting) return
      this.hintUsage[questionId] = (this.hintUsage[questionId] ?? 0) + 1
      this.persistQuizDraft()
    },

    setAssist(patch: Partial<AssistSettings>) {
      this.assist = { ...this.assist, ...patch }
      writeAssistSettings(this.assist)
      if (patch.enabled) void this.refreshAssistStatus()
    },

    async refreshAssistStatus() {
      this.assistStatus = await fetchAssistStatus()
    },

    async loadAiSettings() {
      try {
        this.aiSettings = await getAiSettings()
      } catch {
        this.aiSettings = null
      }
    },

    async verifyKnowledge(id: string) {
      const point = this.currentSet?.knowledge?.find((item) => item.id === id)
      if (!point || !this.currentSet) return
      const result = await aiRequest<WebCheck>('/knowledge/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: point.title, chapter: point.chapter, summary: point.summary, keyPoints: point.keyPoints, subject: this.currentSet.title }),
      })
      point.web = result
      await this.saveCurrentSet()
    },

    openSettings(tab: SettingsTab = 'api') {
      this.settingsTab = tab
      this.settingsOpen = true
    },

    knowledgeContext(question: ParsedQuestion): string {
      const points = this.knowledgePoints.filter((point) => question.knowledgeIds?.includes(point.id))
      return points.map((point) => `${point.title}：${point.summary}`).join('\n').slice(0, 2000)
    },

    questionsForKnowledge(ids: string[]): ParsedQuestion[] {
      const wanted = new Set(ids)
      return this.enabledQuestions.filter((question) => question.knowledgeIds?.some((id) => wanted.has(id)))
    },

    practiceKnowledge(ids: string[]) {
      const pool = this.questionsForKnowledge(ids)
      if (!pool.length) {
        this.error = '这个知识点还没有关联题目'
        return
      }
      this.error = ''
      this.unlockedIndex = Math.max(this.unlockedIndex, 2)
      this.startQuiz(pool)
    },

    async rateRecall(knowledgeId: string, rating: RecallRating) {
      if (!this.currentSet) return
      try {
        await this.applyRecall(knowledgeId, rating)
        await this.recordSnapshot('recite')
      } catch {
        this.error = '背诵记录尚未保存，请重试'
      }
    },

    async applyRecall(knowledgeId: string, rating: RecallRating, at = Date.now()) {
      if (!this.currentSet) return
      const id = createKnowledgeStatId(this.currentSet.id, knowledgeId)
      const previous = this.knowledgeStats.find((stat) => stat.id === id)
      const next = scheduleRecall(previous, rating, { id, studySetId: this.currentSet.id, knowledgeId }, at)
      this.knowledgeStats = [...this.knowledgeStats.filter((stat) => stat.id !== id), next]
      await saveKnowledgeStat(next)
    },

    /** Record graph-wide mastery for the trend line; consecutive recitation ratings share one point. */
    async recordSnapshot(source: 'quiz' | 'recite', at = Date.now()) {
      if (!this.currentSet || !this.hasKnowledge) return
      const metrics = this.graphMetrics
      const last = this.snapshots[this.snapshots.length - 1]
      const merge = source === 'recite' && last?.source === 'recite' && at - last.at < 30 * 60_000
      const snapshot = { id: merge ? last.id : createId('snap'), studySetId: this.currentSet.id, at, source,
        sync: metrics.sync, explored: metrics.explored, mastered: metrics.mastered, due: metrics.due }
      this.snapshots = [...(merge ? this.snapshots.slice(0, -1) : this.snapshots), snapshot]
      await saveSnapshot(snapshot)
    },

    /** After a round: feed the memory curve, update the mistake book, and summarise what changed. */
    async afterRound(results: GradedQuestion[], masteryBefore: Map<string, number | null>, at: number) {
      if (!this.currentSet) return
      const ratings = ratingsFromRound(results, this.knowledgePoints)
      for (const [knowledgeId, rating] of Object.entries(ratings)) await this.applyRecall(knowledgeId, rating, at)
      const { changed, added, resolved } = applyResults(this.mistakes, results, this.currentSet.id, at)
      await saveMistakes(changed)
      const changedIds = new Set(changed.map((entry) => entry.id))
      this.mistakes = [...this.mistakes.filter((entry) => !changedIds.has(entry.id)), ...changed]
      await this.recordSnapshot('quiz', at)
      const touched = [...new Set(results.flatMap((result) => result.question.knowledgeIds ?? []))]
        .filter((id) => this.knowledgeMastery.has(id))
      this.roundSummary = {
        at,
        knowledgeIds: touched,
        before: Object.fromEntries(touched.map((id) => [id, masteryBefore.get(id) ?? null])),
        after: Object.fromEntries(touched.map((id) => [id, this.knowledgeMastery.get(id)?.mastery ?? null])),
        ratings,
        mistakesAdded: added,
        mistakesResolved: resolved,
      }
    },

    async updateMistake(questionId: string, patch: Partial<Pick<MistakeEntry, 'reason' | 'note' | 'resolved'>>) {
      if (!this.currentSet) return
      const entry = this.mistakes.find((item) => item.questionId === questionId)
      if (!entry) return
      const next = { ...entry, ...patch }
      if (patch.resolved !== undefined) {
        next.resolvedAt = patch.resolved ? Date.now() : undefined
        next.correctStreak = 0
      }
      this.mistakes = this.mistakes.map((item) => (item.id === entry.id ? next : item))
      await saveMistakes([next])
    },

    async removeMistake(questionId: string) {
      if (!this.currentSet) return
      const id = mistakeId(this.currentSet.id, questionId)
      this.mistakes = this.mistakes.filter((item) => item.id !== id)
      await deleteMistake(id)
    },

    practiceMistakes(questionIds: string[]) {
      const wanted = new Set(questionIds)
      const pool = this.enabledQuestions.filter((question) => wanted.has(question.id))
      if (!pool.length) {
        this.error = '没有可以重练的错题'
        return
      }
      this.error = ''
      this.unlockedIndex = Math.max(this.unlockedIndex, 2)
      this.startQuiz(pool)
    },

    async deriveKnowledge() {
      if (!this.currentSet || this.importing) return
      const questions = this.enabledQuestions
      if (!questions.length) return
      this.importing = true
      this.error = ''
      try {
        writeLocal(PENDING_KNOWLEDGE_SET_KEY, this.currentSet.id)
        this.aiJob = await startKnowledgeImport(this.currentSet.title, questions)
        const imported = await waitForAiImport(this.aiJob.id, (job) => { this.aiJob = job })
        await this.applyKnowledgeResult(imported, this.currentSet.id)
        removeLocal(PENDING_IMPORT_KEY)
      } catch (error) {
        this.error = error instanceof Error ? error.message : '知识点归纳失败'
      } finally {
        this.importing = false
      }
    },

    async applyKnowledgeResult(imported: ImportedText, studySetId: string | null) {
      removeLocal(PENDING_KNOWLEDGE_SET_KEY)
      let target = this.currentSet?.id === studySetId ? this.currentSet : null
      if (!target && studySetId) {
        const stored = this.recentSets.find((item) => item.id === studySetId)
        if (stored) {
          await this.loadStudySet(stored)
          target = this.currentSet
        }
      }
      if (!target || !imported.knowledge?.length) throw new Error('归纳结果对应的题库已不存在')
      target.knowledge = imported.knowledge
      for (const question of target.questions) {
        const ids = imported.questionLinks?.[question.id]
        if (ids?.length) question.knowledgeIds = ids
      }
      await this.saveCurrentSet()
      this.openStation('graph')
    },

    resetToImport() {
      this.stopOcrPolling()
      this.browserOcrDraft = null
      this.browserOcrMessage = ''
      this.slideIndex = 0
      this.unlockedIndex = Math.max(this.unlockedIndex, 0)
    },

    touchCurrentSet() {
      if (!this.currentSet) return
      this.currentSet.updatedAt = Date.now()
    },
  },
})
