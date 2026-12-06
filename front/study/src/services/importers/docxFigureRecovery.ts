import type { ParsedQuestion } from '../../types'
import { questionFigureFields, questionFigureIds } from '../questions/questionFigureFields'

function normalizedAnchor(text: string) {
  return text.normalize('NFKC').replace(/^\s*#{1,6}\s*/, '').replace(/\s+/g, '')
}

const rawAnchor = (question: ParsedQuestion) => normalizedAnchor(question.raw.trim().split('\n')[0] ?? '')
const stemAnchor = (question: ParsedQuestion) => normalizedAnchor(question.stem)
const typedStemAnchor = (question: ParsedQuestion) => {
  const stem = stemAnchor(question)
  return stem ? `${question.type}:${stem}` : ''
}

function indexBy(questions: ParsedQuestion[], keyOf: (question: ParsedQuestion) => string) {
  const index = new Map<string, number[]>()
  questions.forEach((question, position) => {
    const key = keyOf(question)
    if (key) index.set(key, [...(index.get(key) ?? []), position])
  })
  return index
}

function withRecoveredFigures(question: ParsedQuestion, recovered: ParsedQuestion) {
  let changed: ParsedQuestion | undefined
  for (const field of questionFigureFields) {
    const opposite = field === 'figureAssetIds' ? 'explanationFigureAssetIds' : 'figureAssetIds'
    const existing = question[field] ?? []
    const expected = recovered[field] ?? []
    const misplaced = new Set((recovered[opposite] ?? []).filter((id) => !expected.includes(id)))
    const figures = [...new Set([...expected, ...existing.filter((id) => !misplaced.has(id))])]
    if (figures.length !== existing.length || figures.some((id, index) => id !== existing[index])) {
      changed ??= { ...question }
      changed[field] = figures.length ? figures : undefined
    }
  }
  return changed ?? question
}

function matchingDocxRows(existing: ParsedQuestion[], recovered: ParsedQuestion[]) {
  const pairs = new Map<number, number>()
  const pairedOld = new Set<number>()
  const existingRaw = indexBy(existing, rawAnchor)
  const existingStem = indexBy(existing, stemAnchor)
  const keys = [
    [existingRaw, indexBy(recovered, rawAnchor)],
    [indexBy(existing, typedStemAnchor), indexBy(recovered, typedStemAnchor)],
  ]
  for (const [oldIndex, recoveredIndex] of keys) {
    for (const [key, oldIndices] of oldIndex) {
      const newIndices = recoveredIndex.get(key)
      if (oldIndices.length !== 1 || newIndices?.length !== 1) continue
      if (pairedOld.has(oldIndices[0]) || pairs.has(newIndices[0])) continue
      pairs.set(newIndices[0], oldIndices[0])
      pairedOld.add(oldIndices[0])
    }
  }
  return { pairs, existingRaw, existingStem }
}


/** Carry the original section to exact, unique matches without changing saved quiz fields. */
export function reconcileDocxQuestionSections(existing: ParsedQuestion[], recovered: ParsedQuestion[]): ParsedQuestion[] {
  const { pairs } = matchingDocxRows(existing, recovered)
  const sectionsByIndex = new Map([...pairs].map(([newIndex, oldIndex]) => [oldIndex, recovered[newIndex].sourceSection]))
  return existing.map((question, index) => {
    const sourceSection = sectionsByIndex.get(index)
    return sourceSection && !question.sourceSection ? { ...question, sourceSection } : question
  })
}

/** Recover Word figures without changing saved answers, edits, question IDs, or bank order. */
export function reconcileDocxFigureQuestions(existing: ParsedQuestion[], recovered: ParsedQuestion[]): ParsedQuestion[] {
  const { pairs, existingRaw, existingStem } = matchingDocxRows(existing, recovered)
  if (!pairs.size) return existing

  const before = new Map<number, ParsedQuestion[]>()
  const after = new Map<number, ParsedQuestion[]>()
  const updates = new Map<number, ParsedQuestion>()
  const firstMatch = pairs.get(Math.min(...pairs.keys()))!
  let previousMatch: number | undefined
  const existingIds = new Set(existing.map(({ id }) => id))
  recovered.forEach((question, index) => {
    const oldIndex = pairs.get(index)
    if (oldIndex !== undefined) {
      previousMatch = oldIndex
      const update = withRecoveredFigures(existing[oldIndex], question)
      if (update !== existing[oldIndex]) updates.set(oldIndex, update)
      return
    }
    const raw = rawAnchor(question)
    const numbered = /^(?:\d{1,4}(?:[.、):：]|$)|第\d{1,4}题)/.test(raw)
    if (!numbered || !questionFigureIds(question).length || existingIds.has(question.id)
      || existingRaw.has(raw) || existingStem.has(stemAnchor(question))) return
    const insertions = previousMatch === undefined ? before : after
    const slot = previousMatch ?? firstMatch
    insertions.set(slot, [...(insertions.get(slot) ?? []), question])
  })

  if (!before.size && !after.size && !updates.size) return existing
  return existing.flatMap((question, index) => [
    ...(before.get(index) ?? []),
    updates.get(index) ?? question,
    ...(after.get(index) ?? []),
  ])
}
