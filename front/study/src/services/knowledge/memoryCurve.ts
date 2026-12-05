import type { KnowledgePoint, KnowledgeStat } from '../../types'
import { retrievability } from './recall'

const DAY = 86_400_000

export type CurvePoint = { x: number; y: number }
export type CurveMarker = { x: number; y: number; label: string }

/**
 * Average predicted recall of the given points over the next `days` days, with one marker per
 * point at its next review (where its own curve meets the 90% line).
 */
export function memoryCurve(stats: KnowledgeStat[], points: KnowledgePoint[], days = 30, now = Date.now()) {
  if (!stats.length) return { series: [] as CurvePoint[], markers: [] as CurveMarker[] }
  const steps = days * 4
  const series = Array.from({ length: steps + 1 }, (_, step) => {
    const at = now + (step / 4) * DAY
    return { x: step / 4, y: stats.reduce((sum, stat) => sum + retrievability(stat, at), 0) / stats.length }
  })
  const titles = new Map(points.map((point) => [point.id, point.title]))
  const markers = stats
    .map((stat) => ({ x: Math.max(0, (stat.dueAt - now) / DAY), label: titles.get(stat.knowledgeId) ?? '知识点' }))
    .filter((marker) => marker.x <= days)
    .map((marker) => ({ ...marker, y: series[Math.min(series.length - 1, Math.round(marker.x * 4))].y }))
  return { series, markers }
}

export function dayLabel(days: number) {
  if (days < 1 / 24) return '现在'
  if (days < 1) return `${Math.round(days * 24)} 小时后`
  return `${Math.round(days)} 天后`
}
