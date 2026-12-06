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

it('keeps commands available for repeated use inside the same dialog', async () => {
  const dialog = document.createElement('dialog')
  dialog.open = true
  document.body.append(dialog)
  const call = vi.fn()
  const wrapper = mount(StudyFilter, {
    attachTo: dialog,
    props: { label: '模型用途', placeholder: '分配用途', modelValue: '', options: [{ value: 'generate', label: '出题' }], 'onUpdate:modelValue': call },
  })
  try {
    const trigger = wrapper.get('button')
    vi.spyOn(trigger.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 80, 120, 34))
    expect(dialog.querySelector('[role=option]')).toBeNull()
    for (let i = 0; i < 2; i++) {
      await trigger.trigger('click')
      expect(dialog.querySelector('[role=listbox]')).toBeTruthy()
      const option = dialog.querySelector<HTMLElement>('[role=option]')!
      option.click()
      await nextTick()
      expect(trigger.text()).toBe('分配用途')
    }
    expect(call.mock.calls).toEqual([['generate'], ['generate']])
  } finally { wrapper.unmount() }
})

it('emits numeric page selections and closes immediately when disabled', async () => {
  const wrapper = mount(StudyFilter, {
    props: { label: '页', modelValue: 1, options: [{ value: 1, label: '第 1 页' }, { value: 2, label: '第 2 页' }] }, attachTo: document.body,
  })
  try {
    const trigger = wrapper.get('button')
    vi.spyOn(trigger.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 80, 120, 34))
    await trigger.trigger('keydown', { key: 'End' })
    await trigger.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toEqual([[2]])
    await trigger.trigger('click')
    await wrapper.setProps({ disabled: true })
    expect(trigger.element.disabled).toBe(true)
    expect(document.querySelector('[role=listbox]')).toBeNull()
  } finally { wrapper.unmount() }
})
