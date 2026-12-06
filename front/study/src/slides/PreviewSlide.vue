<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, Loader2, Network, Save, SlidersHorizontal } from 'lucide-vue-next'
import ImportOrganizationStatus from '../components/ImportOrganizationStatus.vue'
import OcrPageInspector from '../components/OcrPageInspector.vue'
import QuestionEditor from '../components/QuestionEditor.vue'
import { needsReadingPassage } from '../services/questions/questionTypes'
import { useReviewStore } from '../stores/review'
import type { OcrBox, ParsedQuestion, QuestionType } from '../types'

type PreviewFilter = 'current' | 'all' | 'needs_review' | 'ignored'

const store = useReviewStore()
const selectedQuestionId = ref('')
const selectedPageNumber = ref(1)
const showSettings = ref(false)
const draggedQuestionId = ref('')
const previewFilter = ref<PreviewFilter>('current')
const missingOnly = ref(false)
const attachingFigure = ref(false)

const questions = computed(() => store.currentSet?.questions ?? [])
const unassignedFigures = computed(() => store.currentSet?.unassignedFigureAssetIds ?? [])
const selectedFigureQuestion = computed(() => questions.value.find((question) =>
  question.id === selectedQuestionId.value && !question.ignored,
))
const missingPassageIds = computed(() => new Set(
  questions.value.filter((question) => needsReadingPassage(question, store.currentSet?.origin)).map((question) => question.id),
))
const pendingReview = computed(() => questions.value.filter((question) =>
  !question.ignored && (question.answerNeedsReview || question.optionNeedsReview || question.suggestedType
    || question.ocrReviewState === 'needs_review' || missingPassageIds.value.has(question.id)),
))
const typeReviewText = computed(() => {
  const review = store.currentSet?.typeReview
  if (!review) return ''
  if (review.interrupted) return `AI 题型复核中断（已检查 ${review.reviewed}/${review.total} 题）。可继续使用已整理的题库。`
  return `AI 题型复核已完成，${review.classified}/${review.total} 题给出明确分类。`
})
const ocrPages = computed(() => store.currentSet?.ocr?.pages ?? [])
const currentPageQuestions = computed(() => questions.value.filter((question) => question.visual?.pageNumber === selectedPageNumber.value))
const visibleQuestions = computed(() => {
  let items = questions.value

  if (previewFilter.value === 'current' && ocrPages.value.length) {
    items = currentPageQuestions.value.filter((question) => !question.ignored)
  } else if (previewFilter.value === 'needs_review') {
    items = pendingReview.value
  } else if (previewFilter.value === 'ignored') {
    items = questions.value.filter((question) => question.ignored || question.ocrReviewState === 'ignored')
  } else {
    items = questions.value.filter((question) => !question.ignored)
  }

  if (missingOnly.value) {
    items = items.filter((question) => !question.answer.trim())
  }

  return items
})

const lowConfidenceCount = computed(() => questions.value.filter((question) => question.confidence < 0.65 && !question.ignored).length)
const missingAnswerCount = computed(() => questions.value.filter((question) => !question.answer.trim() && !question.ignored).length)
const ignoredCount = computed(() => questions.value.filter((question) => question.ignored).length)
const needsReviewCount = computed(() => pendingReview.value.length)
const hasOcrPreview = computed(() => Boolean(ocrPages.value.length))
const ocrProgressText = computed(() => {
  const ocr = store.currentSet?.ocr
  if (!ocr?.status) return ''
  const current = ocr.processedPages ?? 0
  const total = ocr.totalPages ?? ocr.pages.length
  if (ocr.status === 'failed') return `OCR 扫描失败：${ocr.error || '请检查本地 OCR 引擎'}`
  if (ocr.status === 'complete') return `OCR 扫描完成：${total}/${total} 页`
  return `OCR 后台扫描中：${current}/${total} 页，已识别的题目会按页追加到右侧`
})

watch(
  ocrPages,
  (pages) => {
    if (!pages.length) return
    if (!pages.some((page) => page.pageNumber === selectedPageNumber.value)) {
      selectedPageNumber.value = pages[0].pageNumber
    }
  },
  { immediate: true },
)

watch(
  visibleQuestions,
  (items) => {
    if (!items.length) {
      selectedQuestionId.value = ''
      return
    }

    if (!items.some((question) => question.id === selectedQuestionId.value)) {
      selectQuestion(items[0])
    }
  },
  { immediate: true },
)

function selectQuestion(question: ParsedQuestion | string) {
  const item = typeof question === 'string'
    ? questions.value.find((candidate) => candidate.id === question)
    : question
  if (!item) return
  selectedQuestionId.value = item.id
  if (item.visual?.pageNumber) {
    selectedPageNumber.value = item.visual.pageNumber
  }
}

function selectPage(pageNumber: number) {
  selectedPageNumber.value = pageNumber
  previewFilter.value = 'current'
}

function addManualBox(pageNumber: number, box: OcrBox) {
  const id = store.addManualQuestionBox(pageNumber, box)
  if (id) {
    previewFilter.value = 'current'
    selectQuestion(id)
  }
}

