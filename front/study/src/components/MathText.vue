<script setup lang="ts">
import { computed } from 'vue'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { studyMathParts } from '../services/questions/mathText'

const props = withDefaults(defineProps<{ text: string; mathOnly?: boolean; displayStyle?: boolean; infer?: boolean }>(), { infer: true })
const parts = computed(() => {
  const tokens = studyMathParts(props.text, props.mathOnly, props.infer)
  return tokens.map((part) => {
    if (part.type === 'math' && part.text.length <= 8000) {
      try {
        const display = part.display || props.displayStyle || (props.mathOnly && tokens.length === 1)
        const html = katex.renderToString(part.text, {
          displayMode: display, trust: false, strict: 'ignore', maxSize: 20, maxExpand: 1000,
        })
        return { ...part, display, html }
      } catch {
        // A partial formula stays editable and readable while the user finishes typing it.
      }
    }
    return { ...part, html: '' }
  })
})
</script>

<template>
  <span class="study-math-text">
    <template v-for="part in parts" :key="part.start">
      <span v-if="part.html" class="study-math-formula" :class="{ 'study-math-display': part.display }" v-html="part.html" />
      <template v-else>{{ part.source }}</template>
    </template>
  </span>
</template>

<style scoped>
.study-math-text {
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.study-math-formula {
  display: inline-block;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  vertical-align: middle;
  white-space: normal;
}
.study-math-display {
  display: block;
}
.study-math-formula :deep(.katex) { font-size: 1.06em; }
.study-math-display :deep(.katex-display) { margin: .35em 0; }
.study-math-display :deep(.katex-display > .katex) { text-align: left; }
</style>
