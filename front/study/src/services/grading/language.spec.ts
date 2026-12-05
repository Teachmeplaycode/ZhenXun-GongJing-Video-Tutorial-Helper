import { describe, expect, it } from 'vitest'
import type { QuizQuestion } from '../../types'
import { languageAnswerGroups, gradeLanguageQuestion, isLanguageObjective } from './language'

const question: QuizQuestion = {
  id: 'q_language',
  type: 'vocabulary',
  sourceType: 'vocabulary',
  stem: 'Write an expression in English.',
  answer: '',
  options: [],
  raw: '',
  warnings: [],
  confidence: 1,
  enabled: true,
}

describe('gradeLanguageQuestion', () => {
  it('preserves word boundaries and apostrophes while matching typography variants', () => {
    const vocabulary: QuizQuestion = {
      ...question, blankAnswers: [['now here', "don't stop"]],
    }
    expect(gradeLanguageQuestion(vocabulary, 'ＮＯＷ   ＨＥＲＥ').status).toBe('correct')
    expect(gradeLanguageQuestion(vocabulary, 'don’t stop').status).toBe('correct')
    expect(gradeLanguageQuestion(vocabulary, 'nowhere').status).toBe('wrong')
    expect(gradeLanguageQuestion(vocabulary, 'dont stop').status).toBe('wrong')
  })

  it('scores accepted alternatives per cloze position and preserves partial results', () => {
    const cloze: QuizQuestion = {
      ...question, type: 'passage_cloze', blankAnswers: [['find out', 'discover'], ['ran out of'], ['left']],
    }
    const partial = gradeLanguageQuestion(cloze, ['discover', 'left', 'ran out of'])
    expect(partial).toMatchObject({ status: 'partial', score: 1 / 3 })
    expect(gradeLanguageQuestion(cloze, ['find out', 'ran out of', 'left']).status).toBe('correct')
    expect(gradeLanguageQuestion(cloze, []).status).toBe('wrong')
  })

  it('uses a standalone reference when structured answers are absent and reviews incomplete keys', () => {
    const vocabulary: QuizQuestion = { ...question, answer: 'data science' }
    expect(languageAnswerGroups(vocabulary)).toEqual([['data science']])
    expect(gradeLanguageQuestion(vocabulary, 'data science').status).toBe('correct')
    const missing: QuizQuestion = {
      ...question, type: 'passage_cloze', blankAnswers: [['was'], []],
    }
    expect(isLanguageObjective(missing)).toBe(false)
    expect(gradeLanguageQuestion(missing, ['was', 'had']).status).toBe('review')
    expect(gradeLanguageQuestion({ ...vocabulary, answerSource: 'ai' }, 'data science').status).toBe('review')
  })

  it('requires a structured reference for every position when explicit blanks exist', () => {
    const cloze: QuizQuestion = {
      ...question, stem: 'I ____ tired after I ____ home.', answer: 'was; arrived', type: 'passage_cloze',
    }
    expect(gradeLanguageQuestion(cloze, 'was; arrived').status).toBe('review')
    expect(isLanguageObjective({ ...cloze, blankAnswers: [['was']] })).toBe(false)
    expect(gradeLanguageQuestion({ ...cloze, blankAnswers: [['was'], ['arrived']] }, ['was', 'arrived']).status).toBe('correct')
  })

  it('routes open reading, writing and unlisted translations to self assessment', () => {
    const translation: QuizQuestion = {
      ...question, answer: 'The talks ended.', type: 'translation', blankAnswers: [['The talks ended.', 'Negotiations ended.']],
    }
    expect(gradeLanguageQuestion(translation, 'Negotiations ended').status).toBe('correct')
    expect(gradeLanguageQuestion(translation, 'The discussions came to an end.').status).toBe('review')
    expect(isLanguageObjective(translation)).toBe(false)
    const writing: QuizQuestion = { ...question, answer: 'Dear Alex,', type: 'writing' }
    expect(gradeLanguageQuestion(writing, 'Dear Alex,').status).toBe('review')
    expect(isLanguageObjective(writing)).toBe(false)
    const reading: QuizQuestion = { ...question, answer: '第二段提供了例子。', type: 'reading' }
    expect(gradeLanguageQuestion(reading, '请看第二段。')).toMatchObject({ status: 'review', expectedAnswer: reading.answer })
  })
})
