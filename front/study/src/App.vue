<script setup lang="ts">
import { computed } from 'vue'
import { useFrameSeekBridge } from './frameSeekBridge'
import { useBankOrganization } from './services/importers/bankOrganization'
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
import MemoryStation from './stations/MemoryStation.vue'
import TutorialStation from './stations/TutorialStation.vue'

const store = useReviewStore()
useBankOrganization(store)
const embedded = window.parent !== window
const view = computed(() => store.station ?? ([embedded ? 'library' : 'home', 'bank', 'setup', 'quiz', 'result'][store.slideIndex] ?? 'home'))
const viewIndex = computed(() => ['home', 'bank', 'setup', 'quiz', 'result', 'graph', 'recite', 'mistakes', 'library', 'memory', 'tutorial'].indexOf(view.value === 'import' ? 'home' : view.value))
// The ASCII field is the home page's texture; on work screens it recedes behind the content.
const fieldIntensity = computed(() => ({ home: 1, graph: 0.35, quiz: 0.25 } as Record<string, number>)[view.value] ?? 0.45)

const { requestPractice, quizSettings, applyQuizSettings, closeQuizSettings, notifyQuizModelSettingsSaved } = useFrameSeekBridge(store)
</script>

<template>
  <template v-if="!embedded">
    <AsciiField :intensity="fieldIntensity" />
    <div class="paper-wash" aria-hidden="true" />
  </template>

  <AppHeader :embedded="embedded" />

  <SlideDeck :active-index="viewIndex">
    <div class="view" :data-view="view">
      <KnowledgeStation v-if="view === 'graph'" :embedded="embedded" />
      <ReciteStation v-else-if="view === 'recite'" />
      <MistakeStation v-else-if="view === 'mistakes'" />
      <MemoryStation v-else-if="view === 'memory'" />
      <TutorialStation v-else-if="view === 'tutorial'" />
      <LibraryStation v-else-if="view === 'library'" :request-practice="embedded ? requestPractice : undefined" />
      <ImportSlide v-else-if="view === 'home' || view === 'import'" :embedded="embedded" />
      <PreviewSlide v-else-if="store.slideIndex === 1" />
      <SetupSlide v-else-if="store.slideIndex === 2" />
      <QuizSlide v-else-if="store.slideIndex === 3" />
      <ResultSlide v-else-if="store.slideIndex === 4" />
    </div>
  </SlideDeck>

  <SettingsDialog v-if="store.settingsOpen || quizSettings" :quiz-settings="quizSettings"
    @apply-quiz="applyQuizSettings" @cancel-quiz="closeQuizSettings" @settings-saved="notifyQuizModelSettingsSaved" />
</template>
