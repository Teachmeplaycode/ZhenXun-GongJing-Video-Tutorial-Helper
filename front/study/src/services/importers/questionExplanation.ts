import type { ParsedQuestion } from '../../types'
import { canConfirmQuestionAnswer } from '../questions/questionTypes'
import { isVisualOnlyQuestion } from '../questions/visualQuestion'
import { aiRequest } from './aiImporter'

export function canGenerateQuestionExplanation(question: ParsedQuestion) {
  return !question.ignored && !question.answerNeedsReview && !question.optionNeedsReview
    && !question.explanation?.trim() && Boolean(question.stem.trim())
    && !isVisualOnlyQuestion(question) && canConfirmQuestionAnswer(question)
}

export function questionExplanationInput(question: ParsedQuestion) {
  const passage = question.passage?.trim()
  return {
    stem: question.stem.trim(),
    options: question.options.map(({ label, text }) => ({ label: label.trim().toUpperCase(), text: text.trim() })),
    answer: question.answer.trim(),
    ...(passage ? { passage } : {}),
  }
}

export function requestQuestionExplanation(input: ReturnType<typeof questionExplanationInput>) {
  return aiRequest<{ explanation: string }>('/answers/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}
