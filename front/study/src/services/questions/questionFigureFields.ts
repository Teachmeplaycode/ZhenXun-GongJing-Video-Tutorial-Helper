import type { ParsedQuestion } from '../../types'

export const questionFigureFields = ['figureAssetIds', 'explanationFigureAssetIds'] as const

export function questionFigureIds(question: ParsedQuestion) {
  return questionFigureFields.flatMap((field) => question[field] ?? [])
}
