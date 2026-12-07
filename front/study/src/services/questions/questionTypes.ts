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

/** Deterministically split sequential choice options glued onto a prior option (e.g. "等待时间   D触发时间"). */
export function splitGluedChoiceOptions(options: QuestionOption[]): QuestionOption[] {
  if (!options.length) return options
  const result = options.map((option) => ({ ...option }))
  let changed = true
  while (changed) {
    changed = false
    const existing = new Set(result.map((opt) => opt.label.trim().toUpperCase()).filter(Boolean))
    for (let idx = 0; idx < result.length; idx += 1) {
      const label = result[idx].label.trim().toUpperCase()
      const text = result[idx].text
      if (!/^[A-G]$/.test(label) || !text) continue
      const nextLabel = String.fromCharCode(label.charCodeAt(0) + 1)
      if (existing.has(nextLabel)) continue
      const pattern = new RegExp(
        `(?:(?:\\s{2,}|\\t|\\n)\\s*(?:[（(]?${nextLabel}[)）.．、:：]\\s*|${nextLabel}\\s+|${nextLabel}(?=[\\u4e00-\\u9fff]))|(?<=\\s)[（(]?${nextLabel}[)）.．、:：]\\s*)(?=\\S)`,
      )
      const match = pattern.exec(text)
      if (!match) continue
      const left = text.slice(0, match.index).trim()
      const right = text.slice(match.index + match[0].length).trim()
      if (!left || !right) continue
      result[idx] = { label, text: left }
      result.splice(idx + 1, 0, { label: nextLabel, text: right })
      changed = true
      break
    }
  }
  return result
}

const INLINE_SPACE_BLANK_RE = /(?<=[\u4e00-\u9fff\w，。；：、,.!?;:）)])(?:[ \t]{2,}|\u3000{2,})(?=[\u4e00-\u9fff\w，。；：、,.!?;:（(])/g
const LINE_EDGE_SPACE_BLANK_RE = /(?:(?<=称为)|(?<=为)|(?<=是)|(?<=的)|(?<=采用)|(?<=在)|(?<=有))\s*(?:\n\s*|[ \t]{2,}|\u3000{2,})(?=系统|策略|算法|机制|结构|技术|方式|阶段|步骤|特点|指标|[，。；：、])/g
const EMPTY_PAREN_BLANK_RE = /[（(]\s{1,}[)）]|（\s*）/g

/** Normalize space-gap / empty-parenthesis blanks in a fill-in-the-blank stem to visible ______ markers. */
export function normalizeBlankStem(stem: string): string {
  if (/_{2,}/.test(stem)) return stem
  const withParens = stem.replace(EMPTY_PAREN_BLANK_RE, '______')
  const withSpaces = withParens
    .replace(INLINE_SPACE_BLANK_RE, ' ______ ')
    .replace(LINE_EDGE_SPACE_BLANK_RE, ' ______ ')
  if (!/_{2,}/.test(withSpaces)) return stem
  return withSpaces
    .replace(/[ \t]*______[ \t]*/g, ' ______ ')
    .replace(/\s+([，。；：、,.!?;:])/g, '$1')
    .trim()
}

/** Count visible blank slots in a fill-in-the-blank stem (underscores, empty parens, or multi-space gaps). */
export function countBlankSlots(stem: string): number {
  const explicit = stem.match(/_{2,}/g)?.length ?? 0
  if (explicit > 0) return explicit
  const normalized = normalizeBlankStem(stem)
  return normalized.match(/_{2,}/g)?.length ?? 0
}

/** Split a multi-blank answer string into per-blank alias groups when the count matches the stem's slots. */
export function splitBlankAnswerGroups(answer: string, slotCount: number): string[][] | undefined {
  const trimmed = answer.trim()
  if (!trimmed || slotCount <= 1) return undefined
  const byPunct = trimmed.split(/[、,，;；/\n]+/).map((part) => part.trim()).filter(Boolean)
  if (byPunct.length === slotCount) return byPunct.map((part) => [part])
  const bySpace = trimmed.split(/\s+/).map((part) => part.trim()).filter(Boolean)
  if (bySpace.length === slotCount) return bySpace.map((part) => [part])
  return undefined
}

/** Repair glued choice options and unnormalized blank stems/answers on stored or imported questions. */
export function repairQuestionStructure<T extends ParsedQuestion>(question: T): T {
  let updated: T = question
  if (isChoiceQuestion(updated) && updated.options.length) {
    const fixedOptions = splitGluedChoiceOptions(updated.options)
    if (fixedOptions.length !== updated.options.length) {
      updated = { ...updated, options: fixedOptions }
    }
  }
  if (updated.type === 'blank' && updated.stem) {
    if (!/_{2,}/.test(updated.stem)) {
      const normalizedStem = normalizeBlankStem(updated.stem)
      if (normalizedStem !== updated.stem) {
        updated = { ...updated, stem: normalizedStem }
      }
    }
    const slotCount = countBlankSlots(updated.stem)
    if (slotCount > 1 && updated.answer.trim()) {
      const collapsedSingle = !updated.blankAnswers?.length
        || (updated.blankAnswers.length === 1 && updated.blankAnswers[0].length <= 1)
      if (collapsedSingle) {
        const repairedBlanks = splitBlankAnswerGroups(updated.answer, slotCount)
        if (repairedBlanks) {
          updated = { ...updated, blankAnswers: repairedBlanks }
        }
      }
    }
  }
  return updated
}

export function canConfirmSuggestedAnswer(question: ParsedQuestion): boolean {
  const answer = question.suggestedAnswer
  if (!(question.answerNeedsReview || question.optionNeedsReview) || !answer || question.answer.trim()) return false
  const proposal = { ...question, options: question.suggestedOptions ?? question.options, answer }
  return canConfirmQuestionAnswer(proposal)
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
