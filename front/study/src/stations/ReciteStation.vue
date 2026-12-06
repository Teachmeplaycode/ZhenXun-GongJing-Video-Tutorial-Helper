<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowLeft, ListFilter, Eye, Lightbulb, Loader2, RotateCcw, Sparkles } from 'lucide-vue-next'
import StudyFilter from '../components/StudyFilter.vue'
import MathText from '../components/MathText.vue'
import { useReviewStore } from '../stores/review'
import { requestAssist } from '../services/assist/answerAssist'
import { previewIntervals } from '../services/knowledge/recall'
import { knowledgeRecallText, maskKnowledgeText } from '../services/knowledge/recitation'
import { MASTERY_LABELS } from '../services/knowledge/mastery'
import type { RecallRating } from '../types'

type Mode = 'flash' | 'cloze' | 'write'
type Scope = 'due' | 'all'

const store = useReviewStore()
const mode = ref<Mode>('cloze')
const scope = ref<Scope>('due')
const scopeOptions = [{ value: 'due', label: '到期和没背过的' }, { value: 'all', label: '全部知识点' }] as const
const queue = ref<string[]>([])
const index = ref(0)
const revealed = ref(false)
const shownBlanks = ref(new Set<number>())
const written = ref('')
const coach = ref('')
const coachLevel = ref(0)
const coachBusy = ref(false)
const coachError = ref('')
const tally = ref<Record<RecallRating, number>>({ again: 0, hard: 0, good: 0, easy: 0 })
let controller: AbortController | undefined

const ratings: { id: RecallRating; label: string; key: string }[] = [
  { id: 'again', label: '忘了', key: '1' },
  { id: 'hard', label: '模糊', key: '2' },
  { id: 'good', label: '记得', key: '3' },
  { id: 'easy', label: '熟练', key: '4' },
]
const modes: { id: Mode; label: string; hint: string }[] = [
  { id: 'cloze', label: '渐进挖空', hint: '掌握越好，挖掉的关键词越多' },
  { id: 'flash', label: '闪卡', hint: '看标题回忆，再翻面核对' },
  { id: 'write', label: '默写', hint: '凭记忆写下来，可用 AI 比对' },
]

const point = computed(() => store.knowledgePoints.find((item) => item.id === queue.value[index.value]) ?? null)
const mastery = computed(() => (point.value ? store.knowledgeMastery.get(point.value.id) : undefined))
const stat = computed(() => store.knowledgeStats.find((item) => item.knowledgeId === point.value?.id))
const intervals = computed(() => previewIntervals(stat.value))
const recallText = computed(() => (point.value ? knowledgeRecallText(point.value) : ''))
const pieces = computed(() => (point.value ? maskKnowledgeText(recallText.value, point.value.terms, mastery.value?.mastery ?? 0) : []))
const blankCount = computed(() => pieces.value.filter((piece) => piece.hidden).length)
const done = computed(() => queue.value.length > 0 && index.value >= queue.value.length)
const reviewedCount = computed(() => Object.values(tally.value).reduce((sum, value) => sum + value, 0))
const canCoach = computed(() => store.assist.enabled)

function buildQueue() {
  const ordered = store.recitationQueue
  const focus = store.focusKnowledgeId
  let ids = ordered
    .filter((item) => scope.value === 'all' || store.knowledgeMastery.get(item.id)?.due || !store.knowledgeStats.some((s) => s.knowledgeId === item.id))
    .map((item) => item.id)
  if (!ids.length) ids = ordered.map((item) => item.id)
  if (focus) ids = [focus, ...ids.filter((id) => id !== focus)]
  queue.value = ids.slice(0, 20)
  index.value = 0
  tally.value = { again: 0, hard: 0, good: 0, easy: 0 }
  resetCard()
}

function resetCard() {
  controller?.abort()
  revealed.value = false
  shownBlanks.value = new Set()
  written.value = ''
  coach.value = ''
  coachLevel.value = 0
  coachError.value = ''
  coachBusy.value = false
}

