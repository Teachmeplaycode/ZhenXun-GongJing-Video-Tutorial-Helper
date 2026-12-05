<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { Settings2 } from 'lucide-vue-next'
import { useReviewStore } from '../stores/review'

/** Compact line on the upload panel: who will process the file, and a way into settings. */
const store = useReviewStore()

const label = computed(() => {
  const settings = store.aiSettings
  if (!settings) return '连接不到本地后端'
  if (settings.generator === 'ollama') return `${settings.hasApiKey ? '优先 Ollama' : '本地 Ollama'} · ${settings.ollamaModel}`
  return settings.hasApiKey ? `${settings.provider === 'deepseek' ? 'DeepSeek' : '云端 API'} · ${settings.model}` : '还没有配置 API Key'
})
const status = computed(() => {
  const settings = store.aiSettings
  if (!settings) return 'is-ollama-down'
  if (settings.generator === 'ollama') return ''
  return settings.hasApiKey ? 'is-ok' : 'is-model-missing'
})

onMounted(() => {
  if (!store.aiSettings) void store.loadAiSettings()
})
</script>

<template>
  <div class="ai-settings-entry">
    <span class="service-status" :class="status"><i aria-hidden="true" />{{ label }}</span>
    <button type="button" class="mini-command" @click="store.openSettings(store.aiSettings?.generator === 'ollama' ? 'usage' : 'api')"><Settings2 :size="14" /> 设置</button>
  </div>
</template>
