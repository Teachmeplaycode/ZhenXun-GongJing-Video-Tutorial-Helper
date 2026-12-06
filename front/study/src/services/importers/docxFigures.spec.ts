import { describe, expect, it } from 'vitest'
import type { ImportedOcrAsset } from '../../types'
import { parseQuestions } from '../parser/questionParser'
import { bindDocxFigures } from './docxFigures'

function assetIds(...ids: string[]): ImportedOcrAsset[] {
  return ids.map((id) => ({ id, mimeType: 'image/png', width: 1, height: 1, dataUrl: 'data:image/png;base64,AA==' }))
}

describe('bindDocxFigures', () => {
  it('keeps two figures in document order and does not attach answer art', () => {
    const questions = parseQuestions('1. 下图里的进程是什么？\nA. 父进程\nB. 子进程\n答案：B\n2. 解释上下文切换。\n答案：保存并恢复状态')
    const html = `
      <ol><li>下图里的进程是什么？<img src="data:,first"></li></ol>
      <p><img src="data:,second"> 答案：B <img src="data:,inline-explanation"></p>
      <p><img src="data:,next-paragraph-explanation"></p>
      <p>2. 解释上下文切换。<img src="data:,last-question"></p>
    `
    const bound = bindDocxFigures(html, assetIds('first', 'second', 'inline-explanation', 'next-paragraph-explanation', 'last-question'), questions)

    expect(bound.questions.map((question) => question.figureAssetIds)).toEqual([['first', 'second'], ['last-question']])
    expect(bound.questions.map((question) => question.answer)).toEqual(['B', '保存并恢复状态'])
    expect(bound.unassignedFigureAssetIds).toEqual(['inline-explanation', 'next-paragraph-explanation'])
  })

  it('retains option figures and keeps a repeated stem in the answer appendix unassigned', () => {
    const questions = parseQuestions('1. 请选择正确的结构示意图。\nA. 栈\nB. 队列\n答案：A')
    const html = `
      <p>1. 请选择正确的结构示意图。</p>
      <p>A. 栈<img src="data:,option-a"></p>
      <p>B. 队列<img src="data:,option-b"></p>
      <h2>参考答案（含解析）</h2>
      <p>1. 请选择正确的结构示意图。<img src="data:,appendix"></p>
    `
    const bound = bindDocxFigures(html, assetIds('option-a', 'option-b', 'appendix'), questions)

    expect(bound.questions[0].figureAssetIds).toEqual(['option-a', 'option-b'])
    expect(bound.unassignedFigureAssetIds).toEqual(['appendix'])
  })

  it('does not guess which of two identical stems owns a figure', () => {
    const questions = parseQuestions('1. 观察下图，求出距离。\n答案：3 米\n2. 观察下图，求出距离。\n答案：5 米')
    const bound = bindDocxFigures('<p>1. 观察下图，求出距离。</p><p><img src="data:,ambiguous"></p>', assetIds('ambiguous'), questions)

    expect(bound.questions.every((question) => !question.figureAssetIds)).toBe(true)
    expect(bound.unassignedFigureAssetIds).toEqual(['ambiguous'])
  })
})
