import type { DocumentTextEdit } from '../../types'

const lineKey = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ')

/** Apply checked source edits only where the same original lines occur together once. */
export function applyDocumentTextEdits(text: string, edits: DocumentTextEdit[]) {
  const lines = text.split('\n')
  let unmatched = 0
  for (const { before, after } of edits) {
    const expected = before.map(lineKey).filter(Boolean)
    const source = lines.map((line, index) => ({ key: lineKey(line), index })).filter(({ key }) => key)
    const matches = expected.length ? source.flatMap((line, start) =>
      line.key === expected[0] && expected.every((key, i) => source[start + i]?.key === key)
        ? [[line.index, source[start + expected.length - 1].index]] : []) : []
    if (matches.length !== 1) {
      unmatched++
      continue
    }
    const [start, end] = matches[0]
    lines.splice(start, end - start + 1, ...after)
  }
  return { text: lines.join('\n'), unmatched }
}
