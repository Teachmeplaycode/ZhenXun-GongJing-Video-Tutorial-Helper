import type { KnowledgeStat, RecallRating } from '../../types'

const DAY = 86_400_000
const INITIAL_STABILITY: Record<RecallRating, number> = { again: 0.25, hard: 1, good: 3, easy: 7 }
const DIFFICULTY_STEP: Record<RecallRating, number> = { again: 0.15, hard: 0.05, good: -0.03, easy: -0.08 }

/** FSRS-style power forgetting curve: recall probability is exactly 0.9 when elapsed time equals stability. */
export function retrievability(stat: Pick<KnowledgeStat, 'stability' | 'lastReviewedAt'>, now = Date.now()): number {
  const elapsedDays = Math.max(0, now - stat.lastReviewedAt) / DAY
  return 1 / (1 + elapsedDays / (9 * Math.max(0.05, stat.stability)))
}

export function scheduleRecall(
  previous: KnowledgeStat | undefined,
  rating: RecallRating,
  base: { id: string; studySetId: string; knowledgeId: string },
  now = Date.now(),
): KnowledgeStat {
  if (!previous) {
    const stability = INITIAL_STABILITY[rating]
    return {
      ...base,
      reviews: 1,
      lapses: rating === 'again' ? 1 : 0,
      stability,
      difficulty: clamp(0.3 + DIFFICULTY_STEP[rating] * 2, 0, 1),
      lastRating: rating,
      lastReviewedAt: now,
      dueAt: now + stability * DAY,
    }
  }

  const recall = retrievability(previous, now)
  const difficulty = clamp(previous.difficulty + DIFFICULTY_STEP[rating], 0, 1)
  let stability: number
  if (rating === 'again') {
    // A lapse comes back within hours to a day, however strong the memory used to be.
    stability = Math.min(1, Math.max(0.1, previous.stability * 0.2))
  } else {
    const growth = { hard: 1, good: 2.3, easy: 3.4 }[rating]
    // Spacing effect: remembering after you had mostly forgotten strengthens memory more.
    const spacingBonus = 1 + (1 - recall) * 1.4
    const ease = 1.3 - difficulty * 0.6
    stability = Math.min(365, previous.stability * (1 + (growth - 1) * spacingBonus * ease))
  }
  return {
    ...previous,
    reviews: previous.reviews + 1,
    lapses: previous.lapses + Number(rating === 'again'),
    stability,
    difficulty,
    lastRating: rating,
    lastReviewedAt: now,
    dueAt: now + stability * DAY,
  }
}

/** Human readable interval for the rating buttons, e.g. "3天". */
export function formatInterval(days: number): string {
  if (days < 1 / 24) return '<1时'
  if (days < 1) return `${Math.round(days * 24)}时`
  if (days < 30) return `${Math.round(days)}天`
  if (days < 365) return `${Math.round(days / 30)}月`
  return '1年+'
}

export function previewIntervals(previous: KnowledgeStat | undefined, now = Date.now()): Record<RecallRating, string> {
  const base = { id: '', studySetId: '', knowledgeId: '' }
  const ratings: RecallRating[] = ['again', 'hard', 'good', 'easy']
  return Object.fromEntries(ratings.map((rating) => [rating, formatInterval(scheduleRecall(previous, rating, base, now).stability)])) as Record<RecallRating, string>
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}
