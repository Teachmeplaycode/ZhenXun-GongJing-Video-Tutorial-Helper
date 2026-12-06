<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, Combine, EyeOff, Loader2, Plus, RotateCcw, Scissors, Trash2 } from 'lucide-vue-next'
import { MATH_QUESTION_TYPES, QUESTION_TYPES, type ParsedQuestion, type QuestionOption, type QuestionType } from '../types'
import { isChoiceQuestion, isVisualOnlyQuestion, QUESTION_TYPE_LABELS, visualQuestionTypeLabel } from '../services/questions/visualQuestion'
import { canConfirmQuestionAnswer, canConfirmSuggestedAnswer } from '../services/questions/questionTypes'
import { canSuggestChoiceAnswer } from '../services/importers/choiceSuggestions'
import { canGenerateQuestionExplanation } from '../services/importers/questionExplanation'
import { isMathQuestionType } from '../services/questions/mathResponse'
import QuestionVisualImage from './QuestionVisualImage.vue'
import QuestionFigures from './QuestionFigures.vue'
import QuestionReferenceLink from './QuestionReferenceLink.vue'
import CodeTestEditor from './CodeTestEditor.vue'

const props = defineProps<{
  question: ParsedQuestion
  index: number
  canMergeNext: boolean
  selected?: boolean
  assetUrl?: string
  figureUrls?: Record<string, string>
  passageMissing?: boolean
  suggestingAnswer?: boolean
  answerSuggestionError?: string
  generatingExplanation?: boolean
  explanationError?: string
}>()

const emit = defineEmits<{
  patch: [id: string, patch: Partial<ParsedQuestion>]
  confirmAnswer: [id: string, useSuggestion?: boolean]
  suggestAnswer: [id: string]
  generateExplanation: [id: string]
  option: [id: string, optionIndex: number, patch: Partial<QuestionOption>]
  addOption: [id: string]
  removeOption: [id: string, optionIndex: number]
  split: [id: string]
  mergeNext: [id: string]
  ignore: [id: string, ignored: boolean]
}>()

const visualOnly = computed(() => isVisualOnlyQuestion(props.question))
const hasQuestionCrop = computed(() => props.question.visual && props.question.visual.source !== 'synthetic_text')
const typeOptions = computed<readonly QuestionType[]>(() => hasQuestionCrop.value ? ['short', ...MATH_QUESTION_TYPES] : QUESTION_TYPES)
const allowsOptions = computed(() => ['choice', 'reading', 'passage_cloze'].includes(props.question.type))
const allowsAliases = computed(() => ['vocabulary', 'passage_cloze', 'translation'].includes(props.question.type) && !isChoiceQuestion(props.question))
const aliases = computed(() => props.question.blankAnswers?.map((group) => group.join(' | ')).join('\n') ?? '')
const canSuggestAnswer = computed(() => !props.passageMissing
  && canSuggestChoiceAnswer(props.question) && !canConfirmSuggestedAnswer(props.question))

const canGenerateExplanation = computed(() => !props.passageMissing && canGenerateQuestionExplanation(props.question))
const explanationLabel = computed(() => isMathQuestionType(props.question.type) ? '解析与评分要点' : '解析')

function patchText(field: 'stem' | 'passage' | 'answer' | 'explanation', event: Event) {
  const value = (event.target as HTMLTextAreaElement).value
  const patch: Partial<ParsedQuestion> = { [field]: value }
  if (field === 'answer' && allowsAliases.value) patch.blankAnswers = props.question.blankAnswers
  if (field === 'explanation') patch.explanationSource = undefined
  emit('patch', props.question.id, patch)
}

function patchEnabled(event: Event) {
  emit('patch', props.question.id, { enabled: (event.target as HTMLInputElement).checked })
}

function patchType(event: Event) {
  emit('patch', props.question.id, { type: (event.target as HTMLSelectElement).value as QuestionType })
}

function patchAnswerLanguage(event: Event) {
  const language = (event.target as HTMLSelectElement).value
  emit('patch', props.question.id, { answerLanguage: language === 'en' || language === 'zh' ? language : undefined })
}

function patchAliases(event: Event) {
  const value = (event.target as HTMLTextAreaElement).value
  const rows = props.question.type === 'passage_cloze' ? value.split('\n') : [value.replaceAll('\n', '|')]
  const blankAnswers = value.trim() ? rows.map((line) => line.split('|').map((answer) => answer.trim()).filter(Boolean)) : undefined
  emit('patch', props.question.id, { blankAnswers })
}

