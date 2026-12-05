import type { GradedQuestion, ParsedQuestion, QuizQuestion } from '../../types'

type LanguageAnswerKey = Pick<ParsedQuestion, 'type' | 'answer' | 'answerSource' | 'blankAnswers' | 'stem'>

export function languageAnswerGroups(question: LanguageAnswerKey): string[][] {
  if (question.blankAnswers?.length) return question.blankAnswers
  if (question.answerSource === 'ai' || question.answerSource === 'missing') return []
  const answer = question.answer.trim()
  if (question.type === 'translation' && answer) return [[answer]]
  const simpleVocabularyKey = question.type === 'vocabulary' && /^[^\r\n;；/|、,，。.!！?？]{1,120}$/.test(answer)
  return simpleVocabularyKey ? [[answer]] : []
}

export function isLanguageObjective(question: LanguageAnswerKey): boolean {
  const kind = question.type
  if (kind !== 'vocabulary' && kind !== 'passage_cloze') return false
  const groups = languageAnswerGroups(question)
  const slots = kind === 'vocabulary' ? 1 : question.stem.match(/_{2,}/g)?.length
  return groups.length > 0 && (!slots || groups.length === slots) && groups.every((group) => group.some(normalizeEnglish))
}

function normalizeEnglish(value: string): string {
  const normalized = value
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐‑]/g, '-')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
  return normalized.replace(/[.。]$/, '') || normalized
}

function matchesAlternative(actual: string, group: string[]): boolean {
  const normalized = normalizeEnglish(actual)
  return Boolean(normalized) && group.some((answer) => normalizeEnglish(answer) === normalized)
}

export function gradeLanguageQuestion(question: QuizQuestion, userAnswer: string | string[]): GradedQuestion {
  const groups = languageAnswerGroups(question)
  const expectedAnswer = groups.map((group) => group.join(' / ')).join('；') || question.answer
  const base = { question, userAnswer, expectedAnswer, score: 0, status: 'review' as const }
  const kind = question.type

  if (kind === 'reading') {
    return { ...base, expectedAnswer: question.answer, detail: '对照参考答案和原文，自评要点与依据。' }
  }

  if (kind === 'writing') {
    return { ...base, expectedAnswer: question.answer, detail: '对照范文或评分要点，检查内容、结构和语言表达。' }
  }

  if (kind === 'translation') {
    const actual = Array.isArray(userAnswer) ? userAnswer.join(' ') : userAnswer
    if (groups.length === 1 && matchesAlternative(actual, groups[0])) {
      return { ...base, score: 1, status: 'correct', detail: '与已收录译法一致，仍可在复盘中自评。' }
    }
    return { ...base, detail: '请对照参考译文核对原意、措辞和语法。' }
  }

  if (!isLanguageObjective(question)) {
    return { ...base, detail: '缺少完整的参考答案，请在复盘页核对。' }
  }

  const actual = Array.isArray(userAnswer) ? userAnswer : [userAnswer]
  const hits = groups.filter((group, index) => matchesAlternative(actual[index] ?? '', group)).length
  return {
    ...base,
    score: hits / groups.length,
    status: hits === groups.length ? 'correct' : hits > 0 ? 'partial' : 'wrong',
    detail: kind === 'passage_cloze' ? `匹配 ${hits}/${groups.length} 个空。` : hits === groups.length ? '与已收录答案一致。' : '请核对词义、拼写和词形。',
  }
}
