import { describe, expect, it } from 'vitest'
import type { KnowledgePoint, ParsedQuestion, QuestionReviewStat } from '../../types'
import { ForceSimulation, LABEL_CENTER, LABEL_HEIGHT, labelWidthFor } from './forceLayout'
import { computeMastery, graphMetrics, recitationQueue } from './mastery'
import { previewIntervals, retrievability, scheduleRecall } from './recall'
import {
  advanceSpiralDeck,
  buildSpiralClozeBlock,
  checkSpiralBlank,
  createSpiralDeck,
  currentSpiralItem,
  maskKnowledgeText,
  spiralBlankHint,
  spiralCounts,
} from './recitation'

const DAY = 86_400_000
const base = { id: 's::k1', studySetId: 's', knowledgeId: 'k1' }

function point(id: string, extra: Partial<KnowledgePoint> = {}): KnowledgePoint {
  return { id, title: id, chapter: 'c', summary: `${id} summary`, keyPoints: [], terms: [], importance: 2, prerequisites: [], related: [], ...extra }
}

function question(id: string, knowledgeIds: string[]): ParsedQuestion {
  return { id, type: 'choice', stem: id, options: [], answer: 'A', raw: id, confidence: 1, warnings: [], enabled: true, knowledgeIds }
}

function stat(questionId: string, lastScore: number, correct: number, attempts: number): QuestionReviewStat {
  return { id: questionId, studySetId: 's', questionId, attempts, correctCount: correct, reviewCount: 0, wrongCount: attempts - correct,
    correctStreak: correct, lastStatus: lastScore === 1 ? 'correct' : 'wrong', lastScore, lastAttemptAt: 1, updatedAt: 1 }
}

describe('spaced recall', () => {
  it('recall probability is 90% exactly one stability later', () => {
    expect(retrievability({ stability: 4, lastReviewedAt: 0 }, 4 * DAY)).toBeCloseTo(0.9, 5)
  })

  it('grows stability on success and shrinks it on a lapse', () => {
    const first = scheduleRecall(undefined, 'good', base, 0)
    const later = scheduleRecall(first, 'good', base, first.dueAt)
    expect(later.stability).toBeGreaterThan(first.stability * 1.8)
    const lapse = scheduleRecall(later, 'again', base, later.dueAt)
    expect(lapse.stability).toBeLessThan(later.stability)
    expect(lapse.lapses).toBe(1)
    expect(lapse.stability).toBeLessThanOrEqual(1)
  })

  it('previews increasing intervals across ratings', () => {
    const preview = previewIntervals(undefined, 0)
    expect(preview.again).toBe('6时')
    expect(preview.easy).toBe('7天')
  })
})

describe('mastery model', () => {
  it('marks points without evidence as unseen and shrinks a single answer toward 0.5', () => {
    const points = [point('k1'), point('k2')]
    const mastery = computeMastery(points, [question('q1', ['k1'])], [stat('q1', 1, 1, 1)], [], 0)
    expect(mastery.get('k2')?.level).toBe('unseen')
    expect(mastery.get('k1')?.mastery).toBeCloseTo(0.75)
  })

  it('blends quiz and recall evidence and reports graph metrics', () => {
    const points = [point('k1', { importance: 3 }), point('k2', { prerequisites: ['k1'] })]
    const recall = scheduleRecall(undefined, 'easy', { ...base }, 0)
    const questions = [question('q1', ['k2']), question('q2', ['k2'])]
    const mastery = computeMastery(points, questions, [stat('q1', 1, 3, 3), stat('q2', 1, 2, 2)], [recall], 0)
    expect(mastery.get('k1')?.level).toBe('solid')
    const metrics = graphMetrics(points, mastery, [recall], 0)
    expect(metrics.explored).toBe(2)
    expect(metrics.prerequisiteGaps).toBe(0)
    expect(metrics.retention7d).toBeCloseTo(0.9, 1)
  })

  it('puts due recitations ahead of new and settled points', () => {
    const points = [point('fresh', { importance: 3 }), point('k1'), point('settled')]
    const due = scheduleRecall(undefined, 'hard', base, 0)
    const settled = scheduleRecall(undefined, 'easy', { ...base, id: 's::settled', knowledgeId: 'settled' }, 0)
    const queue = recitationQueue(points, new Map(), [due, settled], 2 * DAY)
    expect(queue.map((item) => item.id)).toEqual(['k1', 'fresh', 'settled'])
  })
})

describe('recitation masking', () => {
  it('hides more terms as memory strengthens', () => {
    const text = '归一化把特征缩放到区间，对异常值敏感，依赖最大最小值'
    const terms = ['归一化', '异常值', '最大最小值']
    const weak = maskKnowledgeText(text, terms, 0.2).filter((piece) => piece.hidden)
    const strong = maskKnowledgeText(text, terms, 1).filter((piece) => piece.hidden)
    expect(weak).toHaveLength(1)
    expect(strong.map((piece) => piece.text)).toEqual(['归一化', '异常值', '最大最小值'])
  })

  it('caps blanks when terms repeat', () => {
    const text = Array.from({ length: 5 }, () => '均值与方差').join('，') + '，标准差'
    const hidden = maskKnowledgeText(text, ['均值', '方差', '标准差'], 1).filter((piece) => piece.hidden)
    expect(hidden.length).toBeLessThanOrEqual(7)
    expect(hidden.length).toBeGreaterThan(0)
  })
})

