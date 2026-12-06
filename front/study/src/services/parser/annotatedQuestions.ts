import type { ParsedQuestion, QuestionType, ReadingWritingQuestionType } from '../../types'
import { hasCompleteChoiceOptions, isReadingWritingQuestionType } from '../questions/questionTypes'

export const annotatedAnswerMarker = /^\s*(?:参考答案|答案|回答|答|解|(?:reference\s+)?answer|solution)\s*[:：]\s*(.*)$/i
const sectionMarker = /^\s*[一二三四五六七八九十]+[、.．]\s*(单项选择|多项选择|选择|填空|判断|简答|编程|计算|论述)题/
const numberedMarker = /^\s*(?:#{1,6}\s*)?\d+[.．、)]\s*(.+)$/
const typeMap: Record<string, QuestionType> = { 单项选择: 'choice', 多项选择: 'choice', 选择: 'choice', 填空: 'blank', 判断: 'true_false', 简答: 'short', 编程: 'code', 计算: 'calculation', 论述: 'short' }
const specializedSectionMarker = /^\s*(?:#{1,6}\s*)?(?:(?:[一二三四五六七八九十]+|\d+)[、.．)]\s*)?(?:(?:高数|高等数学|数学)\s*)?(计算|运算|作图|绘图|画图|证明)题\s*(?:[（(][^\n）)]*[）)])?\s*[:：]?\s*$/
const specializedAnalysisMarker = /^\s*(?:参考解析|解析|解题思路|评分标准|评分要点|评分细则)\s*[:：]\s*(.*)$/
const languageSectionMarker = /^\s*(?:#{1,6}\s*)?(?:(?:[一二三四五六七八九十]+|\d+)[、.．)]\s*)?(?:(?:Part|Section)\s+[A-Z\d]+[.：:\s]+)?(?:英语\s*|English\s+)?(词汇拼写|词汇题?|阅读理解题?|阅读题|完形填空题?|英汉互译|翻译题?|写作题?|作文|Vocabulary|Reading(?:\s+Comprehension)?|Cloze(?:\s+Test)?|Translation|Writing)\s*(?:[（(][^\n）)]*[）)])?\s*[:：]?\s*$/i
const passageMarker = /^\s*(?:passage|text)\s+(?:\d+|[IVX]+|[A-Z])\s*[:：.]?\s*$/i
const labels: Record<QuestionType, string> = {
  choice: '选择题', true_false: '判断题', blank: '填空题', short: '简答题', code: '编程题', cloze: '挖空题',
  calculation: '计算题', drawing: '作图题', proof: '证明题',
  reading: '阅读理解', writing: '写作', passage_cloze: '完形填空', translation: '翻译', vocabulary: '词汇',
}

type Block = { lines: string[]; hint?: QuestionType; passage: string; number: number }

function languageSectionType(line: string): ReadingWritingQuestionType | undefined {
  const heading = line.match(languageSectionMarker)?.[1].toLowerCase()
  if (!heading) return undefined
  if (/^(词汇|vocabulary)/.test(heading)) return 'vocabulary'
  if (/^(完形|cloze)/.test(heading)) return 'passage_cloze'
  if (/^(阅读|reading)/.test(heading)) return 'reading'
  if (/^(翻译|英汉互译|translation)/.test(heading)) return 'translation'
  return 'writing'
}

function specializedSectionType(line: string): QuestionType | undefined {
  const heading = line.match(specializedSectionMarker)?.[1]
  if (!heading) return undefined
  if (heading === '证明') return 'proof'
  return heading === '计算' || heading === '运算' ? 'calculation' : 'drawing'
}

export function specializedPromptType(line: string): QuestionType | undefined {
  const prompt = (line.match(numberedMarker)?.[1] ?? line).trim().replace(/^请\s*/, '')
  if (/^(?:作图|绘图|画图|画出|绘制|绘出)/.test(prompt)) return 'drawing'
  if (/^(?:证明|求证|试证|证[:：])/.test(prompt)) return 'proof'
  if (/^(?:计算(?!机)|求解|求出|求(?=函数|导数|极限|积分|下列|最大|最小|和|值|面积|体积|[:：\s]))/.test(prompt)) return 'calculation'
}

function isSpecializedType(type: QuestionType | undefined): boolean {
  return type === 'calculation' || type === 'drawing' || type === 'proof'
}

export function hasAnnotatedSections(text: string): boolean {
  return text.split('\n').some((line) => languageSectionType(line) || specializedSectionType(line))
}

export function parseAnnotatedQuestions(text: string): ParsedQuestion[] {
  const blocks: Block[] = []
  let current: Block | undefined
  let hint: QuestionType | undefined
  let passage: string[] = []
  let number = 0
  let answered = false

  for (const line of text.split('\n')) {
    const section = line.match(sectionMarker)
    const sectionType = languageSectionType(line) ?? specializedSectionType(line) ?? (section ? typeMap[section[1]] : undefined)
    if (sectionType) {
      if (current) blocks.push(current)
      current = undefined
      hint = sectionType
      passage = []
      number = 0
      answered = false
      continue
    }
    const sharedPassage = hint === 'reading' || hint === 'passage_cloze'
    if (sharedPassage && passageMarker.test(line)) {
      if (current) blocks.push(current)
      current = undefined
      passage = [line]
      answered = false
      continue
    }
    if (!line.trim()) {
      if (current) current.lines.push(line)
      else if (passage.length) passage.push(line)
      continue
    }
    const numbered = numberedMarker.test(line) || /^\s*编程题[一二三四五六七八九十\d]+/.test(line)
    const isAnswer = annotatedAnswerMarker.test(line)
    if (sharedPassage && !current && !numbered) {
      if (isAnswer && passage.length) {
        current = { lines: passage, hint, passage: '', number: ++number }
        passage = []
      } else {
        passage.push(line)
        continue
      }
    }
    const nextUnnumbered = answered && ['choice', 'blank', 'true_false'].includes(hint ?? '') && !isAnswer
    if (numbered || nextUnnumbered || (!current && hint)) {
      if (current) blocks.push(current)
      current = { lines: [], hint, passage: passage.join('\n').trim(), number: ++number }
      answered = false
    }
    if (!current) continue
    current.lines.push(line)
    if (isAnswer) answered = true
  }
  if (current) blocks.push(current)
  return blocks.filter((block) => isReadingWritingQuestionType(block.hint) || isSpecializedType(block.hint)
    || (!block.hint && specializedPromptType(block.lines[0] ?? ''))
    || block.lines.some((line) => annotatedAnswerMarker.test(line))
    || hasNumberedChoiceOptions(block)).map(parseBlock)
}

function parseOptions(lines: string[]) {
  return Array.from(lines.join('\n').matchAll(/(?:^|\n|(?<=[^A-Za-z]))([A-H])\s*[.．、]\s*([\s\S]*?)(?=\s*[A-H]\s*[.．、]|$)/g))
    .map((match) => ({ label: match[1], text: match[2].trim() }))
}

function hasNumberedChoiceOptions(block: Block): boolean {
  if ((block.hint && block.hint !== 'choice') || !numberedMarker.test(block.lines[0] ?? '')) return false
  return hasCompleteChoiceOptions(parseOptions(block.lines.slice(1)))
}

function parseBlock(block: Block, index: number): ParsedQuestion {
  const markerIndex = block.lines.findIndex((line) => annotatedAnswerMarker.test(line))
  const inferredType = specializedPromptType(block.lines[0] ?? '')
  const analysisIndex = isSpecializedType(block.hint ?? inferredType)
    ? block.lines.findIndex((line) => specializedAnalysisMarker.test(line)) : -1
  const stemEnd = Math.min(markerIndex < 0 ? block.lines.length : markerIndex, analysisIndex < 0 ? block.lines.length : analysisIndex)
  const before = block.lines.slice(0, stemEnd).filter((line) => line.trim())
  const first = before.shift()?.replace(/^\s*(?:#{1,6}\s*)?\d+[.．、)]\s*/, '').trim() ?? ''
  const detectedOptions = parseOptions(before)
  const answerTail = block.lines.slice(markerIndex + 1, analysisIndex > markerIndex ? analysisIndex : undefined)
  const rawAnswer = markerIndex < 0 ? '' : [block.lines[markerIndex].match(annotatedAnswerMarker)?.[1] ?? '', ...answerTail].join('\n').trim()
  const type = block.hint ?? (detectedOptions.length >= 2 ? 'choice' : /^[√×]/.test(rawAnswer) ? 'true_false' : /_{2,}/.test(first) ? 'blank' : inferredType ?? 'short')
  const options = isSpecializedType(type) ? [] : detectedOptions
  const choice = type === 'choice' || ((type === 'reading' || type === 'passage_cloze') && options.length >= 2)
  let answer = rawAnswer
  let explanation = ''
  if (choice || type === 'true_false') {
    const token = rawAnswer.match(choice ? /^([A-H](?:[\s、,，]*[A-H])*)/i : /^([√×对错])/)
    if (token) {
      answer = token[1].replace(/[\s、,，]/g, '').toUpperCase().replace('对', '√').replace('错', '×')
      explanation = rawAnswer.slice(token[0].length).trim().replace(/^[（(]([\s\S]*)[）)]$/, '$1')
    }
  } else if (isSpecializedType(type)) {
    if (analysisIndex >= 0) {
      const rubricTail = block.lines.slice(analysisIndex + 1, markerIndex > analysisIndex ? markerIndex : undefined)
      explanation = [block.lines[analysisIndex].match(specializedAnalysisMarker)?.[1] ?? '', ...rubricTail].join('\n').trim()
    }
  } else if (type === 'blank') {
    const split = rawAnswer.search(/[\u3000\t]+[（(]| {2,}[（(]/)
    if (split >= 0) {
      answer = rawAnswer.slice(0, split).trim()
      explanation = rawAnswer.slice(split).trim().replace(/^[（(]([\s\S]*)[）)]$/, '$1')
    }
  }
  const questionText = [first, ...(options.length ? before.filter((line) => !/^\s*[A-H]\s*[.．、]/.test(line)) : before)].join('\n').trim()
  const stem = [block.passage, questionText].filter(Boolean).join('\n\n')
  const aliases = answer.match(/^(.+?)[（(]([^（）()]+)[）)]$/)
  const blankAnswers = type === 'blank'
    ? (stem.match(/_{2,}/g)?.length ?? 1) > 1
      ? answer.split(/[、,，;；\n]+/).map((value) => [value.trim()])
      : [aliases ? [aliases[1].trim(), aliases[2].trim(), answer] : [answer]]
    : choice ? undefined : parseLanguageKeys(type, stem, answer)
  return {
    id: `q_${Date.now().toString(36)}_${index}`, type, stem, options, answer, explanation, blankAnswers,
    sourceLabel: `${labels[type]} ${block.number}`,
    answerSource: answer ? 'source' : 'missing', raw: block.lines.join('\n'), confidence: answer ? 0.95 : 0.5,
    warnings: answer ? [] : ['未识别到标准答案'], enabled: true,
  }
}

function parseLanguageKeys(type: QuestionType, stem: string, answer: string): string[][] | undefined {
  if (!answer || (type !== 'vocabulary' && type !== 'passage_cloze' && type !== 'translation')) return undefined
  const count = type === 'passage_cloze' ? Math.max(1, stem.match(/_{2,}/g)?.length ?? 0) : 1
  const groups = (count > 1 ? answer.split(/[；;]/) : [answer]).map((key) => key.split(/[|｜]/).map((word) => word.trim()).filter(Boolean))
  return groups.length === count && groups.every((group) => group.length) ? groups : undefined
}
