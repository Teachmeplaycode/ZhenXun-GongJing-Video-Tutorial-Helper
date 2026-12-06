<script setup lang="ts">
import { ArrowLeft, ArrowRight } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import QuizCard from '../components/QuizCard.vue'
import ProgrammingWorkbench from '../components/ProgrammingWorkbench.vue'
import QuestionStrip from '../components/QuestionStrip.vue'
import QuestionNumbers from '../components/QuestionNumbers.vue'
import { useReviewStore } from '../stores/review'
import { isChoiceQuestion, isVisualOnlyQuestion } from '../services/questions/visualQuestion'
import { hasQuestionAnswer } from '../stores/reviewHelpers'

const store = useReviewStore()
const currentQuestion = computed(() => store.quizQuestions[store.activeQuestionIndex])
const showWorkbench = computed(() => currentQuestion.value?.type === 'code' && !isVisualOnlyQuestion(currentQuestion.value))
const currentSource = computed(() => {
  const value = currentQuestion.value ? store.answers[currentQuestion.value.id] : ''
  return typeof value === 'string' ? value : ''
})
const confirmSubmit = ref(false)
const runningCode = ref(false)
const editingAnswerImage = ref(false)
const total = computed(() => store.quizQuestions.length)
const unanswered = computed(() => total.value - store.answeredCount)
const locked = computed(() => runningCode.value || editingAnswerImage.value || store.submitting)
// "auto" keeps numbers while they still fit comfortably, and switches to the strip for long rounds.
const numberNav = computed(() => store.uiPrefs.quizNav === 'numbers' || (store.uiPrefs.quizNav === 'auto' && total.value <= 40))

function submit() {
  if (locked.value) return
  if (unanswered.value > 0 && !confirmSubmit.value) {
    confirmSubmit.value = true
    return
  }
  confirmSubmit.value = false
  void store.submitQuiz()
}

function jump(index: number) {
  store.activeQuestionIndex = index
  store.persistQuizDraft()
}

function isDone(index: number): boolean {
  const question = store.quizQuestions[index]
  if (!question) return false
  return hasQuestionAnswer(question, store.answers[question.id])
}

let advanceTimer: ReturnType<typeof setTimeout> | undefined

/** Single-answer questions move on by themselves after a short beat, so the choice is still visible. */
function onAnswer(questionId: string, value: string | string[]) {
  store.setAnswer(questionId, value)
  clearTimeout(advanceTimer)
  const question = currentQuestion.value
  if (!store.uiPrefs.autoAdvance || !question || question.id !== questionId || isVisualOnlyQuestion(question)) return
  const single = question.type === 'true_false' || (isChoiceQuestion(question) && !/^[A-H]{2,}$/.test(question.answer))
  if (!single || store.activeQuestionIndex >= total.value - 1) return
  const index = store.activeQuestionIndex
  advanceTimer = setTimeout(() => {
    if (store.activeQuestionIndex === index && !locked.value) store.nextQuestion()
  }, 320)
}

function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement
  if (locked.value || event.metaKey || event.ctrlKey || event.altKey) return
  if (target.closest('input, textarea, select, [role="combobox"], [contenteditable="true"], .cm-editor')) return
  if (event.key === 'ArrowRight') store.nextQuestion()
  if (event.key === 'ArrowLeft') store.previousQuestion()
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  clearTimeout(advanceTimer)
})
</script>

<template>
  <section class="quiz-page" :class="{ 'quiz-page--code': showWorkbench }">
    <header class="quiz-bar">
      <div class="quiz-bar__status">
        <strong class="num">{{ store.activeQuestionIndex + 1 }}<span> / {{ total }}</span></strong>
        <span class="muted small">已答 {{ store.answeredCount }}</span>
      </div>
      <QuestionNumbers v-if="numberNav" :count="total" :active="store.activeQuestionIndex" :done="isDone" :disabled="locked" @jump="jump" />
      <QuestionStrip v-else :count="total" :active="store.activeQuestionIndex" :done="isDone" :disabled="locked" @jump="jump" />
      <button class="btn-dark" type="button" :disabled="!total || locked" @click="submit">
        {{ store.answerReviewProgress ? `AI 判题 ${store.answerReviewProgress.completed}/${store.answerReviewProgress.total}` : store.submitting ? '判分中…' : confirmSubmit ? '确认交卷' : '交卷' }}
      </button>
    </header>

    <div v-if="confirmSubmit" class="banner" role="alert">
      还有 {{ unanswered }} 题没答，交卷后这些题按未作答计分。
      <button type="button" class="btn-ghost" @click="confirmSubmit = false">继续作答</button>
      <button type="button" class="btn-dark btn-sm" @click="submit">仍然交卷</button>
    </div>
    <p v-if="store.error" class="banner banner--error" role="alert">{{ store.error }}</p>
    <p v-if="store.draftSaveError" class="banner banner--error">{{ store.draftSaveError }}</p>

    <div class="quiz-stage">
      <ProgrammingWorkbench
        v-if="currentQuestion && showWorkbench"
        :key="currentQuestion.id"
        :question="currentQuestion"
        :index="store.activeQuestionIndex"
        :total="total"
        :model-value="currentSource"
        :language="store.codeLanguageFor(currentQuestion)"
        :submission="store.codeSubmissions[currentQuestion.id]"
        :locked="store.submitting"
        @update:model-value="store.setAnswer(currentQuestion.id, $event)"
        @language="store.setCodeLanguage(currentQuestion.id, $event)"
        @submit="store.recordCodeSubmission"
        @busy="runningCode = $event"
      />
      <QuizCard
        v-else-if="currentQuestion"
        :key="currentQuestion.id"
        :question="currentQuestion"
        :index="store.activeQuestionIndex"
        :total="total"
        :value="store.answers[currentQuestion.id]"
        :asset-url="currentQuestion.visual ? store.assetUrls[currentQuestion.visual.assetId] : undefined"
        :figure-urls="store.assetUrls"
        @answer="onAnswer"
        @busy="editingAnswerImage = $event"
      />
      <div v-else class="empty-panel card">
        <p>这一轮没有可作答的题目。</p>
        <button class="btn-dark" type="button" @click="store.goTo(2)">调整练习设置</button>
      </div>
    </div>

    <footer class="quiz-nav">
      <button class="btn-outline" type="button" :disabled="locked || store.activeQuestionIndex === 0" @click="store.previousQuestion">
        <ArrowLeft :size="16" /> 上一题
      </button>
      <span class="shortcut-hint"><kbd>←</kbd><kbd>→</kbd> 切换题目</span>
      <button class="btn-outline" type="button" :disabled="locked || store.activeQuestionIndex >= total - 1" @click="store.nextQuestion">
        下一题 <ArrowRight :size="16" />
      </button>
    </footer>
  </section>
</template>