function onDragStart(id: string, event: DragEvent) {
  draggedQuestionId.value = id
  event.dataTransfer?.setData('text/plain', id)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}

function onDrop(targetId: string) {
  if (!draggedQuestionId.value) return
  const targetIndex = questions.value.findIndex((question) => question.id === targetId)
  if (targetIndex >= 0) store.moveQuestion(draggedQuestionId.value, targetIndex)
  draggedQuestionId.value = ''
}

function questionIndex(question: ParsedQuestion): number {
  return Math.max(0, questions.value.findIndex((item) => item.id === question.id))
}

function updateMissingAnswerType(event: Event) {
  store.setMissingAnswerType((event.target as HTMLSelectElement).value as QuestionType)
}

async function attachFigure(assetId: string) {
  if (!selectedFigureQuestion.value || attachingFigure.value) return
  attachingFigure.value = true
  try {
    await store.attachQuestionFigure(selectedFigureQuestion.value.id, assetId)
  } finally {
    attachingFigure.value = false
  }
}
</script>

<template>
  <section class="bank-page" :class="{ 'bank-page--ocr': hasOcrPreview }">
    <header class="page-head">
      <div>
        <h1>题库</h1>
        <p class="muted">
          {{ store.currentSet?.sourceFile }} · {{ questions.length }} 题 · 启用 {{ store.enabledQuestions.length }}
          <template v-if="needsReviewCount"> · <span class="text-alert">{{ needsReviewCount }} 题待确认</span></template>
          <template v-if="missingAnswerCount"> · {{ missingAnswerCount }} 题缺答案</template>
        </p>
      </div>
      <div class="page-head__actions">
        <button v-if="!store.hasKnowledge" type="button" class="btn-outline" :disabled="attachingFigure || store.importing || !store.enabledQuestions.length" title="让 Agent 把这些题归入知识点，生成图谱和背诵卡" @click="store.deriveKnowledge()">
          <Network :size="16" /> {{ store.importing ? '归纳中…' : '归纳知识点' }}
        </button>
        <div class="menu-wrap">
          <button type="button" class="btn-outline" :aria-expanded="showSettings" @click="showSettings = !showSettings"><SlidersHorizontal :size="16" /> 批量</button>
          <div v-if="showSettings" class="menu card">
            <button type="button" @click="store.setAllQuestionsEnabled(true); showSettings = false">全部启用</button>
            <button type="button" @click="store.disableLowConfidence(); showSettings = false">忽略低置信度的 {{ lowConfidenceCount }} 题</button>
            <template v-if="hasOcrPreview">
              <button type="button" @click="store.setPageIgnored(selectedPageNumber, true); showSettings = false">忽略第 {{ selectedPageNumber }} 页</button>
              <button type="button" @click="store.setPageIgnored(selectedPageNumber, false); showSettings = false">恢复第 {{ selectedPageNumber }} 页</button>
            </template>
            <label class="menu-field">
              <span>缺答案的题改成</span>
              <select value="short" @change="updateMissingAnswerType">
                <option value="short">简答题</option>
                <option value="blank">填空题</option>
                <option value="choice">选择题</option>
              </select>
            </label>
          </div>
        </div>
        <button type="button" class="btn-outline" :disabled="attachingFigure" @click="store.saveCurrentSet()"><Save :size="16" /> 保存</button>
        <button type="button" class="btn-dark" :disabled="attachingFigure || !store.enabledQuestions.length" @click="store.finishPreview">保存并练习 <ArrowRight :size="16" /></button>
      </div>
    </header>

    <div v-if="store.currentSet?.aiOrganization || ocrProgressText || typeReviewText || (store.importing && store.aiJob) || store.error || store.browserOcrMessage" class="banners">
      <ImportOrganizationStatus
        v-if="store.currentSet?.aiOrganization"
        :organization="store.currentSet.aiOrganization"
        @retry="store.currentSet && store.retryAiOrganization(store.currentSet.id)"
      />
      <p v-if="store.importing && store.aiJob" class="banner" role="status"><Loader2 :size="15" class="spin" /> {{ store.aiJob.stage }}</p>
      <p v-if="ocrProgressText" class="banner" :class="{ 'banner--error': store.currentSet?.ocr?.status === 'failed' }">{{ ocrProgressText }}</p>
      <p v-if="typeReviewText" class="banner" role="status">{{ typeReviewText }}</p>
      <p v-if="store.browserOcrMessage" class="banner">
        {{ store.browserOcrMessage }}
        <button v-if="store.browserOcrDraft" type="button" class="btn-ghost" @click="store.adoptBrowserOcrDraft">采用浏览器结果</button>
      </p>
      <p v-if="store.error" class="banner banner--error" role="alert">{{ store.error }}</p>
    </div>

    <div class="bank-toolbar">
      <div class="segmented">
        <button v-if="hasOcrPreview" type="button" :class="{ active: previewFilter === 'current' }" :aria-pressed="previewFilter === 'current'" @click="previewFilter = 'current'">本页 {{ currentPageQuestions.filter((item) => !item.ignored).length }}</button>
        <button type="button" :class="{ active: previewFilter === 'all' || (previewFilter === 'current' && !hasOcrPreview) }" :aria-pressed="previewFilter === 'all' || (previewFilter === 'current' && !hasOcrPreview)" @click="previewFilter = 'all'">全部 {{ questions.filter((item) => !item.ignored).length }}</button>
        <button type="button" :class="{ active: previewFilter === 'needs_review' }" :aria-pressed="previewFilter === 'needs_review'" @click="previewFilter = 'needs_review'">待确认 {{ needsReviewCount }}</button>
        <button type="button" :class="{ active: previewFilter === 'ignored' }" :aria-pressed="previewFilter === 'ignored'" @click="previewFilter = 'ignored'">已忽略 {{ ignoredCount }}</button>
      </div>
      <button type="button" class="chip" :aria-pressed="missingOnly" :disabled="!missingAnswerCount" @click="missingOnly = !missingOnly">只看缺答案 {{ missingAnswerCount }}</button>
    </div>

    <details v-if="unassignedFigures.length" class="unassigned-figures card">
      <summary>待分配题图 {{ unassignedFigures.length }} 张</summary>
      <p v-if="selectedFigureQuestion" class="muted">
        当前选中第 {{ questionIndex(selectedFigureQuestion) + 1 }} 题 · {{ selectedFigureQuestion.stem.slice(0, 100) }}
      </p>
      <p v-else class="muted">先在下方选择要关联的题目。</p>
      <div class="unassigned-figures__list">
        <figure v-for="(id, index) in unassignedFigures" :key="id">
          <img v-if="store.assetUrls[id]" :src="store.assetUrls[id]" :alt="`待分配题图 ${index + 1}`" loading="lazy" />
          <button
            type="button"
            class="btn-outline"
            :disabled="!selectedFigureQuestion || attachingFigure || !store.assetUrls[id]"
            @click="attachFigure(id)"
          >关联到所选题</button>
        </figure>
      </div>
    </details>

    <div class="bank-body">
      <aside v-if="store.currentSet?.ocr && hasOcrPreview" class="bank-inspector">
        <OcrPageInspector
          :pages="ocrPages"
          :questions="questions"
          :asset-urls="store.assetUrls"
          :selected-question-id="selectedQuestionId"
          :active-page-number="selectedPageNumber"
          :show-ignored="previewFilter === 'ignored'"
          @select="selectQuestion"
          @page="selectPage"
          @update-box="store.updateQuestionVisual"
          @ignore-question="store.setQuestionIgnored"
          @ignore-page="store.setPageIgnored"
          @rescan-page="store.requestBrowserRescan"
          @add-box="addManualBox"
        />
      </aside>

      <div class="bank-list">
        <div
          v-for="question in visibleQuestions"
          :key="question.id"
          class="question-editor-row"
          :class="{ dragging: draggedQuestionId === question.id }"
          draggable="true"
          @click="selectQuestion(question)"
          @focusin="selectQuestion(question)"
          @dragstart="onDragStart(question.id, $event)"
          @dragend="draggedQuestionId = ''"
          @dragover.prevent
          @drop="onDrop(question.id)"
        >
          <QuestionEditor
            :question="question"
            :index="questionIndex(question)"
            :selected="selectedQuestionId === question.id"
            :asset-url="question.visual ? store.assetUrls[question.visual.assetId] : undefined"
            :figure-urls="store.assetUrls"
            :passage-missing="missingPassageIds.has(question.id)"
            :can-merge-next="questionIndex(question) < questions.length - 1"
            @patch="store.updateQuestion"
            @confirm-answer="store.confirmQuestionAnswer"
            @option="store.updateOption"
            @add-option="store.addOption"
            @remove-option="store.removeOption"
            @split="store.splitQuestion"
            @merge-next="store.mergeWithNext"
            @ignore="store.setQuestionIgnored"
          />
        </div>

        <div v-if="!store.currentSet" class="empty-panel card">
          <p>还没有打开任何资料。</p>
          <button class="btn-dark" type="button" @click="store.goTo(0)">去上传</button>
        </div>
        <p v-else-if="!visibleQuestions.length" class="empty-panel muted">
          {{ store.currentSet.ocr?.status === 'processing' ? 'OCR 还在逐页识别，识别出的题会出现在这里。' : '这个筛选下没有题目。' }}
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.unassigned-figures {
  margin-block: 12px;
  padding: 12px 16px;
}

.unassigned-figures summary {
  font-weight: 650;
  cursor: pointer;
}

.unassigned-figures p {
  margin: 8px 0;
}

.unassigned-figures__list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(170px, 100%), 1fr));
  gap: 12px;
  margin-block-start: 8px;
}

.unassigned-figures figure {
  display: grid;
  gap: 8px;
  align-items: start;
  min-width: 0;
  margin: 0;
}

.unassigned-figures img {
  width: 100%;
  height: 128px;
  object-fit: contain;
}
</style>
