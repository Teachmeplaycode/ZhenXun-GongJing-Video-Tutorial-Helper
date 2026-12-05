import { describe, expect, it } from 'vitest'
import { READING_WRITING_QUESTION_TYPES, type QuestionType, type QuizQuestion } from '../../types'
import { restorePracticeTypes, restoreQuestionType } from './questionTypes'

describe('saved question types', () => {
  it('restores an old cloze question and its configured alternatives without changing the ID', () => {
    const legacy = {
      id: 'saved-question',
      type: 'english',
      sourceType: 'english',
      english: { kind: 'cloze', acceptedAnswers: [['after', 'following']] },
      options: [],
    } as unknown as QuizQuestion

    const restored = restoreQuestionType(legacy)
    expect(restored).toEqual({
      id: 'saved-question', type: 'passage_cloze', sourceType: 'passage_cloze', options: [], blankAnswers: [['after', 'following']],
    })
    expect(restorePracticeTypes(['choice', 'english', 'reading'] as QuestionType[])).toEqual(['choice', ...READING_WRITING_QUESTION_TYPES])
  })
})
