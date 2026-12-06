<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeft, BookOpen, BrainCircuit, ChevronDown, ChevronRight, Download, Network, Swords } from 'lucide-vue-next'
import MathText from '../components/MathText.vue'
import QuestionFigures from '../components/QuestionFigures.vue'
import { isMathQuestionType } from '../services/questions/mathResponse'
import { MASTERY_LABELS } from '../services/knowledge/mastery'
import { useReviewStore } from '../stores/review'
import type { KnowledgePoint, ParsedQuestion } from '../types'

interface TutorialSection {
  id: string
  title: string
  chapter: string
  summary: string
  keyPoints: string[]
  knowledge?: KnowledgePoint
  questions: ParsedQuestion[]
}

const store = useReviewStore()
const expandedAnswers = ref(new Set<string>())
const activeSectionId = ref('')

const sections = computed<TutorialSection[]>(() => {
  const set = store.currentSet
  if (!set) return []
  const enabled = set.questions.filter((q) => q.enabled && !q.ignored)
  const points = store.knowledgePoints

  if (points.length) {
    const usedQuestionIds = new Set<string>()
    const result: TutorialSection[] = points.map((point) => {
      const linked = enabled.filter((q) => q.knowledgeIds?.includes(point.id))
      linked.forEach((q) => usedQuestionIds.add(q.id))
      return {
        id: point.id,
        title: point.title,
        chapter: point.chapter || '核心章节',
        summary: point.summary,
        keyPoints: point.keyPoints || [],
        knowledge: point,
        questions: linked,
      }
    })
    const remaining = enabled.filter((q) => !usedQuestionIds.has(q.id))
    if (remaining.length) {
      result.push({
        id: 'section-extra',
        title: '补充例题与练习',
        chapter: '延伸巩固',
        summary: '以下题目来自本套教程资料，可直接对照答案与解析巩固掌握。',
        keyPoints: [],
        questions: remaining,
      })
    }
    return result
  }

  // Fallback grouping by sourceSection or sequential questions when knowledge hasn't been derived yet.
  const groups = new Map<string, ParsedQuestion[]>()
  for (const q of enabled) {
    const key = q.sourceSection || '核心精讲'
    groups.set(key, [...(groups.get(key) ?? []), q])
  }
  return [...groups.entries()].map(([title, qs], idx) => ({
    id: `fallback-${idx}`,
    title,
    chapter: `第 ${idx + 1} 节`,
    summary: qs.map((q) => q.explanation).filter(Boolean).slice(0, 2).join(' ') || '围绕本节例题与关键步骤梳理核心要点。',
    keyPoints: qs.map((q) => q.answer).filter(Boolean).slice(0, 4).map((ans) => `关键结论：${ans}`),
    questions: qs,
  }))
})

function toggleAnswer(questionId: string) {
  const next = new Set(expandedAnswers.value)
  if (next.has(questionId)) next.delete(questionId)
  else next.add(questionId)
  expandedAnswers.value = next
}

function practiceSection(section: TutorialSection) {
  if (section.knowledge) {
    store.practiceKnowledge([section.knowledge.id])
    return
  }
  if (section.questions.length) {
    store.startQuiz(section.questions)
  }
}

function reciteSection(section: TutorialSection) {
  if (section.knowledge) {
    store.openStation('recite', section.knowledge.id)
    return
  }
  void store.deriveKnowledge()
}

