<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  assetIds?: string[]
  assetUrls?: Record<string, string>
}>()

const figures = computed(() => (props.assetIds ?? []).flatMap((id) => {
  const url = props.assetUrls?.[id]
  return url ? [{ id, url }] : []
}))
</script>

<template>
  <div v-if="figures.length" class="question-figures" role="group" aria-label="题图">
    <img v-for="({ id, url }, index) in figures" :key="id" :src="url" :alt="`题图 ${index + 1}`" loading="lazy" />
  </div>
</template>

<style scoped>
.question-figures {
  display: grid;
  gap: 12px;
  margin-block: 12px;
  min-width: 0;
}

.question-figures img {
  display: block;
  max-width: 100%;
  height: auto;
}
</style>
