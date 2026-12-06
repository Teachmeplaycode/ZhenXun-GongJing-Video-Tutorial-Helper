import type { StudySet } from '../../types'
import { getStoredStudySet, listStudyAssets, updateDocxQuestionSections } from '../db/indexedDb'
import { reconcileDocxQuestionSections } from './docxFigureRecovery'
import { importStudyFile } from './fileImporter'
import { buildQuestionsFromImport } from './importedQuestions'

export async function restoreStoredDocxSections(set: StudySet) {
  const latest = await getStoredStudySet(set.id)
  if (!latest || latest.docxSectionsRecovered) return latest
  if (!latest.sourceAssetId || !/\.docx$/i.test(latest.sourceFile)) return

  const assets = await listStudyAssets(set.id)
  const original = assets.find(({ id }) => id === latest.sourceAssetId)
  if (!original) return

  const file = new File([original.blob], latest.sourceFile, { type: original.mimeType })
  const imported = await importStudyFile(file)
  const sourceQuestions = buildQuestionsFromImport(imported)
  return updateDocxQuestionSections(set.id, original.id, (bank) => {
    bank.questions = reconcileDocxQuestionSections(bank.questions, sourceQuestions)
  })
}
