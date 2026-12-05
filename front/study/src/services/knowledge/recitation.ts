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

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
