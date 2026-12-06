import { describe, expect, it } from 'vitest'
import { mathResponse } from './mathResponse'

describe('editable mathematical answers', () => {
  const integral = String.raw`由垫片法，$V=\pi\int_0^1(1-x^4)\,dx$。`
  const result = String.raw`\frac{4\pi}{5}`
  const image = 'data:image/png;base64,AAAA'

  it('round-trips the exact result, mixed prose, and optional handwritten work', () => {
    expect(mathResponse([result, integral, image], 'calculation')).toEqual([result, integral, image])
    expect(mathResponse(result, 'calculation')).toEqual([result, '', ''])
  })

  it('allows legacy proof text to be edited in the working field and retains its image', () => {
    expect(mathResponse(integral, 'proof')).toEqual(['', integral, ''])
    const previous = [result, integral, image]
    const normalized = mathResponse(previous, 'proof')
    expect(normalized).toEqual(['', result + '\n' + integral, image])
    expect(mathResponse(normalized, 'proof')).toEqual(normalized)
    expect(previous).toEqual([result, integral, image])
  })
})
