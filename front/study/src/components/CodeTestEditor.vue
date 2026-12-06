<script setup lang="ts">
import { computed } from 'vue'
import { Plus, Trash2 } from 'lucide-vue-next'
import StudyFilter from './StudyFilter.vue'
import { codeLanguageOptions } from './studyOptions'
import { defaultCodeLanguage } from '../services/judge/codeJudge'
import type { CodeTest, ParsedQuestion, ProgrammingQuestion } from '../types'

const props = defineProps<{ question: ParsedQuestion }>()
const emit = defineEmits<{ update: [programming: ProgrammingQuestion] }>()
const language = computed(() => defaultCodeLanguage(props.question))
const tests = computed(() => props.question.programming?.tests ?? [])

function change(index: number, patch: Partial<CodeTest>) {
  emit('update', { language: language.value, tests: tests.value.map((test, position) => position === index ? { ...test, ...patch } : test) })
}

function remove(index: number) {
  emit('update', { language: language.value, tests: tests.value.filter((_, position) => position !== index) })
}

function add() {
  if (tests.value.length >= 8) return
  emit('update', { language: language.value, tests: [...tests.value, { input: '', expected: '', public: true }] })
}
</script>

<template>
  <details class="programming-tests">
    <summary>判题用例（{{ tests.length }}）</summary>
    <p class="setup-hint">每个用例会把标准输入交给程序，并比较标准输出。勾选「显示为样例」的用例可在作答时直接试跑。</p>
    <div class="field">
      <span>默认语言</span>
      <StudyFilter compact label="默认语言" :model-value="language" :options="codeLanguageOptions"
        @update:model-value="value => emit('update', { language: value, tests })" />
    </div>
    <fieldset v-for="(test, index) in tests" :key="index" class="programming-test-edit">
      <legend>用例 {{ index + 1 }}</legend>
      <label class="field"><span>标准输入</span><textarea :value="test.input" rows="2" maxlength="32768" @input="change(index, { input: ($event.target as HTMLTextAreaElement).value })" /></label>
      <label class="field"><span>预期输出</span><textarea :value="test.expected" rows="2" maxlength="32768" @input="change(index, { expected: ($event.target as HTMLTextAreaElement).value })" /></label>
      <div class="programming-test-edit__footer">
        <label class="check-row"><input type="checkbox" :checked="test.public" @change="change(index, { public: ($event.target as HTMLInputElement).checked })" /> 显示为样例</label>
        <button class="mini-command" type="button" @click="remove(index)"><Trash2 :size="14" /> 删除用例</button>
      </div>
    </fieldset>
    <button type="button" class="mini-command" :disabled="tests.length >= 8" @click="add"><Plus :size="14" /> 添加用例</button>
  </details>
</template>
