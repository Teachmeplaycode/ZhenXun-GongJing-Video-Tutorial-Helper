import { describe, expect, it } from 'vitest'
import type { ParsedQuestion } from '../../types'
import { parseAnnotatedQuestions } from '../parser/annotatedQuestions'
import { reconcileDocxChoiceQuestions, restoreDocxChoiceQuestion } from './docxChoiceRecovery'

const stem = '分时系统需要使用下面哪些成分?'
const optionLines = [
  '(1)多道程序设计技术    (2)作业说明书',
  '(3)终端命令解释程序    (4)中断处理',
  '(5)优先级调度          (6)系统调用',
]
const rawAnswer = '(1)、(3)、(4)、(6)'
const importWarning = `选择项不完整或重复：本地读到的答案为「${rawAnswer}」。请对照原文核对。`
const original = ['一．选择题', `20．${stem}`, ...optionLines, `答： ${rawAnswer}`].join('\n')

function choices(): [ParsedQuestion, ParsedQuestion] {
  const [source] = parseAnnotatedQuestions(original)
  return [{
    ...source,
    id: 'saved-choice',
    stem: [stem, ...optionLines].join('\n'),
    options: [],
    answer: '',
    answerSource: 'missing',
    answerNeedsReview: true,
    optionNeedsReview: true,
    suggestedAnswer: 'BCD',
    suggestedOptions: [{ label: 'B', text: '旧建议' }],
    answerRepairNote: '旧候选',
    explanation: '我保存的解析',
    figureAssetIds: ['stem-image'],
    explanationFigureAssetIds: ['solution-image'],
    warnings: [importWarning, '另一个需要保留的提示'],
    enabled: false,
    ignored: true,
  }, source]
}

describe('recovering old Word choices from the original', () => {
  it('repairs the saved six-option choice without replacing the card, edits, or figures', () => {
    const [saved, source] = choices()
    expect(source.answer).toBe('ACDF')
    expect(source.options.map(({ label }) => label)).toEqual(['A', 'B', 'C', 'D', 'E', 'F'])
    const [restored] = reconcileDocxChoiceQuestions([saved], [source])
    expect(restored).toEqual({
      ...saved,
      stem,
      options: source.options,
      answer: 'ACDF',
      answerSource: 'source',
      answerNeedsReview: undefined,
      optionNeedsReview: undefined,
      suggestedAnswer: undefined,
      suggestedOptions: undefined,
      answerRepairNote: undefined,
      warnings: ['另一个需要保留的提示'],
    })
    expect(saved.options).toHaveLength(0)
    expect(restoreDocxChoiceQuestion(restored, source)).toBe(restored)
    expect(restoreDocxChoiceQuestion(saved, restored)).toEqual(restored)
  })

  it('repairs a local-only legacy import with a source key still encoded as numbers', () => {
    const [saved, source] = choices()
    const localOnly: ParsedQuestion = {
      ...saved,
      answer: rawAnswer,
      answerSource: 'source',
      optionNeedsReview: undefined,
      answerNeedsReview: undefined,
      warnings: [],
      enabled: true,
      ignored: false,
    }
    expect(restoreDocxChoiceQuestion(localOnly, source)).toMatchObject({ stem, answer: 'ACDF', enabled: true, ignored: false })
  })

  it('keeps actual edits, ambiguous rows, and mismatched source blocks as they are', () => {
    const [saved, source] = choices()
    const edited: ParsedQuestion[] = [
      { ...saved, stem: '我补充了自己的题干' },
      { ...saved, options: [{ label: 'A', text: '我填的选项' }] },
      { ...saved, answer: 'B' },
      { ...saved, warnings: ['不确定是原文导致的问题'] },
    ]
    for (const question of edited) expect(restoreDocxChoiceQuestion(question, source)).toBe(question)
    expect(reconcileDocxChoiceQuestions(edited, [source])).toBe(edited)
    expect(reconcileDocxChoiceQuestions([saved], [{ ...source, raw: source.raw.replace('中断处理', '上下文切换') }])[0]).toBe(saved)
    expect(reconcileDocxChoiceQuestions([saved, { ...saved, id: 'duplicate' }], [source])[0]).toBe(saved)
    expect(reconcileDocxChoiceQuestions([saved], [source, { ...source, id: 'duplicate' }])[0]).toBe(saved)
  })
})