function scrollTop() {
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

watch(sections, (list) => {
  if (!list.length) {
    activeSectionId.value = ''
    return
  }
  if (!list.some((item) => item.id === activeSectionId.value)) {
    activeSectionId.value = list[0].id
  }
}, { immediate: true })

function jumpToSection(id: string) {
  activeSectionId.value = id
  document.getElementById(`tutorial-sec-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function exportMarkdown() {
  const set = store.currentSet
  if (!set) return
  const lines: string[] = [`# ${set.title}`, '']
  if (set.sourceFile) {
    lines.push(`> 来源：${set.sourceFile}`, '')
  }
  sections.value.forEach((sec, idx) => {
    lines.push(`## ${idx + 1}. ${sec.title}`, '')
    if (sec.summary) lines.push(sec.summary, '')
    if (sec.keyPoints.length) {
      lines.push('### 核心要点', '')
      sec.keyPoints.forEach((kp) => lines.push(`- ${kp}`))
      lines.push('')
    }
    if (sec.questions.length) {
      lines.push('### 配套例题与解析', '')
      sec.questions.forEach((q, qIdx) => {
        lines.push(`**例题 ${qIdx + 1}**：${q.stem}`, '')
        if (q.options.length) {
          q.options.forEach((opt) => lines.push(`- ${opt.label}. ${opt.text}`))
          lines.push('')
        }
        if (q.answer) lines.push(`- **参考答案**：${q.answer}`)
        if (q.explanation) lines.push(`- **解析**：${q.explanation}`)
        lines.push('')
      })
    }
  })
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${(set.title || 'tutorial').replace(/[\\/:*?"<>|]/g, '_')}.md`
  link.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <section class="tutorial-page">
    <header class="page-head">
      <div class="page-head__left">
        <button type="button" class="btn-outline back-pill" @click="store.openLibrary()">
          <ArrowLeft :size="15" /> 返回题库
        </button>
        <div>
          <h1><BookOpen :size="20" class="tutorial-head-icon" aria-hidden="true" /> 图文教程</h1>
          <p class="muted">
            {{ store.currentSet?.title }} · 共 {{ sections.length }} 节 · {{ store.enabledQuestions.length }} 道配套例题
          </p>
        </div>
      </div>
      <div class="page-head__actions">
        <button v-if="!store.hasKnowledge" type="button" class="btn-outline" :disabled="store.importing || !store.enabledQuestions.length" @click="store.deriveKnowledge()">
          <Network :size="15" /> {{ store.importing ? '归纳中…' : '归纳知识点' }}
        </button>
        <button type="button" class="btn-outline" :disabled="!sections.length" @click="exportMarkdown">
          <Download :size="15" /> 导出 Markdown
        </button>
        <button v-if="store.hasKnowledge" type="button" class="btn-outline" @click="store.openStation('recite')">
          <BrainCircuit :size="15" /> 全部背诵
        </button>
        <button type="button" class="btn-dark" :disabled="!store.enabledQuestions.length" @click="store.openPractice()">
          <Swords :size="15" /> 整套练习
        </button>
      </div>
    </header>

    <div v-if="sections.length" class="tutorial-body" :class="{ 'tutorial-body--with-toc': sections.length > 1 }">
      <aside v-if="sections.length > 1" class="tutorial-toc" aria-label="教程目录">
        <div class="tutorial-toc__head">
          <span>目录</span>
          <span>{{ sections.length }} 节</span>
        </div>
        <ol class="tutorial-toc__list">
          <li v-for="(section, idx) in sections" :key="section.id">
            <button
              type="button"
              class="tutorial-toc__link"
              :class="{ active: activeSectionId === section.id }"
              :title="section.title"
              @click="jumpToSection(section.id)"
            >
              <span class="tutorial-toc__idx">{{ String(idx + 1).padStart(2, '0') }}</span>
              <span class="tutorial-toc__title"><MathText :text="section.title" :infer="false" /></span>
            </button>
          </li>
        </ol>
      </aside>

      <div class="tutorial-main">
        <details v-if="sections.length > 1" class="tutorial-toc-mobile card">
          <summary>目录 · 共 {{ sections.length }} 节</summary>
          <ol class="tutorial-toc-mobile__list">
            <li v-for="(section, idx) in sections" :key="section.id">
              <button
                type="button"
                class="tutorial-toc__link"
                :class="{ active: activeSectionId === section.id }"
                :title="section.title"
                @click="jumpToSection(section.id)"
              >
                <span class="tutorial-toc__idx">{{ String(idx + 1).padStart(2, '0') }}</span>
                <span class="tutorial-toc__title"><MathText :text="section.title" :infer="false" /></span>
              </button>
            </li>
          </ol>
        </details>

        <div class="tutorial-sections">
      <article v-for="(section, idx) in sections" :id="`tutorial-sec-${section.id}`" :key="section.id" class="tutorial-section card">
        <header class="tutorial-section__head">
          <div>
            <span class="tutorial-section__chapter">{{ section.chapter }} · 第 {{ idx + 1 }} 节</span>
            <h2><MathText :text="section.title" :infer="false" /></h2>
          </div>
          <span v-if="section.knowledge" class="level-tag" :class="`level-${store.knowledgeMastery.get(section.knowledge.id)?.level ?? 'unseen'}`">
            {{ MASTERY_LABELS[store.knowledgeMastery.get(section.knowledge.id)?.level ?? 'unseen'] }}
          </span>
        </header>

        <p v-if="section.summary" class="tutorial-section__summary">
          <MathText :text="section.summary" :infer="false" />
        </p>

        <ul v-if="section.keyPoints.length" class="tutorial-section__points">
          <li v-for="(kp, kpIdx) in section.keyPoints" :key="kpIdx">
            <MathText :text="kp" :infer="false" />
          </li>
        </ul>

        <div v-if="section.questions.length" class="tutorial-examples">
          <p class="section-label">配套图文例题（{{ section.questions.length }}）</p>
          <div v-for="(q, qIdx) in section.questions" :key="q.id" class="tutorial-example">
            <div class="tutorial-example__stem">
              <span class="tutorial-example__badge">例 {{ qIdx + 1 }}</span>
              <MathText :text="q.stem" :infer="isMathQuestionType(q.type)" />
            </div>
            <QuestionFigures :asset-ids="q.figureAssetIds" :asset-urls="store.assetUrls" />
            <ul v-if="q.options.length" class="tutorial-example__options">
              <li v-for="opt in q.options" :key="opt.label">
                <strong>{{ opt.label }}.</strong> <MathText :text="opt.text" :infer="isMathQuestionType(q.type)" />
              </li>
            </ul>
            <button type="button" class="tutorial-example__toggle" @click="toggleAnswer(q.id)">
              <ChevronDown v-if="expandedAnswers.has(q.id)" :size="14" />
              <ChevronRight v-else :size="14" />
              {{ expandedAnswers.has(q.id) ? '收起答案与解析' : '查看参考答案与解析' }}
            </button>
            <div v-if="expandedAnswers.has(q.id)" class="tutorial-example__answer">
              <p v-if="q.answer">
                <strong>参考答案：</strong>
                <MathText :text="q.answer" :infer="isMathQuestionType(q.type)" :math-only="q.type === 'calculation'" />
              </p>
              <p v-if="q.explanation">
                <strong>解析：</strong>
                <MathText :text="q.explanation" :infer="isMathQuestionType(q.type)" />
              </p>
              <QuestionFigures :asset-ids="q.explanationFigureAssetIds" :asset-urls="store.assetUrls" label="解析图" />
            </div>
          </div>
        </div>

        <footer class="tutorial-section__actions">
          <button type="button" class="btn-outline" :disabled="!section.questions.length" @click="practiceSection(section)">
            <Swords :size="15" /> 本节出题练习
          </button>
          <button type="button" class="btn-outline" @click="reciteSection(section)">
            <BrainCircuit :size="15" /> {{ section.knowledge ? '开始背诵本节' : '加入背诵卡' }}
          </button>
        </footer>
      </article>
        </div>
      </div>
    </div>

    <div v-else class="empty-panel card">
      <p>还没有可整理的教程内容，先在对话中导入视频或文档生成题库吧。</p>
      <button type="button" class="btn-dark" @click="store.openLibrary()">返回题库</button>
    </div>

    <button v-if="sections.length > 2" type="button" class="btn-outline tutorial-top-btn" @click="scrollTop">
      ↑ 回到顶部
    </button>
  </section>
</template>

<style scoped>
.tutorial-page {
  max-width: 1120px;
  margin: 0 auto;
  display: grid;
  gap: 18px;
}

.tutorial-body--with-toc {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  align-items: start;
  gap: 22px;
}

.tutorial-main {
  display: grid;
  gap: 14px;
  min-width: 0;
}

.tutorial-toc {
  position: sticky;
  top: calc(var(--header-height, 64px) + 16px);
  max-height: calc(100vh - 110px);
  overflow-y: auto;
  padding: 12px 10px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: var(--panel-solid, #fff);
}

.tutorial-toc__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 8px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}

.tutorial-toc__list,
.tutorial-toc-mobile__list {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tutorial-toc__link {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr);
  align-items: baseline;
  gap: 6px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-left: 2px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.tutorial-toc__link:hover {
  background: var(--soft);
  color: var(--ink);
}

.tutorial-toc__link.active {
  background: var(--soft);
  color: var(--ink);
  font-weight: 500;
  border-left-color: var(--ink);
}

.tutorial-toc__idx {
  font-size: 11px;
  font-family: var(--mono, monospace);
  font-variant-numeric: tabular-nums;
  opacity: 0.7;
}

.tutorial-toc__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tutorial-toc-mobile {
  display: none;
}

.tutorial-toc-mobile summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}

.tutorial-toc-mobile__list {
  margin-top: 8px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
}

@media (max-width: 900px) {
  .tutorial-body--with-toc {
    grid-template-columns: minmax(0, 1fr);
  }

  .tutorial-toc {
    display: none;
  }

  .tutorial-toc-mobile {
    display: block;
    padding: 10px 14px;
  }
}

.tutorial-section {
  scroll-margin-top: 84px;
  padding: 22px 24px;
  display: grid;
  gap: 14px;
}

.tutorial-head-icon {
  vertical-align: -3px;
  margin-right: 4px;
}

.page-head__left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px 16px;
}

.back-pill {
  flex-shrink: 0;
}

.tutorial-top-btn {
  justify-self: end;
  position: sticky;
  bottom: 16px;
}

.tutorial-sections {
  display: grid;
  gap: 18px;
}

.tutorial-section__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.tutorial-section__chapter {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 4px;
}

.tutorial-section__head h2 {
  margin: 0;
  font-size: 1.2rem;
  line-height: 1.45;
}

.tutorial-section__summary {
  margin: 0;
  line-height: 1.8;
  font-size: 0.98rem;
}

.tutorial-section__points {
  margin: 0;
  padding-left: 20px;
  display: grid;
  gap: 6px;
  line-height: 1.7;
}

.tutorial-examples {
  display: grid;
  gap: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.tutorial-example {
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--soft, rgba(24, 24, 27, 0.02));
  display: grid;
  gap: 10px;
}

.tutorial-example__stem {
  display: flex;
  align-items: baseline;
  gap: 8px;
  line-height: 1.7;
  font-weight: 500;
}

.tutorial-example__badge {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--ink);
  color: var(--paper);
}

.tutorial-example__options {
  margin: 0;
  padding-left: 22px;
  display: grid;
  gap: 4px;
  list-style: none;
}

.tutorial-example__toggle {
  justify-self: start;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  cursor: pointer;
  padding: 2px 0;
}

.tutorial-example__toggle:hover {
  color: var(--ink);
}

.tutorial-example__answer {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--panel-solid, #fff);
  border: 1px solid var(--line);
  display: grid;
  gap: 8px;
  line-height: 1.7;
}

.tutorial-example__answer p {
  margin: 0;
}

.tutorial-section__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
</style>
