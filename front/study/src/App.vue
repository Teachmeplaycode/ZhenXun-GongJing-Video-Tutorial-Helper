<script setup lang="ts">
import { computed } from 'vue'
import { useFrameSeekBridge } from './frameSeekBridge'
import AppHeader from './components/AppHeader.vue'
import AsciiField from './components/AsciiField.vue'
import SlideDeck from './components/SlideDeck.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import { useReviewStore } from './stores/review'
import ImportSlide from './slides/ImportSlide.vue'
import PreviewSlide from './slides/PreviewSlide.vue'
import SetupSlide from './slides/SetupSlide.vue'
import QuizSlide from './slides/QuizSlide.vue'
import ResultSlide from './slides/ResultSlide.vue'
import KnowledgeStation from './stations/KnowledgeStation.vue'
import ReciteStation from './stations/ReciteStation.vue'
import MistakeStation from './stations/MistakeStation.vue'
import LibraryStation from './stations/LibraryStation.vue'

const store = useReviewStore()
const view = computed(() => store.station ?? (['home', 'bank', 'setup', 'quiz', 'result'][store.slideIndex] ?? 'home'))
// The ASCII field is the home page's texture; on work screens it recedes behind the content.
const fieldIntensity = computed(() => ({ home: 1, graph: 0.35, quiz: 0.25 } as Record<string, number>)[view.value] ?? 0.45)

useFrameSeekBridge(store)
</script>

<template>
  <AsciiField :intensity="fieldIntensity" />
  <div class="paper-wash" aria-hidden="true" />

  <AppHeader />

  <SlideDeck :active-index="store.station ? 10 + ['graph', 'recite', 'mistakes', 'library'].indexOf(store.station) : store.slideIndex">
    <div class="view" :data-view="view">
      <KnowledgeStation v-if="store.station === 'graph'" />
      <ReciteStation v-else-if="store.station === 'recite'" />
      <MistakeStation v-else-if="store.station === 'mistakes'" />
      <LibraryStation v-else-if="store.station === 'library'" />
      <ImportSlide v-else-if="store.slideIndex === 0" />
      <PreviewSlide v-else-if="store.slideIndex === 1" />
      <SetupSlide v-else-if="store.slideIndex === 2" />
      <QuizSlide v-else-if="store.slideIndex === 3" />
      <ResultSlide v-else-if="store.slideIndex === 4" />
    </div>
  </SlideDeck>

  <SettingsDialog v-if="store.settingsOpen" />
</template>
