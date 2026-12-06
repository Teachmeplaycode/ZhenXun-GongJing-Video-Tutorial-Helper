import { MATH_QUESTION_TYPES, type MathQuestionType, type MathResponse, type QuestionType } from '../../types'
import { studyMathParts } from './mathText'

export function isMathQuestionType(type: QuestionType): type is MathQuestionType {
  return MATH_QUESTION_TYPES.some((candidate) => candidate === type)
}

export function isMathImage(value: string): boolean {
  return /^data:image\/(?:png|jpeg|webp);base64,[a-z\d+/]/i.test(value)
}

// The old result input accepted bare TeX. Preserve the source while marking
// formulas as editor nodes; surrounding prose and existing delimiters stay intact.
function markLegacyFormulas(value: string): string {
  return studyMathParts(value).map(part => {
    const bareFormula = part.type === 'math' && part.source === part.text
      && /\\[a-zA-Z]+|[=^_≤≥≠≈×÷⁰¹²³⁴⁵⁶⁷⁸⁹]/u.test(part.text)
    return bareFormula ? '\\(' + part.text + '\\)' : part.source
  }).join('')
}

export function mathResponse(value?: string | string[], type: MathQuestionType = 'proof'): MathResponse {
  const slots = Array.isArray(value) ? value : [value]
  const legacyResult = slots[0] ?? ''
  const result = legacyResult && type !== 'drawing' ? markLegacyFormulas(legacyResult) : legacyResult
  const working = slots[1] ?? ''
  const image = slots[2] ?? ''
  // Keep the saved attachment at index 2. Old calculation drafts kept the conclusion
  // separately; old proof drafts sometimes kept the beginning of the proof there.
  const paragraphs = type === 'calculation' ? [working, result] : [result, working]
  return ['', paragraphs.filter(Boolean).join('\n'), image]
}

export function hasMathAnswer(type: MathQuestionType, value?: string | string[]): boolean {
  const [, working, image] = mathResponse(value, type)
  return isMathImage(image) || (type !== 'drawing' && Boolean(working.trim()))
}