function patchOption(optionIndex: number, field: keyof QuestionOption, event: Event) {
  emit('option', props.question.id, optionIndex, { [field]: (event.target as HTMLInputElement).value })
}
</script>

<template>
  <article class="question-editor" :class="{ disabled: !question.enabled, selected, ignored: question.ignored, 'visual-only': visualOnly }">
    <header>
      <label v-if="!visualOnly" class="switch">
        <input type="checkbox" :checked="question.enabled" @change="patchEnabled" />
        <span>{{ String(index + 1).padStart(2, '0') }}</span>
      </label>
      <span v-else class="mono visual-index">{{ String(index + 1).padStart(2, '0') }}</span>

      <div class="editor-meta">
        <span v-if="question.visual" class="page-meta">第 {{ question.visual.pageNumber }} 页</span>
        <span v-if="question.visual?.engine" class="engine-meta">{{ question.visual.engine }}</span>
        <span class="confidence">{{ Math.round(question.confidence * 100) }}%</span>
        <span v-if="question.ocrReviewState === 'needs_review'" class="warning">需确认</span>
        <span v-if="question.ignored" class="warning">已忽略</span>
        <span v-if="question.warnings.length" class="warning">{{ question.warnings[0] }}</span>
      </div>

      <label class="select-wrap">
        <select :value="visualOnly ? 'short' : question.type" aria-label="题型" @change="patchType">
          <option v-for="type in typeOptions" :key="type" :value="type">{{ type === 'short' && hasQuestionCrop ? '图片题' : QUESTION_TYPE_LABELS[type] }}</option>
        </select>
        <ChevronDown :size="14" />
      </label>
    </header>

    <div v-if="question.suggestedType" class="type-review-note">
      <small class="warning">AI 复核建议：{{ visualQuestionTypeLabel({ type: question.suggestedType }) }}</small>
      <button type="button" class="mini-command" @click="emit('patch', question.id, { suggestedType: undefined })">保留当前题型</button>
    </div>

    <QuestionVisualImage
      v-if="question.visual && assetUrl"
      :visual="question.visual"
      :asset-url="assetUrl"
    />
    <QuestionFigures v-if="visualOnly" :asset-ids="question.figureAssetIds" :asset-urls="figureUrls" />
    <p v-if="visualOnly" class="visual-editor-note">
      交卷时，视觉模型会结合当前题图和作答评分。可以选择计算题、作图题或证明题以使用对应的作答方式。
    </p>
    <QuestionFigures v-if="visualOnly" :asset-ids="question.explanationFigureAssetIds" :asset-urls="figureUrls" label="解析图" />

    <template v-else>
      <p v-if="passageMissing" class="warning">阅读原文缺失或过短，暂不进入练习。补全英文原文或改正题型后即可练习。</p>
      <label v-if="question.type === 'reading'" class="field">
        <span>阅读原文</span>
        <textarea :value="question.passage || ''" :rows="question.passage ? 6 : 3" lang="en" @input="patchText('passage', $event)" />
      </label>
      <div class="question-stem-block">
        <label class="field">
          <span>题干</span>
          <textarea :value="question.stem" rows="2" @input="patchText('stem', $event)" />
        </label>
        <QuestionFigures :asset-ids="question.figureAssetIds" :asset-urls="figureUrls" />
      </div>
      <label v-if="question.type === 'writing'" class="field">
        <span>作答语言</span>
        <select :value="question.answerLanguage || ''" @change="patchAnswerLanguage">
          <option value="">自动判断</option>
          <option value="en">英文</option>
          <option value="zh">中文</option>
        </select>
      </label>

      <div v-if="allowsOptions || (question.suggestedType && question.options.length)" class="option-list">
        <label v-for="(option, optionIndex) in question.options" :key="`${question.id}-${optionIndex}`">
          <input
            class="option-label"
            :aria-label="`选项 ${optionIndex + 1} 标号`"
            :value="option.label"
            maxlength="2"
            @input="patchOption(optionIndex, 'label', $event)"
          />
          <input :aria-label="`选项 ${optionIndex + 1} 内容`" :value="option.text" @input="patchOption(optionIndex, 'text', $event)" />
          <button type="button" title="删除选项" @click="emit('removeOption', question.id, optionIndex)">
            <Trash2 :size="15" />
          </button>
        </label>
        <button v-if="allowsOptions" type="button" class="mini-command" @click="emit('addOption', question.id)">
          <Plus :size="14" /> 添加选项
        </button>
      </div>

      <div class="field">
        <div class="answer-field-heading">
          <label :for="`standard-answer-${question.id}`"><span>标准答案</span></label>
          <button
            v-if="canSuggestAnswer || suggestingAnswer"
            type="button"
            class="mini-command"
            :disabled="suggestingAnswer"
            :aria-busy="suggestingAnswer || undefined"
            @click="emit('suggestAnswer', question.id)"
          >
            <Loader2 v-if="suggestingAnswer" class="spin" :size="14" aria-hidden="true" />
            {{ suggestingAnswer ? '正在给答案…' : 'AI 给答案' }}
          </button>
        </div>
        <textarea :id="`standard-answer-${question.id}`" :value="question.answer" rows="3" @input="patchText('answer', $event)" />
        <small v-if="answerSuggestionError && canSuggestAnswer" class="warning" role="alert">{{ answerSuggestionError }}</small>
      </div>
      <template v-if="question.answerNeedsReview || question.optionNeedsReview">
        <div v-if="question.suggestedOptions?.length">
          <strong>AI 建议选项</strong>
          <ul aria-label="AI 建议选项">
            <li v-for="option in question.suggestedOptions" :key="option.label">{{ option.label }}. {{ option.text }}</li>
          </ul>
        </div>
        <div v-if="question.suggestedAnswer || question.answerRepairNote" class="type-review-note">
          <strong v-if="question.suggestedAnswer">AI 建议答案：{{ question.suggestedAnswer }}</strong>
          <small v-if="question.answerRepairNote" class="muted">{{ question.answerRepairNote }}</small>
          <button v-if="question.suggestedAnswer && !question.answer.trim()" type="button" class="mini-command" :disabled="!canConfirmSuggestedAnswer(question)" @click="emit('confirmAnswer', question.id, true)">确认 AI 建议</button>
        </div>
        <div class="type-review-note">
          <small class="warning">{{ question.optionNeedsReview
            ? '核对选项和答案后确认，这道题才能进入练习。'
            : '填写或确认答案后，这道题才能进入练习。' }}</small>
          <button type="button" class="mini-command" :disabled="!canConfirmQuestionAnswer(question)" @click="emit('confirmAnswer', question.id)">确认答案</button>
        </div>
      </template>
      <label v-if="allowsAliases" class="field">
        <span>可接受答案</span>
        <textarea :value="aliases" rows="2" @change="patchAliases" />
        <small class="muted">{{ question.type === 'passage_cloze' ? '每行对应一个空，备选答案用 | 分隔。' : '多个等价答案用 | 分隔。' }}</small>
      </label>
      <div class="question-explanation-block">
        <div class="field">
          <div class="answer-field-heading">
            <label :for="`explanation-${question.id}`">
              <span>{{ explanationLabel }}</span>
              <small v-if="question.explanationSource === 'ai'"> · AI 生成</small>
              <small v-else-if="question.answerSource === 'ai'"> · AI 生成答案</small>
            </label>
            <button
              v-if="canGenerateExplanation || generatingExplanation"
              type="button"
              class="mini-command"
              :disabled="generatingExplanation"
              :aria-busy="generatingExplanation || undefined"
              @click="emit('generateExplanation', question.id)"
            >
              <Loader2 v-if="generatingExplanation" class="spin" :size="14" aria-hidden="true" />
              {{ generatingExplanation ? '正在生成解析…' : 'AI 生成解析' }}
            </button>
          </div>
          <textarea :id="`explanation-${question.id}`" :aria-label="explanationLabel" :value="question.explanation || ''" rows="2" @input="patchText('explanation', $event)" />
          <small v-if="explanationError && !generatingExplanation" class="warning" role="alert">{{ explanationError }}</small>
        </div>
        <QuestionFigures :asset-ids="question.explanationFigureAssetIds" :asset-urls="figureUrls" label="解析图" />
      </div>
      <QuestionReferenceLink v-if="question.reference" :source="question.reference" />
      <CodeTestEditor v-if="question.type === 'code'" :question="question" @update="emit('patch', question.id, { programming: $event })" />
    </template>

    <footer>
      <template v-if="!visualOnly">
        <button type="button" class="mini-command" @click="emit('split', question.id)">
          <Scissors :size="14" /> 按空行拆分答案
        </button>
        <button type="button" class="mini-command" :disabled="!canMergeNext" @click="emit('mergeNext', question.id)">
          <Combine :size="14" /> 合并下一题
        </button>
      </template>
      <button type="button" class="mini-command" @click="emit('ignore', question.id, !question.ignored)">
        <RotateCcw v-if="question.ignored" :size="14" />
        <EyeOff v-else :size="14" />
        {{ question.ignored ? '恢复题目' : '忽略题目' }}
      </button>
    </footer>
  </article>
</template>

<style scoped>
.answer-field-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
</style>
