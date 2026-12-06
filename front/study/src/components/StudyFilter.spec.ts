import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import StudyFilter from './StudyFilter.vue'

const options = [{ value: '', label: '全部' }, { value: 'a', label: '章节 A' }, { value: 'b', label: '章节 B' }]
function render() {
  const wrapper = mount(StudyFilter, { props: { label: '章节', modelValue: 'a', options }, attachTo: document.body })
  vi.spyOn(wrapper.get('button').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 40, 120, 42))
  return wrapper
}
afterEach(() => { document.body.replaceChildren() })

it('previews a choice with the keyboard, cancels, then commits without leaving the trigger', async () => {
  const wrapper = render()
  try {
    const combo = wrapper.get('[role="combobox"]')
    await combo.trigger('keydown', { key: 'ArrowDown' })
    const box = document.querySelector('[role="listbox"]')!
    expect(box.id).toBe(combo.attributes('aria-controls'))
    expect(box.children[1].getAttribute('aria-selected')).toBe('true')
    await combo.trigger('keydown', { key: 'End' })
    expect(combo.attributes('aria-activedescendant')).toBe(box.children[2].id)
    await combo.trigger('keydown', { key: 'Escape' })
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await combo.trigger('keydown', { key: 'Enter' })
    await combo.trigger('keydown', { key: 'Home' })
    await combo.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['']])
    expect(document.activeElement).toBe(combo.element)
  } finally { wrapper.unmount() }
})

it('closes on an outside pointer, or Tab, without changing the chosen filter', async () => {
  const wrapper = render()
  try {
    const combo = wrapper.get('button')
    await combo.trigger('click')
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(combo.attributes('aria-expanded')).toBe('false')
    await combo.trigger('click')
    await combo.trigger('keydown', { key: 'Tab' })
    expect(combo.attributes('aria-expanded')).toBe('false')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  } finally { wrapper.unmount() }
})
