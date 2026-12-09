import { fmtClock } from './format.js'

// A transcript line as the panel shows it: the corrected text, its clock, and — when the tutorial
// glossary replaced a word (#168) — the original phrase and the from→to replacements, so a user can
// see exactly where a line was corrected. Segments without a time or text are skipped.
export function transcriptLines(transcript) {
  const segments = Array.isArray(transcript?.segments) ? transcript.segments : []
  return segments
    .filter((segment) => Number.isFinite(segment?.start) && segment.start >= 0
      && typeof segment.text === 'string' && segment.text.trim())
    .map((segment) => {
      const corrections = Array.isArray(segment.corrections)
        ? segment.corrections.filter((item) => item && typeof item.from === 'string' && typeof item.to === 'string')
        : []
      const original = typeof segment.original_text === 'string' && segment.original_text.trim() ? segment.original_text : ''
      return { start: segment.start, clock: fmtClock(segment.start), text: segment.text, original, corrections }
    })
}

// The replacements on one line, e.g. "boolean modifier → BooleanModifier"; empty when nothing changed.
export function correctionSummary(line) {
  if (!line?.corrections?.length) return ''
  return line.corrections.map((item) => `${item.from} → ${item.to}`).join('，')
}