function reveal() {
  revealed.value = true
}

function showBlank(blank: number) {
  shownBlanks.value = new Set([...shownBlanks.value, blank])
  if (shownBlanks.value.size >= blankCount.value) revealed.value = true
}

async function rate(rating: RecallRating) {
  if (!point.value || !revealed.value) return
  tally.value[rating] += 1
  await store.rateRecall(point.value.id, rating)
  index.value += 1
  resetCard()
}

async function askCoach() {
  if (!point.value || coachBusy.value) return
  controller?.abort()
  controller = new AbortController()
  coachBusy.value = true
  coachError.value = ''
  try {
    const recall = mode.value === 'write' && written.value.trim()
    if (!recall) coachLevel.value = Math.min(3, coachLevel.value + 1)
    coach.value = await requestAssist({
      mode: recall ? 'recall' : 'hint',
      stem: recall ? point.value.title : `回忆知识点「${point.value.title}」的内容`,
      reference: recallText.value,
      userAnswer: written.value,
      level: coachLevel.value || 1,
      signal: controller.signal,
    })
  } catch (cause) {
    if ((cause as Error).name !== 'AbortError') coachError.value = cause instanceof Error ? cause.message : 'AI 辅助暂时不可用'
  } finally {
    coachBusy.value = false
  }
}

function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement
  const typing = target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.tagName === 'SELECT'
  if (typing) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      reveal()
    }
    return
  }
  if (event.key === ' ' && !revealed.value && point.value) {
    event.preventDefault()
    reveal()
  }
  const rating = ratings.find((item) => item.key === event.key)
  if (rating && revealed.value) void rate(rating.id)
}

watch(scope, buildQueue)
onMounted(() => {
  buildQueue()
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  controller?.abort()
  window.removeEventListener('keydown', onKey)
  store.focusKnowledgeId = null
})
</script>

