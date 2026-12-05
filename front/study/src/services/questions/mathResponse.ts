import { MATH_QUESTION_TYPES, type MathQuestionType, type MathResponse, type QuestionType } from '../../types'

export function isMathQuestionType(type: QuestionType): type is MathQuestionType {
  return MATH_QUESTION_TYPES.some((candidate) => candidate === type)
}

export function isMathImage(value: string): boolean {
  return /^data:image\/(?:png|jpeg|webp);base64,[a-z\d+/]/i.test(value)
}

export function mathResponse(value?: string | string[]): MathResponse {
  if (!Array.isArray(value)) return [value ?? '', '', '']
  return [value[0] ?? '', value[1] ?? '', value[2] ?? '']
}

export function hasMathAnswer(type: MathQuestionType, value?: string | string[]): boolean {
  const [result, working, image] = mathResponse(value)
  return isMathImage(image) || (type !== 'drawing' && Boolean(result.trim() || working.trim()))
}
