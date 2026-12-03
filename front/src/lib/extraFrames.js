import { apiUrl } from '../api/client'
import { CLOCK_STAMP, toSeconds } from './format.js'

// Frames the agent read on demand during the conversation, for the timeline: each slow-motion replay
// (frames.replay) and each closer look (frames.view) is a group with its time range and frames.
// The same stretch read twice shows once (frames are keyed by their address).
export function collectExtras(messages) {
  const groups = []
  const seen = new Set()
  for (const m of messages) {
    for (const part of m.parts || []) {
      if (part.kind !== 'steps') continue
      for (const call of part.calls) {
        const d = call.data
        const isRewind = call.tool === 'player.rewind_slowmo'
        const isReplay = call.tool === 'frames.replay' || (isRewind && d?.fps)
        const isView = (
          call.tool === 'frames.view'
          || call.tool === 'player.step_forward'
          || call.tool === 'player.fast_forward'
          || call.tool === 'player.pause_at'
          || call.tool === 'player.crop_zoom'
          || isRewind
        )
        const kind = isReplay ? 'replay' : isView ? 'view' : null
        if (!kind || !d?.frames?.length) continue
        const times = isReplay ? (d.times || d.secs) : (d.secs || (d.timestamp != null ? [d.timestamp] : d.times))
        const frames = d.frames
          .map((path, i) => ({ src: apiUrl(path), time: Number(times?.[i] ?? d.timestamp ?? d.start), kind }))
          .filter((f) => Number.isFinite(f.time) && !seen.has(f.src))
        if (!frames.length) continue
        frames.forEach((f) => seen.add(f.src))
        groups.push({ id: call.id, kind, start: frames[0].time, end: frames[frames.length - 1].time, frames })
      }
    }
  }
  return groups
}

// Times the answers point at ([01:55], 02:10 …, as the answer text turns them into buttons), for marks
// on the timeline. Keep distinct sub-second citations. Manual replays have no text.
const CITED = new RegExp(`(?<![\\d:])${CLOCK_STAMP.source}(?!\\d|\\.\\d|:\\d)`, 'g')
export function collectCited(messages, duration = null) {
  const counts = new Map()
  for (const m of messages) {
    if (m.role !== 'assistant' || m.status === 'running' || !m.text) continue
    const seen = new Set()
    for (const [, stamp] of m.text.matchAll(CITED)) {
      const t = toSeconds(stamp)
      if (duration != null && t > duration + 1) continue  // a clock-like number, not a moment of the video
      if (seen.has(t)) continue
      seen.add(t)
      counts.set(t, (counts.get(t) || 0) + 1)
    }
  }
  return [...counts].map(([time, n]) => ({ time, n })).sort((a, b) => a.time - b.time)
}
