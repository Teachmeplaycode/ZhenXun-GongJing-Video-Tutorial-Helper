import { EditorState } from '@codemirror/state'
import { indentRange, indentUnit } from '@codemirror/language'
import { cpp } from '@codemirror/lang-cpp'
import type { CodeLanguage } from '../../types'

export const INDENT = '    '

/** Whitespace-only cleanup that never changes what a program means. */
export function normalizeWhitespace(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const indent = line.match(/^[ \t]*/)![0]
    return indent.replace(/\t/g, INDENT) + line.slice(indent.length).replace(/[ \t]+$/, '')
  })
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '')
  return text.trim() ? text.replace(/\n*$/, '\n') : ''
}

/**
 * Python indentation is syntax, so it is only rescaled, never inferred: a file indented with
 * 2 or 3 spaces becomes 4-space indented. Files with bracket continuation lines are left alone,
 * because those lines are often aligned to an opening bracket rather than to an indent level.
 */
export function rescalePythonIndent(source: string): string {
  const lines = source.split('\n')
  let depth = 0
  const widths: number[] = []
  for (const line of lines) {
    const code = line.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '').replace(/#.*$/, '')
    if (line.trim()) {
      if (depth > 0) return source
      const width = line.match(/^ */)![0].length
      if (width) widths.push(width)
    }
    for (const char of code) {
      if ('([{'.includes(char)) depth += 1
      else if (')]}'.includes(char)) depth = Math.max(0, depth - 1)
    }
  }
  if (!widths.length) return source
  const unit = widths.reduce(gcd)
  if (unit === 4 || unit < 2 || widths.some((width) => width % unit)) return source
  return lines.map((line) => {
    const width = line.match(/^ */)![0].length
    return line.trim() ? ' '.repeat((width / unit) * 4) + line.slice(width) : line
  }).join('\n')
}

/** C++ is re-indented from its syntax tree, the way an editor's "reindent" command works. */
export function reindentCpp(source: string): string {
  const state = EditorState.create({ doc: source, extensions: [cpp(), indentUnit.of(INDENT), EditorState.tabSize.of(4)] })
  return state.update({ changes: indentRange(state, 0, state.doc.length) }).state.doc.toString()
}

export function formatCode(language: CodeLanguage, source: string): string {
  const clean = normalizeWhitespace(source)
  return language === 'cpp' ? reindentCpp(clean) : rescalePythonIndent(clean)
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a
}
