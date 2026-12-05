import type { ParsedQuestion } from '../../types'

// These Chinese composition exercises were attached by web search to a CET vocabulary import.
// Keep their question IDs and describe the same tasks in English, using the material's topics.
const englishPrompts: Record<string, string> = {
  '37ea100c-15b4-4915-5bcc-850d22252cd4': 'Write an English essay introducing a scenic place in your hometown. Give it a title of your own and organize the description in a clear order. Use specific details and, where appropriate, a simile or personification to show what makes the place worth visiting.',
  '033af107-a915-4150-8d54-40ad9d33a25b': 'Write an English essay titled “The Beauty of …”. Complete the title with a place or a natural phenomenon, such as a park, a sunset, or snowfall. Describe both the scene at rest and how it moves or changes. Use vivid details and appropriate figurative language.',
  '8410da78-7155-4415-ad51-c4f255896818': 'Write an English essay about a beautiful place you have visited. Use the title “A Beautiful Place I Have Visited”. Focus on what attracted you most and describe it with clear sentences and specific details.',
}

export function restoreLegacyWriting<T extends ParsedQuestion>(question: T, sourceFile?: string): T {
  if (question.type !== 'writing' || question.answerLanguage || sourceFile !== '四六级翻译特色词汇.pdf') return question
  const exerciseId = question.reference?.url.match(/^https?:\/\/(?:www\.)?jyeoo\.com\/shiti\/([a-f\d-]+)\/?$/i)?.[1]
  const stem = exerciseId ? englishPrompts[exerciseId] : undefined
  if (!stem) return question
  return {
    ...question,
    stem,
    answerLanguage: 'en',
    answer: '',
    answerSource: 'missing',
    reference: undefined,
    explanation: '按题目要求检查英文描写的内容、组织和语言表达。',
  }
}
