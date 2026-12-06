import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { EditorView } from 'prosemirror-view'
import { TextSelection } from 'prosemirror-state'
import { undo } from 'prosemirror-history'
import { readAnswer, writeAnswer } from '../services/questions/mathDocument'
import MathEntry from './MathEntry.vue'

// The real custom element's shadow DOM, caret and keyboard are exercised in WebKit.
vi.mock('mathlive', () => {
  class Field extends HTMLElement {
    value = ''
    setValue(next: string) { this.value = next }
    insert() {}
  }
  customElements.define('math-field', Field)
  return { MathfieldElement: Field }
})

let view: EditorView
vi.mock('prosemirror-view', async original => {
  const library = await original<typeof import('prosemirror-view')>()
  return { ...library, EditorView: class extends library.EditorView {
    constructor(...args: ConstructorParameters<typeof library.EditorView>) {
      super(...args)
      view = this
    }
  } }
})

function mountEntry(modelValue: string, maxlength = 12000) {
  return mount(MathEntry, { attachTo: document.body, props: { label: '计算过程', modelValue, maxlength } })
}

describe('mixed prose and math answer', () => {
  it('round trips paragraphs and marked math, while keeping prices, code, and line breaks literal', () => {
    const value = '用 $x$ 计算 $5 元。\n\n写下 \\[\\sqrt{4}\\] 与 `$a$`。\n'
    const doc = readAnswer(value)
    expect(doc.childCount).toBe(4)
    expect(writeAnswer(doc.content)).toBe(value.replace('$x$', '\\(x\\)'))
    expect(readAnswer(writeAnswer(doc.content)).eq(doc)).toBe(true)
    expect(writeAnswer(readAnswer('').content)).toBe('')
  })
  it('inserts at the active position in prose, supports reversal, and preserves external drafts', async () => {
    const wrapper = mountEntry('先算，再验证。')
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
    await wrapper.get('[aria-label="插入圆周率"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['先算\\(\\pi\\)，再验证。'])
    expect(undo(view.state, tr => view.dispatch(tr))).toBe(true)
    expect(writeAnswer(view.state.doc.content)).toBe('先算，再验证。')
    await wrapper.setProps({ modelValue: '另一题\n\\(x^{2}\\)' })
    expect(view.state.doc.lastChild?.lastChild?.attrs.latex).toBe('x^{2}')
    expect(undo(view.state)).toBe(false)
    wrapper.unmount()
  })
  it('wraps a backward selection without losing either side of the text', async () => {
    const wrapper = mountEntry('左4π右')
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4, 2)))
    await wrapper.get('[aria-label="插入分数"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['左\\(\\frac{4π}{\\placeholder{}}\\)右'])
    expect(view.state.selection.from).toBe(3)
    wrapper.unmount()
  })
  it('typesets a just-closed delimiter at the caret and continues in prose', () => {
    const wrapper = mountEntry('故')
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)).insertText('$x^2'))
    expect(view.state.doc.firstChild?.childCount).toBe(1)
    view.dispatch(view.state.tr.insertText('$'))
    expect(view.state.doc.firstChild?.lastChild?.attrs.latex).toBe('x^2')
    view.dispatch(view.state.tr.insertText('成立'))
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['故\\(x^2\\)成立'])
    wrapper.unmount()
  })
  it('keeps a composed TeX sequence as text until composition ends', async () => {
    const wrapper = mountEntry('')
    const composing = vi.spyOn(view, 'composing', 'get').mockReturnValue(true)
    view.dispatch(view.state.tr.insertText('$x$'))
    expect(view.state.doc.firstChild?.lastChild?.isText).toBe(true)
    composing.mockRestore()
    view.dom.dispatchEvent(new Event('compositionend', { bubbles: true }))
    await Promise.resolve()
    expect(view.state.doc.firstChild?.lastChild?.attrs.latex).toBe('x')
    wrapper.unmount()
  })
  it('supports inserting a fraction before focusing the empty page', async () => {
    const wrapper = mountEntry('')
    await wrapper.get('[aria-label="插入分数"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['\\(\\frac{\\placeholder{}}{\\placeholder{}}\\)'])
    wrapper.unmount()
  })
  it('reads text only on paste, including multiline mixed math, and preserves surrounding prose', () => {
    const wrapper = mountEntry('前后')
    const dom = wrapper.get('[role=textbox]').element as HTMLElement
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)))
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: {
      getData: (type: string) => type === 'text/plain' ? '字\n$y$<img>' : '<img src=x onerror="bad()">',
      files: [],
    } })
    dom.dispatchEvent(event)
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['前字\n\\(y\\)<img>后'])
    expect(dom.querySelector('img:not(.ProseMirror-separator)')).toBeNull()
    wrapper.unmount()
  })
  it('blocks an oversized formula or disabled edits, while permitting shortening an old oversized answer', async () => {
    const wrapper = mountEntry('超长旧答案', 2)
    const dom = wrapper.get('[role=textbox]').element as HTMLElement
    await wrapper.get('[aria-label="插入分数"]').trigger('click')
    expect(wrapper.get('[role=alert]').text()).toContain('2')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    view.dispatch(view.state.tr.delete(1, 2))
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['长旧答案'])
    await wrapper.setProps({ disabled: true })
    expect(dom.getAttribute('contenteditable')).toBe('false')
    expect(wrapper.get('button').attributes('disabled')).toBe('')
    view.dispatch(view.state.tr.delete(1, 2))
    expect(writeAnswer(view.state.doc.content)).toBe('长旧答案')
    wrapper.unmount()
  })
})
