import type { KnowledgePoint } from '../../types'

const MAX_BLANKS = 7

export type RecitePiece = { text: string; hidden: boolean; index: number }

/**
 * Progressive cloze for recitation: the stronger the memory, the more key terms are hidden.
 * Hidden pieces are chosen deterministically so a card does not reshuffle while it is open.
 */
export function maskKnowledgeText(text: string, terms: string[], strength: number): RecitePiece[] {
  const unique = [...new Set(terms.filter((term) => term && text.includes(term)))].sort((a, b) => b.length - a.length)
  if (!unique.length) return [{ text, hidden: false, index: -1 }]
  const share = Math.min(1, Math.max(0.34, strength))
  const wanted = Math.max(1, Math.round(unique.length * share))
  // Every occurrence of a hidden term is blanked, so cap total blanks to keep a card readable.
  const hidden = new Set<string>()
  let blanks = 0
  for (const term of unique) {
    if (hidden.size >= wanted) break
    const occurrences = text.split(term).length - 1
    if (hidden.size && blanks + occurrences > MAX_BLANKS) continue
    hidden.add(term)
    blanks += occurrences
  }
  const pattern = new RegExp(`(${unique.map(escapeRegExp).join('|')})`, 'g')
  let blankIndex = 0
  return text.split(pattern).filter(Boolean).map((piece) => {
    const isHidden = hidden.has(piece)
    return { text: piece, hidden: isHidden, index: isHidden ? blankIndex++ : -1 }
  })
}

export function knowledgeRecallText(point: KnowledgePoint): string {
  return [point.summary, ...point.keyPoints.map((item) => `· ${item}`)].join('\n')
}

export function asciiBar(value: number, width = 12): string {
  const filled = Math.round(Math.min(1, Math.max(0, value)) * width)
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

export function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export type SpiralStage = 'learn' | 'cloze'

export interface SpiralQueueItem {
  id: string
  stage: SpiralStage
  attempts: number
}

export interface SpiralDeckState {
  total: number
  items: SpiralQueueItem[]
  cursor: number
  masteredIds: string[]
}

/**
 * Eudic-style spiral memory queue:
 * 1. Cards start in `learn` (flashcard recognition).
 * 2. When recognized, the card upgrades to `cloze` (fill-in-the-blank) and re-appears after `delay` (2–3) cards.
 * 3. If forgotten in `learn` or missed in `cloze`, it loops back after 2 cards until actively filled in correctly.
 */
export function createSpiralDeck(ids: string[]): SpiralDeckState {
  const unique = [...new Set(ids)]
  return {
    total: unique.length,
    items: unique.map((id) => ({ id, stage: 'learn', attempts: 0 })),
    cursor: 0,
    masteredIds: [],
  }
}

export function currentSpiralItem(deck: SpiralDeckState): SpiralQueueItem | null {
  return deck.items[deck.cursor] ?? null
}

export function spiralCounts(deck: SpiralDeckState) {
  const remaining = deck.items.slice(deck.cursor)
  const pendingCloze = remaining.filter((item) => item.stage === 'cloze').length
  const pendingLearn = remaining.filter((item) => item.stage === 'learn').length
  return {
    total: deck.total,
    mastered: deck.masteredIds.length,
    pendingCloze,
    pendingLearn,
  }
}

function insertAfterOffset(items: SpiralQueueItem[], cursor: number, nextItem: SpiralQueueItem, offset: number): SpiralQueueItem[] {
  const copy = [...items]
  // Insert `offset` items after current card (so user sees `offset` other cards first, or at end if fewer remain).
  const targetIndex = Math.min(copy.length, cursor + 1 + Math.max(1, offset))
  copy.splice(targetIndex, 0, nextItem)
  return copy
}

export function advanceSpiralDeck(
  deck: SpiralDeckState,
  outcome: 'forgot' | 'recognized' | 'cloze_passed' | 'cloze_failed' | 'master_now',
  delay = 3,
): SpiralDeckState {
  const current = deck.items[deck.cursor]
  if (!current) return deck

  if (outcome === 'master_now' || outcome === 'cloze_passed') {
    const masteredIds = deck.masteredIds.includes(current.id)
      ? deck.masteredIds
      : [...deck.masteredIds, current.id]
    return {
      ...deck,
      cursor: deck.cursor + 1,
      masteredIds,
    }
  }

  if (outcome === 'recognized') {
    const hasOtherRemaining = deck.cursor + 1 < deck.items.length
    const upgraded: SpiralQueueItem = {
      id: current.id,
      stage: 'cloze',
      attempts: current.attempts + 1,
    }
    const items = insertAfterOffset(deck.items, deck.cursor, upgraded, hasOtherRemaining ? delay : 1)
    return {
      ...deck,
      items,
      cursor: deck.cursor + 1,
    }
  }

  // 'forgot' in learn stage or 'cloze_failed' in cloze stage -> re-queue 2 cards later in same stage
  const retry: SpiralQueueItem = {
    id: current.id,
    stage: outcome === 'cloze_failed' ? 'cloze' : 'learn',
    attempts: current.attempts + 1,
  }
  const items = insertAfterOffset(deck.items, deck.cursor, retry, 2)
  return {
    ...deck,
    items,
    cursor: deck.cursor + 1,
  }
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'will', 'your', 'about', 'should',
  'while', 'into', 'more', 'than', 'less', 'least', 'most', 'can', 'may', 'must', 'are', 'was',
  'were', 'been', 'being', 'not', 'but', 'our', 'their', 'they', 'you', 'how', 'what', 'when',
  'where', 'which', 'who', 'use', 'words',
])

