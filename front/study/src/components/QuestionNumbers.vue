<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'

/** Numbered buttons for jumping straight to a question; the active one stays scrolled into view. */
const props = defineProps<{ count: number; active: number; done: (index: number) => boolean; disabled?: boolean }>()
const emit = defineEmits<{ jump: [index: number] }>()
const host = ref<HTMLElement | null>(null)

function reveal() {
  void nextTick(() => {
    host.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' })
  })
}

watch(() => props.active, reveal)
onMounted(reveal)
</script>

<template>
  <div ref="host" class="question-numbers" role="tablist" aria-label="题目导航">
    <button
      v-for="index in count"
      :key="index"
      type="button"
      role="tab"
      :class="{ done: done(index - 1), active: index - 1 === active }"
      :aria-selected="index - 1 === active"
      :aria-label="`第 ${index} 题${done(index - 1) ? '，已作答' : ''}`"
      :disabled="disabled"
      @click="emit('jump', index - 1)"
    >{{ index }}</button>
  </div>
</template>
