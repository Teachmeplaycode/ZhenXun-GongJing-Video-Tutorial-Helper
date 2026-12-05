import { describe, expect, it } from 'vitest'
import { formatCode, normalizeWhitespace, rescalePythonIndent } from './formatCode'

describe('code formatting', () => {
  it('cleans whitespace without touching code', () => {
    expect(normalizeWhitespace('\n\nx = 1   \n\n\n\n\tprint(x)\t\n')).toBe('x = 1\n\n    print(x)\n')
    expect(normalizeWhitespace('   \n')).toBe('')
  })

  it('rescales 2-space python to 4 spaces but keeps meaning', () => {
    const source = 'def f(x):\n  if x:\n    return 1\n  return 0\n'
    expect(rescalePythonIndent(source)).toBe('def f(x):\n    if x:\n        return 1\n    return 0\n')
    expect(formatCode('python', 'def f():\n\treturn 1')).toBe('def f():\n    return 1\n')
  })

  it('leaves python alone when it cannot rescale safely', () => {
    const aligned = 'values = foo(1,\n             2)\nif values:\n  print(values)\n'
    expect(rescalePythonIndent(aligned)).toBe(aligned)
    const mixed = 'if a:\n  x = 1\n   y = 2\n'
    expect(rescalePythonIndent(mixed)).toBe(mixed)
  })

  it('reindents c++ from its syntax', () => {
    const source = 'int main(){\nint x=0;\nif(x){\nx++;\n}\nreturn 0;\n}'
    expect(formatCode('cpp', source)).toBe('int main(){\n    int x=0;\n    if(x){\n        x++;\n    }\n    return 0;\n}\n')
  })
})
