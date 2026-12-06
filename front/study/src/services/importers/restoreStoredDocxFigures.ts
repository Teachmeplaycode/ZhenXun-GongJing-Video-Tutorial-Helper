import type { StudySet } from '../../types'
import { getStoredStudySet, listStudyAssets, updateDocxFigureLayout } from '../db/indexedDb'
import { questionFigureFields, questionFigureIds } from '../questions/questionFigureFields'
import { reconcileDocxFigureQuestions } from './docxFigureRecovery'
import { prepareQuestionFigureAssets } from './figureAssets'
import { importStudyFile } from './fileImporter'
import { buildQuestionsFromImport } from './importedQuestions'

export async function restoreStoredDocxFigures(set: StudySet) {
  const latest = await getStoredStudySet(set.id)
  if (!latest || latest.docxFigureRecovery) return latest
  const previous = await listStudyAssets(set.id)
  const source = previous.find(({ id }) => id === latest.sourceAssetId)
  if (!source) return

  const file = new File([source.blob], latest.sourceFile, { type: source.mimeType })
  const imported = await importStudyFile(file)
  if (!imported.figureAssets?.length) return
  const { assets, byId } = await prepareQuestionFigureAssets(latest, imported, previous)
  const recovered = buildQuestionsFromImport(imported).map((question) => {
    for (const field of questionFigureFields) {
      if (question[field]?.length) question[field] = question[field].map((id) => byId.get(id) ?? id)
    }
    return question
  })
  return updateDocxFigureLayout(set.id, (bank) => {
    const previousIds = new Set(bank.questions.map(({ id }) => id))
    bank.questions = reconcileDocxFigureQuestions(bank.questions, recovered)
    bank.docxFigureRecovery = { addedQuestionIds: bank.questions.filter(({ id }) => !previousIds.has(id)).map(({ id }) => id) }
    const assigned = new Set(bank.questions.flatMap(questionFigureIds))
    const originalIds = new Set([...(bank.unassignedFigureAssetIds ?? []), ...byId.values()])
    const unassigned = [...originalIds].filter((id) => !assigned.has(id))
    bank.unassignedFigureAssetIds = unassigned
    const warnings = bank.importWarnings?.filter((warning) => !/暂未定位|无法可靠定位到题目|原图需要在核对题目中手动关联|图片未自动关联题目/.test(warning)) ?? []
    if (unassigned.length) warnings.push(`${unassigned.length} 张 Word 原图无法可靠定位到题目，已随原文件保存。`)
    bank.importWarnings = warnings.length ? warnings : undefined
  }, assets)
}
