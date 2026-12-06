import type { StudySet } from '../../types'
import { getStoredStudySet, listStudyAssets, updateDocxQuestionLayout } from '../db/indexedDb'
import { reconcileDocxChoiceQuestions } from './docxChoiceRecovery'
import { reconcileDocxQuestionSections } from './docxFigureRecovery'
import { importStudyFile } from './fileImporter'
import { buildQuestionsFromImport } from './importedQuestions'

export async function restoreStoredDocxQuestions(set: StudySet) {
  const latest = await getStoredStudySet(set.id)
  if (!latest || (latest.docxSectionsRecovered && latest.docxChoicesRecovered)) return latest
  if (!latest.sourceAssetId || !/\.docx$/i.test(latest.sourceFile)) return

  const assets = await listStudyAssets(set.id)
  const original = assets.find(({ id }) => id === latest.sourceAssetId)
  if (!original) return

  const file = new File([original.blob], latest.sourceFile, { type: original.mimeType })
  const sourceQuestions = buildQuestionsFromImport(await importStudyFile(file))
  if (!sourceQuestions.length) return
  return updateDocxQuestionLayout(set.id, original.id, (bank) => {
    if (!bank.docxSectionsRecovered) {
      bank.questions = reconcileDocxQuestionSections(bank.questions, sourceQuestions)
    }
    if (!bank.docxChoicesRecovered) {
      const previous = bank.questions
      bank.questions = reconcileDocxChoiceQuestions(previous, sourceQuestions)
      if (bank.questions.some((question, index) => question !== previous[index] && !question.explanation?.trim())) {
        bank.aiSupplemented = undefined
      }
    }
  })
}
