import type { ParsedQuestion } from '../../types'
import { annotatedAnswerMarker } from '../parser/annotatedQuestions'
import { canConfirmQuestionAnswer } from '../questions/questionTypes'

const numberedQuestion = /^\s*(?:#{1,6}\s*)?\d+\s*(?:[.．:：](?!\d)|[、)）])\s*/
const foldRaw = (text: string) => text.normalize('NFKC').replace(/\s+/g, '')
const normalizeLineEndings = (text: string) => text.replace(/\r\n?/g, '\n')
const incompleteOptionsWarning = (answer: string) =>
  `选择项不完整或重复：本地读到的答案为「${answer.slice(0, 60)}」。请对照原文核对。`

function recoverableSource(source: ParsedQuestion) {
  if (source.type !== 'choice' || source.answerSource !== 'source' || source.answerNeedsReview || source.optionNeedsReview
    || source.passage?.trim() || !canConfirmQuestionAnswer(source)) return
  const lines = normalizeLineEndings(source.raw).split('\n')
  const markerIndex = lines.findIndex((line) => annotatedAnswerMarker.test(line))
  if (markerIndex <= 0) return
  const numericAnswer = [
    lines[markerIndex].match(annotatedAnswerMarker)?.[1] ?? '',
    ...lines.slice(markerIndex + 1),
  ].join('\n').trim()
  const foldedAnswer = foldRaw(numericAnswer)
  if (!/^\([1-8]\)(?:[、,;]*\([1-8]\))*$/.test(foldedAnswer)) return
  const parsedLabels = [...foldedAnswer.matchAll(/\(([1-8])\)/g)]
    .map((match) => source.options[Number(match[1]) - 1]?.label)
  if (parsedLabels.some((label) => !label) || parsedLabels.join('') !== source.answer) return

  const stemLines = lines.slice(0, markerIndex).filter((line) => line.trim())
  // Old Word parsing kept every option line in the editable stem.
  const priorStem = [stemLines[0]?.replace(numberedQuestion, '').trim(), ...stemLines.slice(1)].join('\n').trim()
  if (!stemLines.some((line) => /^\s*[（(]1[）)]/.test(line)) || !priorStem || priorStem === source.stem) return
  return { numericAnswer, priorStem }
}

/** Replay a verified Word repair onto an older copy of an otherwise unedited choice. */
export function restoreDocxChoiceQuestion(current: ParsedQuestion, source: ParsedQuestion): ParsedQuestion {
  if (current.type !== 'choice' || current.options.length || current.passage?.trim() ||
    foldRaw(current.raw) !== foldRaw(source.raw)) return current
  const original = recoverableSource(source)
  if (!original || normalizeLineEndings(current.stem).trim() !== original.priorStem) return current

  const oldWarning = incompleteOptionsWarning(original.numericAnswer)
  const retainedNumericAnswer = current.answerSource === 'source' && foldRaw(current.answer) === foldRaw(original.numericAnswer)
  const markedByIntake = current.answerSource === 'missing' && !current.answer.trim() &&
    current.answerNeedsReview && current.optionNeedsReview && current.warnings.includes(oldWarning)
  if (!retainedNumericAnswer && !markedByIntake) return current

  return {
    ...current,
    stem: source.stem,
    options: source.options.map((option) => ({ ...option })),
    answer: source.answer,
    answerSource: 'source',
    answerNeedsReview: undefined,
    optionNeedsReview: undefined,
    suggestedAnswer: undefined,
    suggestedOptions: undefined,
    answerRepairNote: undefined,
    warnings: current.warnings.filter((warning) => warning !== oldWarning),
  }
}

function indexUnambiguousRaw(questions: ParsedQuestion[]) {
  const indexed = new Map<string, ParsedQuestion | null>()
  for (const question of questions) {
    const key = foldRaw(question.raw)
    if (key) indexed.set(key, indexed.has(key) ? null : question)
  }
  return indexed
}

/** Apply only unambiguous, source-backed repairs to previously saved choices. */
export function reconcileDocxChoiceQuestions(existing: ParsedQuestion[], recovered: ParsedQuestion[]): ParsedQuestion[] {
  const indexedExisting = indexUnambiguousRaw(existing)
  const indexedSource = indexUnambiguousRaw(recovered)
  const repaired = existing.map((question) => {
    const key = foldRaw(question.raw)
    const source = indexedSource.get(key)
    return indexedExisting.get(key) === question && source ? restoreDocxChoiceQuestion(question, source) : question
  })
  return repaired.some((question, index) => question !== existing[index]) ? repaired : existing
}
