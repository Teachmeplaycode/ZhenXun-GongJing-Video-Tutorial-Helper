<script setup lang="ts">
import { computed } from 'vue'
import { AlertCircle, Check, CircleDashed, X } from 'lucide-vue-next'
import type { CodeReview } from '../types'

const props = defineProps<{ review: CodeReview; stale?: boolean; compact?: boolean }>()
const emit = defineEmits<{ jump: [line: number] }>()

const VERDICTS = { correct: '通过', partial: '部分完成', wrong: '未通过' } as const
const RUN_LABELS: Record<string, string> = { executed: '运行成功', runtime_error: '运行出错', compile_error: '编译失败', time_limit: '运行超时', output_limit: '输出过多' }
const runText = computed(() => {
  const run = props.review.run
  if (!run) return '判题环境不可用，按代码逻辑评判'
  return `${RUN_LABELS[run.verdict] ?? run.verdict} · ${run.durationMs}ms`
})
</script>

<template>
  <section class="code-review" :class="`code-review--${review.verdict}`" aria-label="AI 评判">
    <header class="code-review__head">
      <span class="verdict" :class="`verdict--${review.verdict}`">{{ VERDICTS[review.verdict] }}</span>
      <strong class="code-review__score">{{ review.score }}<small>分</small></strong>
      <span class="muted small">AI 评判 · {{ review.model }}</span>
    </header>
    <p v-if="stale" class="code-review__stale"><AlertCircle :size="14" /> 代码改过了，这是之前版本的评判，重新评判才会计分。</p>
    <p class="code-review__summary">{{ review.summary }}</p>

    <ul v-if="review.requirements.length" class="code-review__reqs">
      <li v-for="item in review.requirements" :key="item.text" :class="`req--${item.status}`">
        <span class="req-mark" aria-hidden="true">
          <Check v-if="item.status === 'met'" :size="13" /><CircleDashed v-else-if="item.status === 'partial'" :size="13" /><X v-else :size="13" />
        </span>
        <span>
          <strong>{{ item.text }}<span v-if="item.optional" class="req-optional">建议</span></strong>
          <span v-if="item.note" class="muted">{{ item.note }}</span>
          <span v-if="item.evidence && item.evidence !== '无'" class="req-evidence">依据：{{ item.evidence }}</span>
        </span>
      </li>
    </ul>

    <div v-if="review.issues.length" class="code-review__issues">
      <p class="section-label">需要修改</p>
      <button v-for="(issue, index) in review.issues" :key="index" type="button" :disabled="!issue.line || compact" @click="issue.line && emit('jump', issue.line)">
        <span class="issue-line">{{ issue.line ? `第 ${issue.line} 行` : '整体' }}</span>
        <span>{{ issue.message }}</span>
      </button>
    </div>

    <div v-if="review.suggestion" class="code-review__suggestion">
      <p class="section-label">改进建议</p>
      <p>{{ review.suggestion }}</p>
    </div>

    <details v-if="review.run" class="code-review__run">
      <summary>{{ runText }}</summary>
      <pre v-if="review.run.stdout">{{ review.run.stdout }}</pre>
      <pre v-if="review.run.stderr" class="code-run-stderr">{{ review.run.stderr }}</pre>
      <p v-if="!review.run.stdout && !review.run.stderr" class="muted small">没有输出</p>
    </details>
    <p v-else class="muted small">{{ runText }}</p>
  </section>
</template>
