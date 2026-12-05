<script setup lang="ts">
import { CODE_VERDICT_LABELS } from '../services/judge/codeJudge'
import type { CodeRunResult } from '../types'

defineProps<{ result: CodeRunResult }>()
</script>

<template>
  <div class="code-run-result">
    <header>
      <strong :data-verdict="result.verdict">{{ CODE_VERDICT_LABELS[result.verdict] }}</strong>
      <span v-if="result.total">{{ result.passed }} / {{ result.total }} 个用例</span>
      <span>{{ result.durationMs }} ms</span>
    </header>
    <details v-for="test in result.cases" :key="test.index" :open="result.cases.length === 1 || test.verdict !== 'accepted'">
      <summary>用例 {{ test.index }} · {{ CODE_VERDICT_LABELS[test.verdict] }}</summary>
      <div v-if="test.input !== undefined" class="code-case-fields">
        <section v-if="test.input"><span>输入</span><pre>{{ test.input }}</pre></section>
        <section v-if="test.expected != null"><span>预期输出</span><pre>{{ test.expected || '（空）' }}</pre></section>
        <section v-if="test.output !== undefined"><span>实际输出</span><pre>{{ test.output || '（空）' }}</pre></section>
      </div>
      <pre v-if="test.stderr" class="code-run-stderr">{{ test.stderr }}</pre>
      <p v-if="test.input === undefined && !test.stderr" class="setup-hint">此用例的输入和输出已隐藏。</p>
    </details>
  </div>
</template>
