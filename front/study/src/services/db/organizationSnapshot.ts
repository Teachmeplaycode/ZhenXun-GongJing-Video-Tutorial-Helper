import type { StudySet } from '../../types'

/** Adopt background additions without replacing edits in an open question bank. */
export function applyOrganizationSnapshot(current: StudySet, stored: StudySet) {
  if (!current.questions.length) {
    current.questions = stored.questions
    current.unassignedFigureAssetIds = stored.unassignedFigureAssetIds
    current.typeReview = stored.typeReview
    return
  }
  const byId = new Map(stored.questions.map((question) => [question.id, question]))
  const assigned = new Set(current.questions.flatMap((question) => question.figureAssetIds ?? []))
  for (const question of current.questions) {
    const saved = byId.get(question.id)
    if (!saved || question.type !== saved.type || question.stem !== saved.stem || question.ignored) continue
    const figures = (saved.figureAssetIds ?? []).filter((id) => !assigned.has(id))
    if (figures.length) {
      question.figureAssetIds = [...(question.figureAssetIds ?? []), ...figures]
      for (const id of figures) assigned.add(id)
    }
    if ((question.answerNeedsReview || question.optionNeedsReview) && !question.answer.trim() &&
      !question.suggestedAnswer && saved.suggestedAnswer && JSON.stringify(question.options) === JSON.stringify(saved.options)) {
      question.suggestedAnswer = saved.suggestedAnswer
      question.suggestedOptions = saved.suggestedOptions
      question.answerRepairNote = saved.answerRepairNote
    }
  }
  const unassigned = new Set([...(current.unassignedFigureAssetIds ?? []), ...(stored.unassignedFigureAssetIds ?? [])])
  current.unassignedFigureAssetIds = [...unassigned].filter((id) => !assigned.has(id))
}