describe('force layout', () => {
  it('is deterministic and separates overlapping nodes', () => {
    const nodes = ['a', 'b', 'c'].map((id) => ({ id, radius: 10, group: 'g' }))
    const links = [{ source: 'a', target: 'b', strength: 1 }, { source: 'b', target: 'missing', strength: 1 }]
    const first = new ForceSimulation(nodes, links)
    const second = new ForceSimulation(nodes, links)
    first.run(200)
    second.run(200)
    expect(first.links).toHaveLength(1)
    expect(first.node('a')?.x).toBeCloseTo(second.node('a')!.x)
    const [a, b] = [first.node('a')!, first.node('b')!]
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(40)
  })

  it('moves nodes apart until their wide labels and circles no longer overlap', () => {
    // Two titles side by side: the circles are clear of each other, the labels under them are not.
    const nodes = ['a', 'b', 'c'].map((id) => ({ id, radius: 10, group: 'g', labelWidth: labelWidthFor('短视频是双刃剑的利与弊') }))
    const start = new Map([['a', { x: 0, y: 0 }], ['b', { x: 120, y: 4 }], ['c', { x: 60, y: 30 }]])
    const sim = new ForceSimulation(nodes, [], start)
    sim.run(400)
    const boxes = sim.nodes.flatMap((node) => [
      { id: node.id, x: node.x, y: node.y + node.radius + LABEL_CENTER, w: node.labelWidth ?? 0, h: LABEL_HEIGHT },
      { id: node.id, x: node.x, y: node.y, w: node.radius * 2, h: node.radius * 2 },
    ])
    for (const one of boxes) {
      for (const two of boxes) {
        if (one.id >= two.id) continue
        const apart = Math.abs(one.x - two.x) >= (one.w + two.w) / 2 || Math.abs(one.y - two.y) >= (one.h + two.h) / 2
        expect(apart, `${one.id} and ${two.id} overlap`).toBe(true)
      }
    }
  })

  it('measures a label by its characters: CJK at the font size, Latin narrower', () => {
    expect(labelWidthFor('人工智能')).toBeGreaterThan(labelWidthFor('AI use'))
    expect(labelWidthFor('人工智能')).toBeGreaterThanOrEqual(4 * 13)
  })
})

describe('Eudic-style spiral flashcard-to-cloze deck', () => {
  it('loops a recognized flashcard back as a fill-in-the-blank card after 2-3 intervening cards', () => {
    let deck = createSpiralDeck(['c1', 'c2', 'c3', 'c4', 'c5'])
    expect(currentSpiralItem(deck)).toEqual({ id: 'c1', stage: 'learn', attempts: 0 })

    // Recognize c1 -> scheduled 3 cards later as 'cloze' (after c2, c3, c4)
    deck = advanceSpiralDeck(deck, 'recognized', 3)
    expect(currentSpiralItem(deck)?.id).toBe('c2')
    expect(spiralCounts(deck)).toEqual({ total: 5, mastered: 0, pendingCloze: 1, pendingLearn: 4 })

    deck = advanceSpiralDeck(deck, 'recognized', 3) // c2 -> after 3 cards
    expect(currentSpiralItem(deck)?.id).toBe('c3')
    deck = advanceSpiralDeck(deck, 'recognized', 3) // c3 -> after 3 cards
    expect(currentSpiralItem(deck)?.id).toBe('c4')
    deck = advanceSpiralDeck(deck, 'recognized', 3) // c4 -> after 3 cards

    // Now c1 reappears in 'cloze' stage!
    expect(currentSpiralItem(deck)).toEqual({ id: 'c1', stage: 'cloze', attempts: 1 })

    // Missing c1 re-queues it 2 cards later still in 'cloze' stage
    deck = advanceSpiralDeck(deck, 'cloze_failed')
    expect(deck.masteredIds).toEqual([])

    // Passing a cloze card marks it mastered
    while (currentSpiralItem(deck) && currentSpiralItem(deck)!.stage !== 'cloze') {
      deck = advanceSpiralDeck(deck, 'master_now')
    }
    const targetId = currentSpiralItem(deck)!.id
    deck = advanceSpiralDeck(deck, 'cloze_passed')
    expect(deck.masteredIds).toContain(targetId)
  })

  it('builds structured cloze blanks even when explicit terms are sparse and checks answers tolerantly', () => {
    const block = buildSpiralClozeBlock(point('k_ai', {
      title: '人工智能的恰当使用',
      chapter: '四级写作',
      summary: '要求写一篇短文表达观点。',
      keyPoints: ['范文立场：we should welcome benefits while staying aware of potential problems'],
      terms: [],
    }))
    expect(block.answers.length).toBeGreaterThan(0)
    expect(block.answers.length).toBeLessThanOrEqual(3)
    expect(checkSpiralBlank('Potential   Problems!', 'potential problems')).toBe(true)
    expect(checkSpiralBlank('wrong phrase', 'potential problems')).toBe(false)
    expect(spiralBlankHint('potential problems')).toMatch(/^p·+\s+p·+$/)
  })
})
