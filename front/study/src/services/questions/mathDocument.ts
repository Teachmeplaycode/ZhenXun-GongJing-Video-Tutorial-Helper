import { Fragment, Schema, type Node as DocNode } from 'prosemirror-model'
import { studyMathParts } from './mathText'

export const answerSchema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    text: { group: 'inline' },
    math: {
      inline: true, group: 'inline', atom: true,
      attrs: { latex: {}, display: { default: false } },
      toDOM: node => ['span', {}, formatFormula(node)],
    },
  },
})

function formatFormula(node: DocNode) {
  const latex = node.attrs.latex as string
  if (!latex) return ''
  return node.attrs.display ? '\\[' + latex + '\\]' : '\\(' + latex + '\\)'
}

export function readAnswer(value: string) {
  const paragraphs: DocNode[] = []
  let line: DocNode[] = []
  for (const part of studyMathParts(value.replace(/\r\n?/g, '\n'), false, false)) {
    if (part.type === 'math') {
      line.push(answerSchema.nodes.math!.create({ latex: part.text, display: part.display === true }))
      continue
    }
    const lines = part.text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) {
        paragraphs.push(answerSchema.nodes.paragraph!.create(null, line))
        line = []
      }
      if (lines[i]) line.push(answerSchema.text(lines[i]!))
    }
  }
  paragraphs.push(answerSchema.nodes.paragraph!.create(null, line))
  return answerSchema.topNodeType.create(null, paragraphs)
}

export function writeAnswer(content: Fragment) {
  return content.textBetween(0, content.size, '\n', formatFormula)
}

// Keep a map from persisted-text offsets to ProseMirror positions. A paragraph break has
// different widths in the two models, and an existing formula occupies just one editor unit.
export function typesetEnteredMath(state: import('prosemirror-state').EditorState) {
  const literal: { start: number; end: number; pos: number }[] = []
  let source = ''
  state.doc.forEach((paragraph, pos, index) => {
    if (index) source += '\n'
    paragraph.forEach((child, offset) => {
      if (child.isText) {
        const start = source.length
        source += child.text
        literal.push({ start, end: source.length, pos: pos + 1 + offset })
      } else {
        source += formatFormula(child)
      }
    })
  })
  const tr = state.tr
  if (!/\$|\\\\[)\]]/.test(source)) return tr
  const parts = studyMathParts(source, false, false)
  for (const part of parts.reverse()) {
    if (part.type !== 'math') continue
    const first = literal.find(span => span.start <= part.start && part.start < span.end)
    const last = literal.find(span => span.start < part.end && part.end <= span.end)
    if (!first || !last) continue
    const from = first.pos + part.start - first.start
    const to = last.pos + part.end - last.start
    let alreadyTypeset = false
    state.doc.nodesBetween(from, to, node => { if (node.type === answerSchema.nodes.math) alreadyTypeset = true })
    if (!alreadyTypeset) tr.replaceWith(from, to, answerSchema.nodes.math!.create({ latex: part.text, display: part.display === true }))
  }
  return tr
}
