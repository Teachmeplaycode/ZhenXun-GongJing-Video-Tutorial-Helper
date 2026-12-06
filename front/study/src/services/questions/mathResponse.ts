import { MATH_QUESTION_TYPES, type MathQuestionType, type MathResponse, type QuestionType } from '../../types'

export function isMathQuestionType(type: QuestionType): type is MathQuestionType {
  return MATH_QUESTION_TYPES.some((candidate) => candidate === type)
}

export function isMathImage(value: string): boolean {
  return /^data:image\/(?:png|jpeg|webp);base64,[a-z\d+/]/i.test(value)
}

export function mathResponse(value?: string | string[], type?: MathQuestionType): MathResponse {
  const slots = Array.isArray(value) ? value : [value]
  const result = slots[0] ?? ''
  const working = slots[1] ?? ''
  const image = slots[2] ?? ''
  // Older proof drafts sometimes kept their text in the calculation-result slot.
  if (type === 'proof' && result) return ['', [result, working].filter(Boolean).join('\n'), image]
  return [result, working, image]
}

export function hasMathAnswer(type: MathQuestionType, value?: string | string[]): boolean {
  const [result, working, image] = mathResponse(value)
  return isMathImage(image) || (type !== 'drawing' && Boolean(result.trim() || working.trim()))
}
