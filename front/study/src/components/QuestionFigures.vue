<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  assetIds?: string[]
  assetUrls?: Record<string, string>
  label?: string
}>(), { label: '题图' })

const figures = computed(() => (props.assetIds ?? []).flatMap((id) => {
  const url = props.assetUrls?.[id]
  return url ? [{ id, url }] : []
}))
</script>

<template>
  <div v-if="figures.length" class="question-figures" role="group" :aria-label="label">
    <img v-for="({ id, url }, index) in figures" :key="id" :src="url" :alt="`${label} ${index + 1}`" loading="lazy" />
  </div>
</template>

<style scoped>
.question-figures {
  display: grid;
  gap: 12px;
  margin-block-start: 10px;
  min-width: 0;
}

.question-figures img {
  display: block;
  max-width: 100%;
  height: auto;
}
</style>
