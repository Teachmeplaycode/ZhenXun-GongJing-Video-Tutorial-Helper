import { describe, expect, it } from 'vitest'
import type { ImportedText, ParsedQuestion } from '../../types'
import { applyDocumentTextEdits } from './documentTextEdits'
import { finishDocumentInspection, reconcileInspectedWord } from './inspectedQuestionBank'

function question(stem: string, fields: Partial<ParsedQuestion> = {}): ParsedQuestion {
  return { id: stem, stem, raw: stem, type: 'short', options: [], answer: '',
    answerSource: 'missing', warnings: [], confidence: 1, enabled: true, ...fields }
}
const document = (questions: ParsedQuestion[]): ImportedText => ({ title: '操作系统', sourceFile: '操作系统.docx', text: '', questions })
const source = document([
  question('什么是线程？', { sourceSection: '简答题', answer: '调度实体', raw: '1．什么是线程？\n答案：调度实体', answerSource: 'source' }),
  question('进程管理由____负责。', { sourceSection: '填空题', type: 'blank', raw: '2．进程管理由____负责。' }),
  question('3.', { sourceSection: '简答题', raw: '3.' }),
])

describe('document inspection', () => {
  it('uses only unique adjacent lines for edits and keeps ambiguous edits out', () => {
    const test = applyDocumentTextEdits('一、简答题\n1.\n\n为什么？\n答：\n参考\n答：\n参考', [
      { before: ['1.', '为什么？'], after: ['1. 为什么？'] },
      { before: ['答：', '参考'], after: ['答：参考'] },
    ])
    expect(test).toEqual({ text: '一、简答题\n1. 为什么？\n答：\n参考\n答：\n参考', unmatched: 1 })
  })

  it('restores an original numbered and answered row while keeping the AI-matched blank in document order', () => {
    const model = document([question('进程管理由____负责。', { id: 'from-model' })])
    expect(reconcileInspectedWord(model, source).questions).toMatchObject([
      { stem: '什么是线程？', answer: '调度实体', sourceSection: '简答题' },
      { id: 'from-model', type: 'blank', sourceSection: '填空题' },
    ])
  })

  it('keeps merged and rewritten model boundaries without re-inserting local split rows', () => {
    const model = document([question('结合管理与调度，解释线程的作用。')])
    expect(reconcileInspectedWord(model, source).questions).toEqual(model.questions)
  })

  it('keeps a model merge with an unchanged first stem, including the second part and its figure', () => {
    const first = source.questions![0]
    const second = question('请画出线程状态转换图。', { raw: '2. 请画出线程状态转换图。\n答案：见图',
      sourceSection: '简答题', answerSource: 'source', answer: '见图', figureAssetIds: ['diagram'] })
    const combined = question(first.stem, { passage: second.stem, answer: '线程是调度实体，状态转换如图。' })
    const result = reconcileInspectedWord(document([combined]), document([first, second]))
    expect(result.questions).toHaveLength(1)
    expect(result.questions?.[0]).toMatchObject({ stem: first.stem, passage: second.stem,
      answer: combined.answer, figureAssetIds: ['diagram'] })
  })

  it('only retains a bare question number when its question image exists', async () => {
    const picture = { id: 'fig', mimeType: 'image/png', width: 12, height: 6, dataUrl: 'data:image/png;base64,AA==' }
    const input = { ...document([question('1.'), question('第 2 题（题目见原图）', { explanationFigureAssetIds: ['fig'] }),
      question('3.', { figureAssetIds: ['fig'] }), question('计算 2 + 3。')]), figureAssets: [picture] }
    const result = await finishDocumentInspection(input, new File(['material'], 'ok.txt'), new AbortController().signal)
    expect(result.questions?.map(({ stem }) => stem)).toEqual(['题目见原图', '计算 2 + 3。'])
    expect(result.questions?.[0].figureAssetIds).toEqual(['fig'])
  })
})
