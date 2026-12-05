<script setup lang="ts">
import { computed, ref } from 'vue'
import { BrainCircuit, ChartNoAxesCombined } from 'lucide-vue-next'
import LineChart from '../components/LineChart.vue'
import { dayLabel, memoryCurve } from '../services/knowledge/memoryCurve'
import { useReviewStore } from '../stores/review'

const store = useReviewStore()
const pointId = ref('')
const selected = computed(() => store.knowledgePoints.find((point) => point.id === pointId.value))
const stats = computed(() => selected.value
  ? store.knowledgeStats.filter((stat) => stat.knowledgeId === selected.value?.id)
  : store.knowledgeStats)
const forecast = computed(() => memoryCurve(stats.value, store.knowledgePoints))
const chartLabel = computed(() => selected.value ? `${selected.value.title}的预计记忆保持率` : '题库的预计记忆保持率')
</script>

<template>
  <section class="memory-page" aria-labelledby="memory-heading">
    <header class="page-head">
      <div>
        <h1 id="memory-heading">记忆曲线</h1>
        <p class="muted">{{ store.currentSet?.title }}</p>
      </div>
      <div class="page-head__actions">
        <button class="btn-dark" type="button" @click="store.openStation('recite', selected?.id)">
          <BrainCircuit :size="16" aria-hidden="true" /> 开始背诵
        </button>
      </div>
    </header>

    <section class="memory-panel card">
      <div class="memory-panel__header">
        <div>
          <h2>未来 30 天</h2>
          <p class="muted small">根据已背诵的知识点估算记忆保持率。</p>
        </div>
        <label>
          <span>知识点</span>
          <select v-model="pointId">
            <option value="">全部知识点</option>
            <option v-for="point in store.knowledgePoints" :key="point.id" :value="point.id">{{ point.title }}</option>
          </select>
        </label>
      </div>
      <LineChart v-if="forecast.series.length" :key="`${store.currentSet?.id}:${pointId}`"
        :series="forecast.series" :markers="selected ? forecast.markers : []" :label="chartLabel"
        :threshold="{ y: 0.9, label: '复习线' }" :x-format="dayLabel" :height="250" />
      <div v-else class="memory-panel__empty">
        <ChartNoAxesCombined :size="24" aria-hidden="true" />
        <p>完成一次背诵后，这里会显示{{ selected ? '这个知识点的' : '题库的' }}记忆曲线。</p>
      </div>
    </section>
  </section>
</template>
