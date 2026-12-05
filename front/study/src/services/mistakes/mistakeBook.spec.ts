import { describe, expect, it } from 'vitest'
import type { GradedQuestion, GradeStatus, KnowledgePoint } from '../../types'
import { applyResults } from './mistakeBook'
import { ratingsFromRound } from '../knowledge/roundMemory'

function result(id: string, status: GradeStatus, score: number, knowledgeIds: string[] = [], hintsUsed?: number): GradedQuestion {
  return { question: { id, type: 'choice', stem: id, options: [], answer: 'A', raw: '', confidence: 1, warnings: [], enabled: true, sourceType: 'choice', knowledgeIds },
    userAnswer: 'B', expectedAnswer: 'A', score, status, detail: '', hintsUsed }
}

describe('mistake book', () => {
  it('adds wrong answers, keeps notes, and resolves after two correct answers in a row', () => {
    const first = applyResults([], [result('q1', 'wrong', 0), result('q2', 'correct', 1), result('q3', 'review', 0)], 's', 1)
    expect(first.added).toBe(1)
    expect(first.changed.map((entry) => entry.questionId)).toEqual(['q1'])
    const noted = [{ ...first.changed[0], note: '把训练集和验证集记反了', reason: 'memory' as const }]

    const second = applyResults(noted, [result('q1', 'correct', 1)], 's', 2)
    expect(second.changed[0].correctStreak).toBe(1)
    expect(second.changed[0].resolved).toBe(false)

    const third = applyResults(second.changed, [result('q1', 'correct', 1)], 's', 3)
    expect(third.resolved).toBe(1)
    expect(third.changed[0]).toMatchObject({ resolved: true, resolvedAt: 3, note: '把训练集和验证集记反了', reason: 'memory' })

    const relapse = applyResults(third.changed, [result('q1', 'partial', 0.5)], 's', 4)
    expect(relapse.added).toBe(1)
    expect(relapse.changed[0]).toMatchObject({ resolved: false, wrongCount: 2, correctStreak: 0, firstWrongAt: 1 })
  })
})

describe('round memory', () => {
  const points = ['k1', 'k2', 'k3', 'k4'].map((id) => ({ id } as KnowledgePoint))

  it('rates each knowledge point from its questions in the round', () => {
    const ratings = ratingsFromRound([
      result('a', 'correct', 1, ['k1']),
      result('b', 'correct', 1, ['k2']), result('c', 'partial', 0.5, ['k2']),
      result('d', 'wrong', 0, ['k3']),
      result('e', 'correct', 0.85, ['k4'], 1),
      result('f', 'review', 0, ['k1', 'unknown']),
    ], points)
    expect(ratings).toEqual({ k1: 'good', k2: 'hard', k3: 'again', k4: 'hard' })
  })
})