/** Extract 1–3 crisp fill-in-the-blank target terms, falling back cleanly when `point.terms` has no match. */
export function selectSpiralBlankTerms(point: KnowledgePoint, maxBlanks = 3): string[] {
  const fullText = [point.summary, ...point.keyPoints].filter(Boolean).join('\n')
  if (!fullText.trim()) return []

  const validExplicit = [...new Set(
    (point.terms || [])
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && t.length <= 36 && fullText.includes(t)),
  )].sort((a, b) => a.length - b.length)

  if (validExplicit.length) {
    return validExplicit.slice(0, maxBlanks)
  }

  const candidates: string[] = []
  // 1. Quoted terms
  for (const m of fullText.matchAll(/[“"「『]([^”"」』\n]{2,24})[”"」』]/g)) {
    candidates.push(m[1].trim())
  }
  // 2. Meaningful English phrases / domain words (e.g., in CET-4 / CS cards)
  for (const m of fullText.matchAll(/\b([A-Za-z][A-Za-z-]{3,18}(?:\s+[A-Za-z][A-Za-z-]{3,18}){0,1})\b/g)) {
    const phrase = m[1].trim()
    const lowerWords = phrase.toLowerCase().split(/\s+/)
    if (lowerWords.every((w) => STOP_WORDS.has(w))) continue
    if (lowerWords[0] && STOP_WORDS.has(lowerWords[0]) && lowerWords.length === 1) continue
    candidates.push(phrase)
  }
  // 3. Key Chinese noun/concept segments after cues like 称为 / 是指 / 即 / 核心是 / 包括 / 立场：
  for (const m of fullText.matchAll(/(?:称为|是指|定义为|关键在于|核心是|包括|采用|要求|立场[是为：:]|建议[：:])\s*([\u4e00-\u9fffA-Za-z0-9]{2,10})/g)) {
    candidates.push(m[1].trim())
  }
  // 4. Last resort: distinct 2-6 char Chinese concept phrase from summary
  if (!candidates.length) {
    for (const m of fullText.matchAll(/[\u4e00-\u9fff]{2,6}/g)) {
      const seg = m[0]
      if (!/^(题目设定|要求写|一篇|短文|表达|观点|既欢迎|也要)$/.test(seg)) {
        candidates.push(seg)
        if (candidates.length >= maxBlanks) break
      }
    }
  }

  const deduped: string[] = []
  for (const item of candidates) {
    if (!item || !fullText.includes(item)) continue
    if (deduped.some((existing) => existing.includes(item) || item.includes(existing))) continue
    deduped.push(item)
    if (deduped.length >= maxBlanks) break
  }
  return deduped
}

export type SpiralLineSegment =
  | { kind: 'text'; text: string }
  | { kind: 'blank'; index: number; answer: string }

export interface SpiralClozeBlock {
  summary: SpiralLineSegment[]
  bullets: SpiralLineSegment[][]
  answers: string[]
}

/** Tokenize summary + keyPoints into structured segments with at most `maxBlanks` single-occurrence fill inputs. */
export function buildSpiralClozeBlock(point: KnowledgePoint, maxBlanks = 3): SpiralClozeBlock {
  const terms = selectSpiralBlankTerms(point, maxBlanks)
  if (!terms.length) {
    return {
      summary: point.summary ? [{ kind: 'text', text: point.summary }] : [],
      bullets: point.keyPoints.map((kp) => [{ kind: 'text', text: kp }]),
      answers: [],
    }
  }

  const answers: string[] = []
  const usedTerms = new Set<string>()
  const pattern = new RegExp(`(${[...terms].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})`, 'g')

  const splitLine = (line: string): SpiralLineSegment[] => {
    if (!line) return []
    const out: SpiralLineSegment[] = []
    for (const part of line.split(pattern)) {
      if (!part) continue
      if (terms.includes(part) && !usedTerms.has(part) && answers.length < maxBlanks) {
        usedTerms.add(part)
        const index = answers.length
        answers.push(part)
        out.push({ kind: 'blank', index, answer: part })
      } else {
        const prev = out[out.length - 1]
        if (prev && prev.kind === 'text') prev.text += part
        else out.push({ kind: 'text', text: part })
      }
    }
    return out
  }

  // Prefer blanking inside keyPoints first if present, then summary, or natural order
  const summarySegs = point.summary ? splitLine(point.summary) : []
  const bulletSegs = point.keyPoints.map((kp) => splitLine(kp))
  return { summary: summarySegs, bullets: bulletSegs, answers }
}

function normalizeBlankInput(value: string): string {
  return value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s\-_.,;:'"“”‘’()（）!?！？。，、；：]+/g, ' ')
    .trim()
}

export function checkSpiralBlank(userInput: string, expected: string): boolean {
  const actual = normalizeBlankInput(userInput)
  const target = normalizeBlankInput(expected)
  if (!actual || !target) return false
  return actual === target
}

export function spiralBlankHint(expected: string): string {
  const clean = expected.trim()
  if (!clean) return ''
  if (/^[A-Za-z]/.test(clean)) {
    return clean
      .split(/\s+/)
      .map((word) => `${word[0]}${'·'.repeat(Math.max(1, Math.min(4, word.length - 1)))}`)
      .join(' ')
  }
  return `${clean[0]}${'＿'.repeat(Math.max(1, clean.length - 1))}`
}
