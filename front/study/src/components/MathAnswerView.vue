<script setup lang="ts">
import { computed } from 'vue'
import type { MathQuestionType } from '../types'
import { isMathImage, mathResponse } from '../services/questions/mathResponse'

import MathText from './MathText.vue'

const props = defineProps<{ type?: MathQuestionType; value?: string | string[] }>()

const response = computed(() => mathResponse(props.value, props.type ?? 'proof'))
const image = computed(() => isMathImage(response.value[2]) ? response.value[2] : '')
const text = computed(() => response.value[1])
const notesLabel = computed(() => props.type === 'calculation' ? '计算过程' : props.type === 'proof' ? '证明过程' : props.type === 'drawing' ? '作图说明' : '')
</script>

<template>
  <div class="math-answer-view">
    <p v-if="!type && text.trim()" class="math-answer-view__text"><MathText :text="text" :infer="false" /></p>
    <dl v-else-if="text.trim()">
      <dt>{{ notesLabel }}</dt>
      <dd><MathText :text="text" :math-only="type === 'calculation'" /></dd>
    </dl>
    <img v-if="image" :src="image" :alt="type === 'drawing' ? '提交的作图' : '提交的手写过程'" loading="lazy" />
    <p v-if="!image && !text.trim()">未作答</p>
  </div>
</template>

<style scoped>
.math-answer-view {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.math-answer-view dl {
  display: grid;
  gap: 4px;
  margin: 0;
}

.math-answer-view dt {
  color: var(--muted);
  font-size: 12px;
  font-weight: 650;
}

.math-answer-view dd {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.math-answer-view__text {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.math-answer-view img {
  display: block;
  width: auto;
  max-width: 100%;
  max-height: 500px;
  margin: auto;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: #fff;
  object-fit: contain;
}
</style>
