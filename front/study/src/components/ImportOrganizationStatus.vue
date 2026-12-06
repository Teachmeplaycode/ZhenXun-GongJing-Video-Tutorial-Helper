<script setup lang="ts">
import { computed } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import type { StudySetAiOrganization } from '../types'

const props = defineProps<{ organization: StudySetAiOrganization; inspectedDocument?: boolean }>()
const emit = defineEmits<{ retry: [] }>()

const pending = computed(() => props.organization.status === 'queued' || props.organization.status === 'processing')
const failed = computed(() => props.organization.status === 'failed')
const message = computed(() => {
  if (pending.value) return props.inspectedDocument ? '原文件已保存，AI 正在检查文档' : '题库已保存，AI 正在后台整理'
  if (failed.value) return props.inspectedDocument ? '文档检查未完成，原文件已保留' : 'AI 整理未完成，题库已保留'
  const count = props.organization.suggestedCount
  return count ? `AI 整理完成，已给出 ${count} 条建议` : 'AI 整理完成'
})
const detail = computed(() => {
  if (failed.value) return props.organization.error
  if (pending.value) return props.organization.stage
  return props.organization.warning
})
const batchProgress = computed(() => {
  const { completedBatches = 0, totalBatches } = props.organization
  return pending.value && totalBatches ? `${completedBatches} / ${totalBatches} 批` : ''
})
</script>

<template>
  <div class="banner organization-status" :class="{ 'banner--error': failed }" :role="failed ? 'alert' : 'status'">
    <Loader2 v-if="pending" :size="15" class="spin" aria-hidden="true" />
    <span>{{ message }}</span>
    <small v-if="detail">{{ detail }}</small>
    <small v-if="batchProgress">{{ batchProgress }}</small>
    <button v-if="failed" type="button" class="btn-outline btn-sm" @click="emit('retry')">重试 AI 整理</button>
  </div>
</template>

<style scoped>
.organization-status small {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