<template>
  <section class="focus-page recite-page">
    <header class="focus-bar">
      <button type="button" class="btn-outline" @click="store.openLibrary()"><ArrowLeft :size="15" /> 返回</button>
      <div class="focus-progress">
        <span class="num">{{ queue.length ? Math.min(index + 1, queue.length) : 0 }} / {{ queue.length }}</span>
        <span class="track" aria-hidden="true"><i :style="{ width: `${queue.length ? (Math.min(index, queue.length) / queue.length) * 100 : 0}%` }" /></span>
      </div>
      <div class="segmented" role="group" aria-label="背诵方式">
        <button v-for="item in modes" :key="item.id" type="button" :class="{ active: mode === item.id }" :aria-pressed="mode === item.id" :title="item.hint" @click="mode = item.id; resetCard()">{{ item.label }}</button>
      </div>
      <StudyFilter v-model="scope" label="背诵范围" :options="scopeOptions"><ListFilter :size="16" aria-hidden="true" /></StudyFilter>
    </header>

    <div v-if="done" class="recall-card recall-card--done card">
      <h2>这一轮背完了</h2>
      <p class="muted">共 {{ reviewedCount }} 个知识点，整体掌握度现在是 {{ Math.round(store.graphMetrics.sync * 100) }}%，还有 {{ store.graphMetrics.due }} 个待复习。</p>
      <dl class="tally">
        <div v-for="item in ratings" :key="item.id" :class="`rate-${item.id}`"><dt>{{ item.label }}</dt><dd>{{ tally[item.id] }}</dd></div>
      </dl>
      <footer>
        <button type="button" class="btn-dark" @click="buildQueue"><RotateCcw :size="16" /> 再来一轮</button>
        <button type="button" class="btn-outline" @click="store.openStation('graph')"><ArrowLeft :size="16" /> 看图谱</button>
      </footer>
    </div>

    <article v-else-if="point" :key="point.id" class="recall-card card">
      <header class="recall-card__meta">
        <span class="muted small">{{ point.chapter || '未分章' }}</span>
        <span class="level-tag" :class="`level-${mastery?.level ?? 'unseen'}`">{{ MASTERY_LABELS[mastery?.level ?? 'unseen'] }}<template v-if="mastery?.mastery !== null && mastery?.mastery !== undefined"> · {{ Math.round(mastery.mastery * 100) }}%</template></span>
      </header>

      <h2 class="recall-card__title"><MathText :text="point.title" :infer="false" /></h2>

      <p v-if="mode === 'cloze'" class="recall-card__body">
        <template v-for="(piece, pieceIndex) in pieces" :key="pieceIndex">
          <button
            v-if="piece.hidden && !revealed && !shownBlanks.has(piece.index)"
            type="button"
            class="blank"
            :style="{ width: `${Math.max(2, piece.text.length) * 1.05 + 0.6}em` }"
            :aria-label="`揭开第 ${piece.index + 1} 处`"
            @click="showBlank(piece.index)"
          />
          <mark v-else-if="piece.hidden" class="blank-open"><MathText :text="piece.text" :infer="false" /></mark>
          <span v-else><MathText :text="piece.text" :infer="false" /></span>
        </template>
      </p>

      <template v-else-if="mode === 'flash'">
        <p v-if="!revealed" class="recall-card__prompt">先回忆它的定义、适用条件和要点，想好了再翻面。</p>
        <p v-else class="recall-card__body"><MathText :text="recallText" :infer="false" /></p>
      </template>

      <template v-else>
        <textarea v-model="written" class="recall-card__input" rows="5" :readonly="revealed" placeholder="凭记忆写下来：它是什么、什么时候用、有哪些条件" aria-label="默写内容" />
        <div v-if="revealed" class="recall-card__compare">
          <p class="section-label">原文</p>
          <p class="recall-card__body"><MathText :text="recallText" :infer="false" /></p>
        </div>
      </template>

      <div v-if="coach || coachError || coachBusy" class="coach-note" role="status">
        <p v-if="coachBusy" class="muted"><Loader2 :size="14" class="spin" /> 正在比对默写…</p>
        <p v-else-if="coach"><strong>{{ mode === 'write' && written.trim() ? '比对' : `线索 ${coachLevel}/3` }}</strong><MathText :text="coach" :infer="false" /></p>
        <p v-if="coachError" class="error-line">{{ coachError }}</p>
      </div>

      <footer class="recall-card__actions">
        <template v-if="!revealed">
          <button type="button" class="btn-dark" @click="reveal"><Eye :size="16" /> {{ mode === 'cloze' ? '全部显示' : mode === 'flash' ? '翻面' : '核对' }}</button>
          <button v-if="canCoach" type="button" class="btn-outline" :disabled="coachBusy || (mode !== 'write' && coachLevel >= 3)" @click="askCoach">
            <component :is="mode === 'write' && written.trim() ? Sparkles : Lightbulb" :size="16" />
            {{ mode === 'write' && written.trim() ? '让模型比对' : coachLevel ? '再给点线索' : '给点线索' }}
          </button>
        </template>
        <div v-else class="rating" role="group" aria-label="记得怎么样">
          <button v-for="item in ratings" :key="item.id" type="button" :class="`rate-${item.id}`" @click="rate(item.id)">
            <strong>{{ item.label }}</strong>
            <small>{{ intervals[item.id] }}后再见</small>
          </button>
        </div>
      </footer>
    </article>

    <div v-else class="recall-card card">
      <h2>这份资料还没有知识点</h2>
      <button type="button" class="btn-dark" @click="store.goTo(0)">去上传学习资料</button>
    </div>

    <p v-if="point && !done" class="shortcut-hint">
      <template v-if="!revealed"><kbd>Space</kbd> {{ mode === 'write' ? '' : '显示' }}<template v-if="mode === 'write'"><kbd>⌘</kbd><kbd>Enter</kbd> 核对</template></template>
      <template v-else><kbd>1</kbd>–<kbd>4</kbd> 评分</template>
    </p>
  </section>
</template>
