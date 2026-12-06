import { MATH_QUESTION_TYPES, QUESTION_TYPES } from '../types'
import { QUESTION_TYPE_LABELS } from '../services/questions/visualQuestion'

export const questionTypeOptions = QUESTION_TYPES.map((value) => ({ value, label: QUESTION_TYPE_LABELS[value] }))
export const imageQuestionTypeOptions = [
  { value: 'short' as const, label: '图片题' },
  ...MATH_QUESTION_TYPES.map((value) => ({ value, label: QUESTION_TYPE_LABELS[value] })),
]
export const answerLanguageOptions = [
  { value: '', label: '自动判断' }, { value: 'en', label: '英文' }, { value: 'zh', label: '中文' },
] as const
export const codeLanguageOptions = [{ value: 'python', label: 'Python 3.12' }, { value: 'cpp', label: 'C++20' }] as const
