<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import { Sigma, X } from 'lucide-vue-next'
import { studyMathParts } from '../services/questions/mathText'
import MathText from './MathText.vue'

const props = defineProps<{
  modelValue: string
  label: string
  maxlength: number
  multiline?: boolean
  rows?: number
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

interface Template {
  name: string
  symbol: string
  fields: { label: string; initial: string }[]
  selectedField: number
  write: (values: string[]) => string
}
const templates: Template[] = [
  { name: '分数', symbol: 'a⁄b', selectedField: 0, fields: [{ label: '分子', initial: 'a' }, { label: '分母', initial: 'b' }],
    write: ([a, b]) => `\\frac{${a}}{${b}}` },
  { name: '根号', symbol: '√', selectedField: 0, fields: [{ label: '根号内', initial: 'x' }],
    write: ([x]) => `\\sqrt{${x}}` },
  { name: '定积分', symbol: '∫', selectedField: 2, fields: [
    { label: '下限', initial: '0' }, { label: '上限', initial: '1' },
    { label: '被积函数', initial: 'f(x)' }, { label: '积分变量', initial: 'x' },
  ], write: ([a, b, f, x]) => `\\int_{${a}}^{${b}} ${f}\\,\\mathrm{d}${x}` },
  { name: '乘方', symbol: 'xⁿ', selectedField: 0, fields: [{ label: '底数', initial: 'x' }, { label: '指数', initial: '2' }],
    write: ([x, n]) => `{${x}}^{${n}}` },
  { name: '圆周率', symbol: 'π', fields: [], selectedField: -1, write: () => '\\pi' },
]

const id = useId()
const editor = ref<HTMLInputElement | HTMLTextAreaElement>()
const panel = ref<HTMLElement>()
const chosen = ref(templates[0]!)
const args = ref<string[]>([])
const open = ref(false)
const problem = ref('')
let selection = { start: 0, end: 0, inMath: false, text: '' }
const draft = computed(() => chosen.value.write(args.value.map((value) => value.trim())))
const canInsert = computed(() => !props.disabled && args.value.every((value) => value.trim()))
const hasMath = computed(() => studyMathParts(props.modelValue, !props.multiline).some((p) => p.type === 'math'))

function captureSelection() {
  const el = editor.value!
  const start = el.selectionStart ?? el.value.length
  const end = el.selectionEnd ?? start
  const parts = studyMathParts(el.value, !props.multiline)
  const simpleResult = !props.multiline && parts.every((part) =>
    !part.source.trim() || (part.type === 'math' && part.source === part.text))
  selection = { start, end, text: el.value.slice(start, end), inMath: simpleResult }
  for (const part of parts) {
    if (part.type !== 'math') continue
    const mark = /^(\$\$|\$|\\\[|\\\()/.exec(part.source)?.[0]
    if (!mark) continue
    const innerStart = part.start + mark.length
    const innerEnd = part.end - mark.length
    if (start === part.start && end === part.end) {
      selection = { start: innerStart, end: innerEnd, text: el.value.slice(innerStart, innerEnd), inMath: true }
      return
    }
    if (start >= innerStart && end <= innerEnd) {
      selection.inMath = true
      return
    }
  }
}

function choose(template: Template) {
  chosen.value = template
  args.value = template.fields.map((field, index) =>
    index === template.selectedField && selection.text.trim() ? selection.text.trim() : field.initial)
  problem.value = ''
}
function togglePanel() {
  if (props.disabled) return
  if (open.value) {
    closePanel()
    return
  }
  captureSelection()
  choose(templates[0]!)
  open.value = true
  void nextTick(() => panel.value?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus())
}
function closePanel() {
  open.value = false
  problem.value = ''
  editor.value?.focus({ preventScroll: true })
}
function insert() {
  const el = editor.value
  if (!el || !canInsert.value) return
  const { start, end, inMath } = selection
  let addition = draft.value
  if (!inMath) {
    // Adjacent dollars or a closing dollar followed by a digit would be read as text or a price.
    addition = el.value[start - 1] === '$' || /[0-9$]/.test(el.value[end] || '') ? `\\(${addition}\\)` : `$${addition}$`
  } else if (/\\[a-zA-Z]+$/.test(addition) && /[a-zA-Z]/.test(el.value[end] || '')) {
    addition += ' '
  }
  if (el.value.length - end + start + addition.length > props.maxlength) {
    problem.value = `插入后将超过 ${props.maxlength} 字，请缩短答案或公式。`
    return
  }
  closePanel()
  el.setSelectionRange(start, end)
  // Native insertion joins the text field's undo history in browsers that support it.
  if (document.execCommand?.('insertText', false, addition)) return
  el.setRangeText(addition, start, end, 'end')
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
function leave(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !(event.currentTarget as HTMLElement).contains(event.relatedTarget)) {
    open.value = false
  }
}
function handleKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape' && open.value) {
    event.preventDefault()
    event.stopPropagation()
    closePanel()
  } else if (event.key === 'Enter' && open.value && event.target instanceof HTMLInputElement && panel.value?.contains(event.target)) {
    event.preventDefault()
    event.stopPropagation()
    insert()
  }
}
function onInput(event: Event) {
  open.value = false
  emit('update:modelValue', (event.target as HTMLTextAreaElement | HTMLInputElement).value)
}
</script>

<template>
  <div class="math-entry" role="group" :aria-labelledby="id + '-label'" @focusout="leave" @keydown="handleKey">
    <div class="math-entry__header">
      <label :id="id + '-label'" :for="id">{{ label }}</label>
      <button type="button" class="math-entry__trigger" :aria-label="label + '插入公式'" :aria-expanded="open"
        :aria-controls="id + '-tools'" :disabled="disabled" @mousedown.prevent @click="togglePanel">
        <Sigma :size="15" aria-hidden="true" />插入公式
      </button>
    </div>
    <div class="math-entry__body">
      <input v-if="!multiline" :id="id" ref="editor" :value="modelValue" :maxlength="maxlength" :disabled="disabled"
        placeholder="直接输入结果或 LaTeX 公式" spellcheck="false" autocomplete="off" @focus="open = false" @input="onInput" />
      <textarea v-else :id="id" ref="editor" :value="modelValue" :maxlength="maxlength" :disabled="disabled" :rows="rows || 4"
        placeholder="输入推导过程，可用 $…$ 混排公式" spellcheck="false" @focus="open = false" @input="onInput" />
      <div v-if="hasMath" class="math-entry__preview" role="region" :aria-label="label + '预览'">
        <MathText :text="modelValue" :math-only="!multiline" :display-style="!multiline" />
      </div>
    </div>
    <section v-if="open" :id="id + '-tools'" ref="panel" class="math-entry__panel" :aria-label="label + '公式编辑器'">
      <div class="math-entry__templates">
        <button v-for="template in templates" :key="template.name" type="button" :aria-label="template.name"
          :title="template.name" :aria-pressed="chosen.name === template.name" :disabled="disabled" @click="choose(template)">
          <span aria-hidden="true">{{ template.symbol }}</span>{{ template.name }}
        </button>
        <button class="math-entry__close" type="button" aria-label="关闭公式编辑器" @click="closePanel"><X :size="16" /></button>
      </div>
      <div v-if="chosen.fields.length" class="math-entry__params">
        <label v-for="(field, index) in chosen.fields" :key="chosen.name + field.label">
          {{ field.label }}<input v-model="args[index]" :maxlength="maxlength" :disabled="disabled" spellcheck="false" autocomplete="off" @focus="($event.target as HTMLInputElement).select()" />
        </label>
      </div>
      <div class="math-entry__apply">
        <div :aria-label="chosen.name + '预览'" role="region"><MathText :text="draft" math-only display-style /></div>
        <button type="button" :disabled="!canInsert" @click="insert">插入到答案</button>
      </div>
      <p v-if="problem" class="error-line" role="alert">{{ problem }}</p>
    </section>
  </div>
</template>

<style scoped>
.math-entry { display: grid; gap: 6px; min-width: 0; }
.math-entry__header, .math-entry__apply, .math-entry__templates { display: flex; align-items: center; gap: 6px; }
.math-entry__header, .math-entry__apply { justify-content: space-between; }
.math-entry__header > label, .math-entry__params label { color: var(--muted); font-size: 13px; font-weight: 600; }
.math-entry button { font: inherit; color: var(--ink); border: 1px solid transparent; border-radius: var(--radius-sm); background: transparent; cursor: pointer; transition: color 140ms ease, background-color 140ms ease; }
.math-entry .math-entry__trigger { display: inline-flex; align-items: center; gap: 3px; min-height: 32px; padding: 0 7px; color: var(--muted); font-size: 12px; }
.math-entry button:hover:not(:disabled), .math-entry button[aria-pressed='true'], .math-entry button[aria-expanded='true'] { background: var(--ink); color: var(--paper); }
.math-entry button:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.math-entry button:disabled { cursor: default; opacity: .45; }
.math-entry__body { min-width: 0; overflow: hidden; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--panel-solid); }
.math-entry__body:focus-within { border-color: var(--ink); box-shadow: 0 0 0 2px var(--blue-wash); }
.math-entry .math-entry__body :is(textarea, input:not([type])) { display: block; border: 0; border-radius: 0; box-shadow: none; color: var(--ink); font: inherit; line-height: 1.6; }
.math-entry__body textarea { min-height: 78px; }
.math-entry__preview { border-top: 1px solid var(--line); padding: 10px 12px; }
.math-entry__panel { display: grid; min-width: 0; gap: 10px; padding: 10px 12px; background: var(--soft); border: 1px solid var(--line); border-radius: var(--radius-sm); }
.math-entry__templates { flex-wrap: wrap; }
.math-entry__templates button { display: inline-flex; align-items: center; gap: 4px; padding: 3px 7px; min-height: 32px; font-size: 12px; }
.math-entry__templates button span { font: italic 17px/1 Georgia, serif; }
.math-entry__close { margin-inline-start: auto; }
.math-entry__params { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 94px), 1fr)); gap: 8px; }
.math-entry__params label { display: grid; gap: 3px; min-width: 0; }
.math-entry .math-entry__params input { min-width: 0; min-height: 36px; font-size: 15px; color: var(--ink); }
.math-entry__apply > div, .math-entry__preview { min-width: 0; overflow-x: auto; }
.math-entry__apply { gap: 12px; }
.math-entry__apply > div { padding: 4px 0; font-size: 17px; }
.math-entry__body:has(input) .math-entry__preview { font-size: 17px; }
.math-entry__apply button { flex: none; min-height: 34px; padding: 4px 10px; border-color: var(--line-strong); background: var(--panel-solid); font-size: 13px; }
@media (pointer: coarse) { .math-entry button { min-height: 40px; } .math-entry .math-entry__params input { min-height: 42px; font-size: 16px; } }
@media (prefers-reduced-motion: reduce) { .math-entry button { transition: none; } }
</style>
