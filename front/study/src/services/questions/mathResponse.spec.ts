import { describe, expect, it, vi } from 'vitest'
import * as storage from '../db/browserStorage'
import { readQuizDraft } from '../quiz/draft'
import { readAnswer } from './mathDocument'
import { hasMathAnswer, mathResponse } from './mathResponse'

describe('editable mathematical answers', () => {
  const integral = String.raw`由垫片法，$V=\pi\int_0^1(1-x^4)\,dx$。`
  const result = String.raw`\frac{4\pi}{5}`
  const inlineResult = '\\(' + result + '\\)'
  const image = 'data:image/png;base64,AAAA'

  it('restores old calculation drafts in working order and preserves the attachment across further saves', () => {
    const previous = [result, integral, image]
    const merged = mathResponse(previous, 'calculation')
    expect(merged).toEqual(['', integral + '\n' + inlineResult, image])
    expect(mathResponse(merged, 'calculation')).toEqual(merged)
    expect(previous).toEqual([result, integral, image])
    expect(mathResponse(result, 'calculation')).toEqual(['', inlineResult, ''])
    const conclusion = readAnswer(merged[1]).lastChild!.firstChild!
    expect(conclusion.type.name).toBe('math')
    expect(conclusion.attrs).toMatchObject({ latex: result, display: false })
    expect(mathResponse(['', integral], 'calculation')).toEqual(['', integral, ''])
    expect(hasMathAnswer('calculation', ['', integral, ''])).toBe(true)
    expect(hasMathAnswer('calculation', ['', '', image])).toBe(true)
    expect(hasMathAnswer('calculation', ['', '  ', ''])).toBe(false)
  })

  it('allows legacy proof text to be edited in the working field and retains its image', () => {
    expect(mathResponse(integral, 'proof')).toEqual(['', integral, ''])
    const previous = [result, integral, image]
    const normalized = mathResponse(previous, 'proof')
    expect(normalized).toEqual(['', inlineResult + '\n' + integral, image])
    expect(mathResponse(normalized, 'proof')).toEqual(normalized)
    expect(previous).toEqual([result, integral, image])
  })

  it('leaves legacy prose, dates, code and already delimited formulas unchanged', () => {
    for (const text of ['无解', 'No solution', '42', '时间为 2026-12-05', '`x^2`', '$x^2$', inlineResult]) {
      expect(mathResponse(text, 'calculation')).toEqual(['', text, ''])
    }
  })

  it('restores a saved mixed quiz without changing other question answers', async () => {
    const raw = JSON.stringify({
      questions: [{ id: 'q', type: 'calculation' }, { id: 'p', type: 'proof' }, { id: 'b', type: 'blank' }],
      answers: { q: [result, integral, image], p: '旧证明', b: ['甲', '乙'] },
      config: { types: ['calculation', 'proof', 'blank'] },
    })
    const read = vi.spyOn(storage, 'readLocal').mockReturnValue(raw)
    try {
      const draft = await readQuizDraft()
      expect(draft?.answers).toEqual({ q: ['', integral + '\n' + inlineResult, image], p: ['', '旧证明', ''], b: ['甲', '乙'] })
    } finally {
      read.mockRestore()
    }
  })
})
