import type { ParsedQuestion } from '../../types'
import { canConfirmQuestionAnswer, hasCompleteChoiceOptions } from '../questions/questionTypes'
import { isChoiceQuestion } from '../questions/visualQuestion'
import { aiRequest } from './aiImporter'

type ChoiceSuggestion = { suggestedAnswer: string; answerRepairNote?: string }

export function canSuggestChoiceAnswer(question: ParsedQuestion) {
  return !question.ignored && !question.answer.trim() && Boolean(question.stem.trim())
    && isChoiceQuestion(question) && hasCompleteChoiceOptions(question.options)
}

export function choiceSuggestionInput(question: ParsedQuestion) {
  return {
    id: question.id,
    stem: question.stem.trim(),
    options: question.options.map(({ label, text }) => ({ label: label.trim().toUpperCase(), text: text.trim() })),
    ...(question.passage?.trim() ? { passage: question.passage.trim() } : {}),
  }
}

export function requestChoiceSuggestions(questions: ParsedQuestion[], signal?: AbortSignal) {
  return aiRequest<{ suggestions: Record<string, ChoiceSuggestion> }>('/answers/suggest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questions: questions.map(choiceSuggestionInput) }),
    signal,
  })
}

export function applyChoiceSuggestion(question: ParsedQuestion, suggestion?: ChoiceSuggestion) {
  if (!suggestion || !canSuggestChoiceAnswer(question)
    || !canConfirmQuestionAnswer({ ...question, answer: suggestion.suggestedAnswer })) return false
  question.answerNeedsReview = true
  question.suggestedAnswer = suggestion.suggestedAnswer
  question.suggestedOptions = undefined
  question.answerRepairNote = suggestion.answerRepairNote
  return true
}
