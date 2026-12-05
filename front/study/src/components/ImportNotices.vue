<script setup lang="ts">
withDefaults(defineProps<{ warnings?: string[]; label?: string }>(), { label: '查看出题提示' })
</script>

<template>
  <details v-if="warnings?.length" class="import-notices">
    <summary>{{ label }}</summary>
    <ul><li v-for="(warning, index) in warnings" :key="index">{{ warning }}</li></ul>
  </details>
</template>

<style scoped>
.import-notices {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.import-notices summary {
  color: var(--blue);
  cursor: pointer;
  font-weight: 600;
}

.import-notices ul {
  display: grid;
  gap: 4px;
  margin: 4px 0 0;
  padding-inline-start: 18px;
}
</style>
