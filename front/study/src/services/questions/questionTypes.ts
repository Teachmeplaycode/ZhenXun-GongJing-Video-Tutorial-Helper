import { READING_WRITING_QUESTION_TYPES, type ImportMode, type ParsedQuestion, type QuestionOption, type QuestionType, type ReadingWritingQuestionType } from '../../types'
import { normalizeAnswer } from '../grading/normalize'
import { isChoiceQuestion, isVisualOnlyQuestion } from './visualQuestion'

export function isReadingWritingQuestionType(type: string | undefined): type is ReadingWritingQuestionType {
  return READING_WRITING_QUESTION_TYPES.some((candidate) => candidate === type)
}

export function needsReadingPassage(question: ParsedQuestion, origin?: ImportMode): boolean {
  if (origin !== 'material' || question.type !== 'reading' || isVisualOnlyQuestion(question)) return false

  const passage = question.passage?.trim()
  const segments = (passage || question.stem).trim().split(/\n+|(?<=[.!?。！？])\s+/).map((segment) => segment.trim()).filter(Boolean)
  // The last segment of a legacy stem is the prompt. Only prose before it counts.
  const candidates = passage ? segments : segments.slice(0, -1)
  const minimumWords = passage ? 35 : 50
  let words = 0
  let sentences = 0
  for (const segment of candidates) {
    if (/[?？:：]$/.test(segment) || /\p{Script=Han}/u.test(segment)
      || /^(?:\d+[.)]\s*)?(?:read|choose|select|identify|(?:according to|based on) the (?:passage|text|article))\b/i.test(segment)) {
      words = 0
      sentences = 0
      continue
    }
    words += segment.match(/\b[A-Za-z]+(?:['’][A-Za-z]+)*\b/g)?.length ?? 0
    if (/[.!]["'”’)]*$/.test(segment)) sentences++
    if (words >= minimumWords && sentences >= 2) return false
  }
  return true
}

export function isPracticeQuestion(question: ParsedQuestion, origin?: ImportMode): boolean {
  return question.enabled && !question.ignored && !question.answerNeedsReview && !question.optionNeedsReview
    && !needsReadingPassage(question, origin)
}

export function canConfirmQuestionAnswer(question: ParsedQuestion): boolean {
  const answer = normalizeAnswer(question.answer).toUpperCase()
  if (isChoiceQuestion(question)) {
    return hasCompleteChoiceOptions(question.options) && /^[A-H]+$/.test(answer)
      && [...answer].every((label) => question.options.some((option) => option.label.trim().toUpperCase() === label))
  }
  if (question.optionNeedsReview) return false
  if (question.type === 'true_false') return /^(?:√|×|TRUE|FALSE|T|F|对|错|正确|错误)$/.test(answer)
  return Boolean(question.answer.trim())
}

export function hasCompleteChoiceOptions(options: QuestionOption[]): boolean {
  const labels = options.map((option) => option.label.trim().toUpperCase())
  return labels.length >= 2 && new Set(labels).size === labels.length
    && labels.every((label, index) => /^[A-H]$/.test(label) && options[index].text.trim())
}

export function canConfirmSuggestedAnswer(question: ParsedQuestion): boolean {
  const answer = question.suggestedAnswer
  if (!(question.answerNeedsReview || question.optionNeedsReview) || !answer || question.answer.trim()) return false
  const proposal = { ...question, options: question.suggestedOptions ?? question.options, answer }
  return isChoiceQuestion(proposal) && canConfirmQuestionAnswer(proposal)
}

// Keep banks and in-progress rounds created with the early grouped type usable.
export function restoreQuestionType<T extends ParsedQuestion>(question: T): T {
  if (String(question.type) !== 'english') return question
  const { english, ...rest } = question as T & { english?: { kind?: string; acceptedAnswers?: string[][] } }
  const kind = english?.kind
  const type = kind === 'cloze' ? 'passage_cloze' : isReadingWritingQuestionType(kind) ? kind : question.options.length >= 2 ? 'reading' : 'writing'
  const sourceType = 'sourceType' in rest && String(rest.sourceType) === 'english' ? { sourceType: type } : {}
  return { ...rest, ...sourceType, type, blankAnswers: english?.acceptedAnswers ?? question.blankAnswers } as T
}

export function restorePracticeTypes(types: QuestionType[]): QuestionType[] {
  return [...new Set(types.flatMap((type) => String(type) === 'english' ? READING_WRITING_QUESTION_TYPES : [type]))]
}
