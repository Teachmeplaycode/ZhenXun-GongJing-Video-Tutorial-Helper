import { describe, expect, it } from 'vitest'
import type { ParsedQuestion } from '../../types'
import { reconcileDocxFigureQuestions, reconcileDocxQuestionSections } from './docxFigureRecovery'

function question(id: string, raw: string, extra: Partial<ParsedQuestion> = {}): ParsedQuestion {
  return {
    id, raw, stem: raw.replace(/^\d+\. ?/, ''), type: 'short', options: [],
    answer: '', confidence: 1, warnings: [], enabled: true, ...extra,
  }
}

describe('reconcileDocxFigureQuestions', () => {
  it('merges source figures and repairs a misfiled solution image while preserving saved edits, ordering, and manual figures', () => {
    const savedSecond = question('b', '2. 说明右侧。')
    const savedFirst = question('a', '1. 说明左侧。\n旧答案', {
      stem: '我改过的题干', answer: '我保存的答案', explanation: '我的解释', enabled: false,
      figureAssetIds: ['solution', 'manual'],
    })
    const source = [
      question('source-a', '１．说明左侧。\n解：原答案', {
        figureAssetIds: ['prompt'], explanationFigureAssetIds: ['solution'],
      }),
      question('source-b', '2. 说明右侧。'),
    ]

    expect(reconcileDocxFigureQuestions([savedSecond, savedFirst], source)).toEqual([
      savedSecond,
      { ...savedFirst, figureAssetIds: ['prompt', 'manual'], explanationFigureAssetIds: ['solution'] },
    ])
  })

  it('restores an omitted numbered image prompt in place without inventing an association for an ambiguous duplicate', () => {
    const existing = [
      question('saved-a', '2. 第二题'),
      question('saved-b', '3. 重复题'),
      question('saved-c', '3. 重复题'),
    ]
    const imageOnly = question('from-image', '1', { stem: '第 1 题（题目见原图）', figureAssetIds: ['first-image'] })
    const source = [
      imageOnly,
      question('source-a', '2. 第二题'),
      question('source-b', '3. 重复题', { figureAssetIds: ['ambiguous'] }),
    ]

    expect(reconcileDocxFigureQuestions(existing, source)).toEqual([imageOnly, ...existing])
  })
})

it('restores original section labels independently of the saved quiz type, preserving edits and avoiding ambiguous rows', () => {
  const existing = [
    question('saved-a', '1. 计算数据。', { stem: '我编辑了题干', answer: '保留我的答案' }),
    question('saved-b', '2. 重复题'),
    question('saved-c', '2. 重复题'),
  ]
  const sources = [
    question('source-a', '１．计算数据。', { sourceSection: '应用题', type: 'calculation', answer: '原文答案' }),
    question('source-b', '2. 重复题', { sourceSection: '简答题' }),
  ]
  expect(reconcileDocxQuestionSections(existing, sources)).toEqual([
    { ...existing[0], sourceSection: '应用题' },
    existing[1],
    existing[2],
  ])
  expect(existing[0].sourceSection).toBeUndefined()
})
