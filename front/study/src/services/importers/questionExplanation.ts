import type { ImportMode, ParsedQuestion } from '../../types'
import { canConfirmQuestionAnswer, needsReadingPassage } from '../questions/questionTypes'
import { isVisualOnlyQuestion } from '../questions/visualQuestion'
import { answerSuggestionInput } from './answerSuggestions'
import { aiRequest } from './aiImporter'

export function canGenerateQuestionExplanation(question: ParsedQuestion, origin?: ImportMode) {
  return !question.ignored && !question.answerNeedsReview && !question.optionNeedsReview
    && !question.explanation?.trim() && Boolean(question.stem.trim())
    && !isVisualOnlyQuestion(question) && canConfirmQuestionAnswer(question)
    && !needsReadingPassage(question, origin)
}

export function questionExplanationInput(question: ParsedQuestion) {
  return { ...answerSuggestionInput(question), answer: question.answer.trim() }
}

export function requestQuestionExplanations(questions: ParsedQuestion[], signal?: AbortSignal) {
  return aiRequest<{ explanations: Record<string, string> }>('/answers/explain/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questions: questions.map(questionExplanationInput) }),
    signal,
  })
}
