import { READING_WRITING_QUESTION_TYPES, type ImportMode, type ParsedQuestion, type QuestionOption, type QuestionType, type ReadingWritingQuestionType } from '../../types'
import { normalizeAnswer } from '../grading/normalize'
import { isChoiceQuestion, isVisualOnlyQuestion } from './visualQuestion'
import { normalizeRichQuestionText } from './richTextBlocks'

export function isReadingWritingQuestionType(type: string | undefined): type is ReadingWritingQuestionType {
  return READING_WRITING_QUESTION_TYPES.some((candidate) => candidate === type)
}

export function needsReadingPassage(question: ParsedQuestion, origin?: ImportMode): boolean {
  if (origin !== 'material' || question.type !== 'reading' || isVisualOnlyQuestion(question)) return false

  const passage = question.passage?.trim()
  const segments = (passage || question.stem).trim().split(/\n+|(?<=[.!?。！？])\s+/).map((segment) => segment.trim()).filter(Boolean)
  // The last segment of a legacy stem is the prompt. Only prose before it counts.
  const candidates = passage ? segments : segments.slice(0, -1)
  const minimumWords = passage ? 35 : 50
  let words = 0
  let sentences = 0
  for (const segment of candidates) {
    if (/[?？:：]$/.test(segment) || /\p{Script=Han}/u.test(segment)
      || /^(?:\d+[.)]\s*)?(?:read|choose|select|identify|(?:according to|based on) the (?:passage|text|article))\b/i.test(segment)) {
      words = 0
      sentences = 0
      continue
    }
    words += segment.match(/\b[A-Za-z]+(?:['’][A-Za-z]+)*\b/g)?.length ?? 0
    if (/[.!]["'”’)]*$/.test(segment)) sentences++
    if (words >= minimumWords && sentences >= 2) return false
  }
  return true
}

export function isPracticeQuestion(question: ParsedQuestion, origin?: ImportMode): boolean {
  return question.enabled && !question.ignored && !question.answerNeedsReview && !question.optionNeedsReview
    && !needsReadingPassage(question, origin)
}

export function canConfirmQuestionAnswer(question: ParsedQuestion): boolean {
  const answer = normalizeAnswer(question.answer).toUpperCase()
  if (isChoiceQuestion(question)) {
    return hasCompleteChoiceOptions(question.options) && /^[A-H]+$/.test(answer)
      && [...answer].every((label) => question.options.some((option) => option.label.trim().toUpperCase() === label))
  }
  if (question.optionNeedsReview) return false
  if (question.type === 'true_false') return /^(?:√|×|TRUE|FALSE|T|F|对|错|正确|错误)$/.test(answer)
  return Boolean(question.answer.trim())
}

export function hasCompleteChoiceOptions(options: QuestionOption[]): boolean {
  const labels = options.map((option) => option.label.trim().toUpperCase())
  return labels.length >= 2 && new Set(labels).size === labels.length
    && labels.every((label, index) => /^[A-H]$/.test(label) && options[index].text.trim())
}

/** Deterministically split sequential choice options glued onto a prior option (e.g. "等待时间   D触发时间"). */
export function splitGluedChoiceOptions(options: QuestionOption[]): QuestionOption[] {
  if (!options.length) return options
  const result = options.map((option) => ({ ...option }))
  let changed = true
  while (changed) {
    changed = false
    const existing = new Set(result.map((opt) => opt.label.trim().toUpperCase()).filter(Boolean))
    for (let idx = 0; idx < result.length; idx += 1) {
      const label = result[idx].label.trim().toUpperCase()
      const text = result[idx].text
      if (!/^[A-G]$/.test(label) || !text) continue
      const nextLabel = String.fromCharCode(label.charCodeAt(0) + 1)
      if (existing.has(nextLabel)) continue
      const pattern = new RegExp(
        `(?:(?:\\s{2,}|\\t|\\n)\\s*(?:[（(]?${nextLabel}[)）.．、:：]\\s*|${nextLabel}\\s+|${nextLabel}(?=[\\u4e00-\\u9fff]))|(?<=\\s)[（(]?${nextLabel}[)）.．、:：]\\s*)(?=\\S)`,
      )
      const match = pattern.exec(text)
      if (!match) continue
      const left = text.slice(0, match.index).trim()
      const right = text.slice(match.index + match[0].length).trim()
      if (!left || !right) continue
      result[idx] = { label, text: left }
      result.splice(idx + 1, 0, { label: nextLabel, text: right })
      changed = true
      break
    }
  }
  return result
}

const UNICODE_BLANK_RE = /[＿─━]{2,}/g
const INLINE_SPACE_BLANK_RE = /(?<=[\u4e00-\u9fffA-Za-z0-9，。；：、,.!?;:）)])(?:[ \t\u00a0\u2000-\u200a\u3000]{2,}|[\t\u3000])(?=[\u4e00-\u9fffA-Za-z0-9，。；：、,.!?;:（(])/g
const LINE_END_SPACE_BLANK_RE = /(?<=[\u4e00-\u9fffA-Za-z0-9，。；：、,.!?;:）)])(?:[ \t\u00a0\u2000-\u200a\u3000]{2,}|[\t\u3000])(?=\n|$)/g
const LINE_EDGE_SPACE_BLANK_RE = /(?:(?<=称为)|(?<=叫做)|(?<=叫作)|(?<=称作)|(?<=记为)|(?<=定义为)|(?<=为)|(?<=是)|(?<=的)|(?<=采用)|(?<=使用)|(?<=利用)|(?<=通过)|(?<=由)|(?<=在)|(?<=有)|(?<=分为)|(?<=包括))(?:(?:[ \t\u00a0\u2000-\u200a\u3000]{2,}|[\t\u3000])\n[ \t\u00a0\u2000-\u200a\u3000]*|[ \t\u00a0\u2000-\u200a\u3000]*\n(?:[ \t\u00a0\u2000-\u200a\u3000]{2,}|[\t\u3000]))(?=系统|策略|算法|机制|结构|技术|方式|阶段|步骤|特点|指标|功能|管理|调度|状态|模式|操作|控制|队列|进程|线程|作业|内存|设备|文件|硬件|软件|[，。；：、])/g
const EMPTY_PAREN_BLANK_RE = /（\s*）|(?<![A-Za-z0-9_])\(\s+\)|\(\s{2,}\)|【\s*】|\[\s{2,}\]/g
const SINGLE_CJK_SPACE_BLANK_RE = /(?<=[\u4e00-\u9fff]) (?=[\u4e00-\u9fff，。；：、])/g
const NUMBERED_ANSWER_SPLIT_RE = /(?:^|[\s;；,，、/]+)(?:第\s*[一二三四五六七八九十\d]+\s*空\s*[:：]?|空\s*\d+\s*[:：]?|[（(]\s*\d{1,2}\s*[)）]\s*[:：.]?|[①②③④⑤⑥⑦⑧⑨⑩]\s*[:：.]?|\d{1,2}\s*(?:\.(?!\d)|[．、)）])\s*)/g

function splitAliasGroup(part: string): string[] {
  const cleaned = part.trim().replace(/^[；;、,，]+|[；;、,，]+$/g, '').trim()
  if (!cleaned) return []
  const aliases = cleaned.split(/\s*[|｜]\s*|\s+或\s+|\s+\/\s+/).map((item) => item.trim()).filter(Boolean)
  return aliases.length ? aliases : [cleaned]
}

function tidyBlankMarkers(text: string): string {
  return text
    .replace(/[ \t]*(_{2,})[ \t]*/g, ' $1 ')
    .replace(/(?<=_{2})[ \t]+([，。；：、,.!?;:])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/** Normalize space-gap, Unicode underscore, and empty-parenthesis blanks in a fill-in-the-blank stem to visible ______ markers. */
export function normalizeBlankStem(stem: string, answer = ''): string {
  let normalized = stem
    .replace(UNICODE_BLANK_RE, '______')
    .replace(EMPTY_PAREN_BLANK_RE, '______')
    .replace(INLINE_SPACE_BLANK_RE, ' ______ ')
    .replace(LINE_END_SPACE_BLANK_RE, ' ______')
    .replace(LINE_EDGE_SPACE_BLANK_RE, ' ______ ')

  const changed = normalized !== stem
  if (changed && /_{2,}/.test(normalized)) {
    normalized = tidyBlankMarkers(normalized)
  }

  let slotCount = normalized.match(/_{2,}/g)?.length ?? 0
  const inferredCount = answer.trim() ? (splitBlankAnswerGroups(answer, 0)?.length ?? 0) : 0

  if ((slotCount === 0 || inferredCount > slotCount) && SINGLE_CJK_SPACE_BLANK_RE.test(normalized)) {
    SINGLE_CJK_SPACE_BLANK_RE.lastIndex = 0
    const candidate = tidyBlankMarkers(normalized.replace(SINGLE_CJK_SPACE_BLANK_RE, ' ______ '))
    const candidateSlots = candidate.match(/_{2,}/g)?.length ?? 0
    if (candidateSlots > slotCount) {
      normalized = candidate
      slotCount = candidateSlots
    }
  }
  SINGLE_CJK_SPACE_BLANK_RE.lastIndex = 0

  return slotCount > 0 ? normalized : stem
}

/** Count visible blank slots in a fill-in-the-blank stem (underscores, empty parens, or multi-space gaps). */
export function countBlankSlots(stem: string, answer = ''): number {
  const normalized = normalizeBlankStem(stem, answer)
  return normalized.match(/_{2,}/g)?.length ?? 0
}

function hasUnbalancedBrackets(parts: string[]): boolean {
  const pairs: [string, string][] = [['(', ')'], ['（', '）'], ['[', ']'], ['{', '}']]
  return parts.some((part) => pairs.some(([open, close]) => (part.split(open).length - 1) !== (part.split(close).length - 1)))
}

/** Split a multi-blank answer string into per-blank alias groups across numbered and delimited answer formats. */
export function splitBlankAnswerGroups(answer: string, slotCount = 0): string[][] | undefined {
  const trimmed = answer.trim()
  if (!trimmed) return undefined

  // 1) Explicit numbered blank markers: (1)...(2)... / ①...②... / 1. ... 2. ... / 第一空：...第二空：...
  const markerMatches = [...trimmed.matchAll(NUMBERED_ANSWER_SPLIT_RE)]
  if (markerMatches.length >= 2) {
    const parts: string[] = []
    for (let idx = 0; idx < markerMatches.length; idx += 1) {
      const start = (markerMatches[idx].index ?? 0) + markerMatches[idx][0].length
      const end = idx + 1 < markerMatches.length ? (markerMatches[idx + 1].index ?? trimmed.length) : trimmed.length
      const seg = trimmed.slice(start, end).trim().replace(/^[；;、,，]+|[；;、,，]+$/g, '').trim()
      if (seg) parts.push(seg)
    }
    if (parts.length >= 2 && (slotCount < 2 || parts.length >= slotCount)) {
      return parts.map(splitAliasGroup)
    }
  }

  // 2) Semicolon / newline separators (strongest blank delimiters in Chinese banks)
  const semiParts = trimmed.split(/[;；\n]+/).map((part) => part.trim()).filter(Boolean)
  if (semiParts.length >= 2 && !hasUnbalancedBrackets(semiParts) && (slotCount < 2 || semiParts.length >= slotCount)) {
    return semiParts.map(splitAliasGroup)
  }

  // 3) Enumeration / comma / slash delimiters
  const byPunct = trimmed.split(/[、,，;；\n]+/).map((part) => part.trim()).filter(Boolean)
  if (slotCount >= 2 && byPunct.length === slotCount && !hasUnbalancedBrackets(byPunct)) {
    return byPunct.map(splitAliasGroup)
  }
  const bySlash = trimmed.split(/[、,，;；/\n]+/).map((part) => part.trim()).filter(Boolean)
  if (slotCount >= 2 && bySlash.length === slotCount && !hasUnbalancedBrackets(bySlash)) {
    return bySlash.map((part) => [part])
  }

  // 4) Whitespace-separated answers matching slot count or wide-space separated
  if (slotCount >= 2) {
    const bySpace = trimmed.split(/\s+/).map((part) => part.trim()).filter(Boolean)
    if (bySpace.length === slotCount && !hasUnbalancedBrackets(bySpace)) return bySpace.map((part) => [part])
  }
  const byWide = trimmed.split(/(?:[ \t\u00a0\u3000]{2,}|[\t\u3000])/).map((part) => part.trim()).filter(Boolean)
  if (byWide.length >= 2 && !hasUnbalancedBrackets(byWide) && (slotCount === 0 || (slotCount >= 2 && byWide.length >= slotCount))) {
    return byWide.map(splitAliasGroup)
  }

  // 5) Split short Chinese enumeration lists when stem has no explicit blank markers (slotCount === 0) or under-counted multi-blank
  // Never split a valid single-blank structured answer like "(1,2)" or "[0, 1]" when slotCount === 1.
  if (
    slotCount !== 1
    && byPunct.length >= 2
    && byPunct.length >= slotCount
    && !hasUnbalancedBrackets(byPunct)
    && byPunct.every((part) => part.length <= 32 && !part.includes('。'))
  ) {
    return byPunct.map(splitAliasGroup)
  }

  return undefined
}

/** Resolve ordered per-blank answer groups for a blank question, uncollapsing single-group storage mistakes. */
export function resolveBlankAnswers(
  question: Pick<ParsedQuestion, 'type' | 'stem' | 'answer' | 'blankAnswers'>,
): string[][] {
  if (question.type !== 'blank') return question.blankAnswers ?? []
  const existing = question.blankAnswers?.filter((group) => group.length > 0) ?? []
  if (existing.length >= 2) return existing

  const slotCount = countBlankSlots(question.stem, question.answer)
  const inferred = question.answer.trim() ? splitBlankAnswerGroups(question.answer, slotCount) : undefined

  if (existing.length === 1) {
    const onlyGroup = existing[0]
    // Classic small-model mistake: [["ans1", "ans2", ...]] (one group with N answers instead of N groups)
    if (
      onlyGroup.length >= 2
      && ((slotCount >= 2 && onlyGroup.length === slotCount)
        || (onlyGroup.length >= 3 && inferred?.length === onlyGroup.length))
    ) {
      return onlyGroup.map((item) => [item])
    }
    // Classic collapsed single string: [["ans1、ans2、ans3"]]
    if (onlyGroup.length === 1) {
      const fromText = splitBlankAnswerGroups(question.answer.trim() || onlyGroup[0], slotCount)
      if (fromText && fromText.length >= 2) return fromText
    }
    return existing
  }

  if (inferred && inferred.length >= 2) return inferred
  return question.answer.trim() ? [[question.answer.trim()]] : []
}

/** Repair glued choice options, rich tables/code blocks, and unnormalized blank stems/answers on stored or imported questions. */
export function repairQuestionStructure<T extends ParsedQuestion>(question: T): T {
  let updated: T = question
  if (isChoiceQuestion(updated) && updated.options.length) {
    const fixedOptions = splitGluedChoiceOptions(updated.options)
    if (fixedOptions.length !== updated.options.length) {
      updated = { ...updated, options: fixedOptions }
    }
  }
  if (updated.type !== 'code') {
    const richStem = normalizeRichQuestionText(updated.stem)
    const richAnswer = normalizeRichQuestionText(updated.answer)
    const richExplanation = updated.explanation ? normalizeRichQuestionText(updated.explanation) : updated.explanation
    if (richStem !== updated.stem || richAnswer !== updated.answer || richExplanation !== updated.explanation) {
      updated = { ...updated, stem: richStem, answer: richAnswer, explanation: richExplanation }
    }
  }
  if (updated.type === 'blank' && updated.stem) {
    const normalizedStem = normalizeBlankStem(updated.stem, updated.answer)
    if (normalizedStem !== updated.stem) {
      updated = { ...updated, stem: normalizedStem }
    }
    const resolved = resolveBlankAnswers(updated)
    if (resolved.length >= 2 && resolved.length !== (updated.blankAnswers?.length ?? 0)) {
      updated = { ...updated, blankAnswers: resolved }
    }
  }
  return updated
}

export function canConfirmSuggestedAnswer(question: ParsedQuestion): boolean {
  const answer = question.suggestedAnswer
  if (!(question.answerNeedsReview || question.optionNeedsReview) || !answer || question.answer.trim()) return false
  const proposal = { ...question, options: question.suggestedOptions ?? question.options, answer }
  return canConfirmQuestionAnswer(proposal)
}

// Keep banks and in-progress rounds created with the early grouped type usable.
export function restoreQuestionType<T extends ParsedQuestion>(question: T): T {
  if (String(question.type) !== 'english') return question
  const { english, ...rest } = question as T & { english?: { kind?: string; acceptedAnswers?: string[][] } }
  const kind = english?.kind
  const type = kind === 'cloze' ? 'passage_cloze' : isReadingWritingQuestionType(kind) ? kind : question.options.length >= 2 ? 'reading' : 'writing'
  const sourceType = 'sourceType' in rest && String(rest.sourceType) === 'english' ? { sourceType: type } : {}
  return { ...rest, ...sourceType, type, blankAnswers: english?.acceptedAnswers ?? question.blankAnswers } as T
}

export function restorePracticeTypes(types: QuestionType[]): QuestionType[] {
  return [...new Set(types.flatMap((type) => String(type) === 'english' ? READING_WRITING_QUESTION_TYPES : [type]))]
}
