import { describe, expect, it } from 'vitest'
import type { ParsedQuestion, StudySet } from '../../types'
import { applyOrganizationSnapshot } from './organizationSnapshot'

function question(id: string, stem = '题干示例'): ParsedQuestion {
  return {
    id, type: 'choice', stem, raw: stem, enabled: true, warnings: [],
    options: [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }],
    answer: '', answerNeedsReview: true, confidence: 0.85,
  }
}

function bank(questions: ParsedQuestion[]): StudySet {
  return { id: 'bank', title: '题库', sourceFile: 'bank.docx', questions, createdAt: 1, updatedAt: 1 }
}

describe('applying a completed background snapshot', () => {
  it('populates an empty bank still open in another tab', () => {
    const current = bank([])
    const stored = { ...bank([question('a')]), unassignedFigureAssetIds: ['unassigned'] }
    applyOrganizationSnapshot(current, stored)
    expect(current.questions.map(({ id }) => id)).toEqual(['a'])
    expect(current.unassignedFigureAssetIds).toEqual(['unassigned'])
  })

  it('preserves edits while syncing proposals and figures by the original question ID', () => {
    const current = bank([question('a'), question('b', '用户改过的题干'), { ...question('c'), answer: 'A' }])
    current.questions[0].figureAssetIds = ['assigned']
    current.unassignedFigureAssetIds = ['new-figure']
    const stored = bank([
      { ...question('a'), suggestedAnswer: 'B', figureAssetIds: ['assigned', 'new-figure'] },
      { ...question('b'), suggestedAnswer: 'B' },
      { ...question('c'), suggestedAnswer: 'B' },
    ])
    applyOrganizationSnapshot(current, stored)
    expect(current.questions[0]).toMatchObject({ suggestedAnswer: 'B', figureAssetIds: ['assigned', 'new-figure'] })
    expect(current.questions[1]).toMatchObject({ stem: '用户改过的题干', answer: '' })
    expect(current.questions[1].suggestedAnswer).toBeUndefined()
    expect(current.questions[2].answer).toBe('A')
    expect(current.questions[2].suggestedAnswer).toBeUndefined()
    expect(current.unassignedFigureAssetIds).toEqual([])
  })

  it('fills missing explanations only when the same options and standard answer still apply', () => {
    const known = (id: string) => ({ ...question(id), answer: 'B', answerNeedsReview: false })
    const current = bank([
      known('same'),
      { ...known('edited'), explanation: '教师补充的内容' },
      { ...known('changed-key'), answer: 'A' },
      { ...known('changed-choice'), options: [{ label: 'A', text: '乙' }, { label: 'B', text: '甲' }] },
      { ...known('changed-passage'), passage: '新的阅读原文。' },
    ])
    const stored = bank(current.questions.map(({ id }) => ({
      ...known(id), explanation: '乙对应题意。', explanationSource: 'ai',
    })))
    applyOrganizationSnapshot(current, stored)
    expect(current.questions.map(({ explanation }) => explanation)).toEqual([
      '乙对应题意。', '教师补充的内容', undefined, undefined, undefined,
    ])
    expect(current.questions[0].explanationSource).toBe('ai')
  })
})
