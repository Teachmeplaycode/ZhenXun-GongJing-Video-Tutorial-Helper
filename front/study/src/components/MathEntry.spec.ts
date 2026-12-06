import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import MathEntry from './MathEntry.vue'
import MathAnswerFields from './MathAnswerFields.vue'

afterEach(() => { document.body.replaceChildren() })

function mountEntry(value: string, options: { multiline?: boolean; disabled?: boolean; maxlength?: number } = {}) {
  return mount(MathEntry, { attachTo: document.body,
    props: { label: '计算过程', maxlength: 9500, modelValue: value, ...options } })
}

describe('math answer entry', () => {
  it('uses structured fraction fields and inserts at the chosen selection', async () => {
    const wrapper = mountEntry('V=4')
    const input = wrapper.get('input')
    input.element.focus()
    input.element.setSelectionRange(2, 3)
    await wrapper.get('button').trigger('click')
    const args = wrapper.findAll('.math-entry__params input')
    expect((args[0]!.element as HTMLInputElement).value).toBe('4')
    await args[0]!.setValue('4\\pi')
    await args[1]!.setValue('5')
    await args[1]!.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['V=\\frac{4\\pi}{5}']])
    expect(input.element).toBe(document.activeElement)
    expect(input.element.selectionStart).toBe(input.element.value.length)
    wrapper.unmount()
  })

  it.each([
    ['由面积可知。', 1, 1, '由$\\sqrt{x}$面积可知。'],
    ['令 $x + y$ 成立', 3, 4, '令 $\\sqrt{x} + y$ 成立'],
    ['令 $x$ 成立', 2, 5, '令 $\\sqrt{x}$ 成立'],
    ['步骤2', 2, 2, '步骤\\(\\sqrt{x}\\)2'],
  ] as const)('preserves surrounding prose and formula boundaries in %s', async (value, start, end, answer) => {
    const wrapper = mountEntry(value, { multiline: true })
    const field = wrapper.get('textarea')
    field.element.focus()
    field.element.setSelectionRange(start, end)
    await wrapper.get('button').trigger('click')
    await wrapper.get('button[aria-label="根号"]').trigger('click')
    await wrapper.get('.math-entry__apply button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[answer]])
    await wrapper.setProps({ modelValue: answer })
    expect(wrapper.find('.math-entry__preview .katex').exists()).toBe(true)
    wrapper.unmount()
  })

  it('supports a definite integral and preserves the text after cancelling or exceeding the limit', async () => {
    const wrapper = mountEntry('v', { maxlength: 8 })
    const input = wrapper.get('input')
    input.element.setSelectionRange(1, 1)
    await wrapper.get('button').trigger('click')
    await wrapper.get('button[aria-label="定积分"]').trigger('click')
    expect(wrapper.findAll('.math-entry__params input')).toHaveLength(4)
    await wrapper.get('.math-entry__apply button').trigger('click')
    expect(wrapper.get('[role="alert"]').text()).toContain('超过 8 字')
    await wrapper.get('.math-entry__panel').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('.math-entry__panel').exists()).toBe(false)
    expect(input.element).toBe(document.activeElement)
    await wrapper.setProps({ disabled: true })
    expect(input.element.disabled).toBe(true)
    expect(wrapper.get('button').element.disabled).toBe(true)
    wrapper.unmount()
  })

  it('keeps a handwritten attachment and old proof draft when editing the working', async () => {
    const photo = 'data:image/jpeg;base64,AQID'
    const wrapper = mount(MathAnswerFields, { props: { type: 'proof', modelValue: ['已有证明', '', photo] } })
    expect(wrapper.get('textarea').element.value).toBe('已有证明')
    await wrapper.get('textarea').setValue('已有证明，故 $a=b$。')
    expect(wrapper.emitted('update:modelValue')).toEqual([[['', '已有证明，故 $a=b$。', photo]]])
    expect(wrapper.get('.math-photo img').attributes('src')).toBe(photo)
    wrapper.unmount()
  })
})
