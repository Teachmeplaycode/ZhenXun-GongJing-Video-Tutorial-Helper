<script setup lang="ts">
/** A tick per question: scales from 5 to several hundred questions without wrapping into a wall of circles. */
defineProps<{ count: number; active: number; done: (index: number) => boolean; disabled?: boolean }>()
const emit = defineEmits<{ jump: [index: number] }>()
</script>

<template>
  <div class="question-strip" role="tablist" aria-label="题目导航">
    <button
      v-for="index in count"
      :key="index"
      type="button"
      role="tab"
      :class="{ done: done(index - 1), active: index - 1 === active }"
      :aria-selected="index - 1 === active"
      :aria-label="`第 ${index} 题${done(index - 1) ? '，已作答' : ''}`"
      :title="`第 ${index} 题`"
      :disabled="disabled"
      @click="emit('jump', index - 1)"
    />
  </div>
</template>
