<script setup lang="ts">
import { watch } from 'vue'

const props = defineProps<{ activeIndex: number }>()

watch(() => props.activeIndex, () => window.scrollTo(0, 0), { flush: 'post' })
</script>

<template>
  <main id="review-content" class="deck" tabindex="-1">
    <slot />
  </main>
</template>
