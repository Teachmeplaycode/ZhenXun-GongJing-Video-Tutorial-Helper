import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import type { QuizSettings } from '../frameSeekBridge'
import StudyQuizSettings from './StudyQuizSettings.vue'

function settings(): QuizSettings {
  return {
    preferences: { sources: ['video-1'], types: ['single_choice'], model: 'frameseek', count: '8' },
    sourceOptions: [...Array.from({ length: 9 }, (_, index) => ({ id: `video-${index + 1}`, title: `课程 ${index + 1}` })),
      { id: 'bank', title: '当前题库' }],
    models: [{ id: 'recall-api', label: '云端 API', model: '', configured: false }],
  }
}

it('preserves a draft as the configured model status refreshes', async () => {
  const original = settings()
  const wrapper = mount(StudyQuizSettings, { props: { settings: original } })
  await wrapper.get('input[value="video-2"]').setValue(true)
  await wrapper.get('input[value="multiple_choice"]').setValue(true)
  await wrapper.get('input[value="recall-api"]').setValue(true)
  await wrapper.get('input[type="number"]').setValue('12')
  await wrapper.setProps({ settings: { ...original, models: [{ ...original.models[0], model: 'gpt-5-mini', configured: true }] } })
  expect(wrapper.text()).toContain('gpt-5-mini')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('apply')).toEqual([[{
    sources: ['video-1', 'video-2'], types: ['single_choice', 'multiple_choice'], model: 'recall-api', count: '12',
  }]])
  wrapper.unmount()
})

it('limits the number of historical conversations but keeps the current bank selectable', async () => {
  const original = settings()
  original.preferences.sources = original.sourceOptions.slice(0, 8).map(({ id }) => id)
  const wrapper = mount(StudyQuizSettings, { props: { settings: original } })
  expect(wrapper.get<HTMLInputElement>('input[value="video-9"]').element.disabled).toBe(true)
  expect(wrapper.get<HTMLInputElement>('input[value="bank"]').element.disabled).toBe(false)
  await wrapper.get('input[value="bank"]').setValue(true)
  await wrapper.get('input[type="number"]').setValue('31')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('apply')).toBeUndefined()
  await wrapper.get('input[type="number"]').setValue('30')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('apply')).toEqual([[{ ...original.preferences, sources: [...original.preferences.sources, 'bank'], count: '30' }]])
  wrapper.unmount()
})

it('renders and emits domain-specific question types across programming, translation, and practice', async () => {
  const original = settings()
  const wrapper = mount(StudyQuizSettings, { props: { settings: original } })
  for (const slug of ['code_debug', 'en_to_zh', 'case_analysis']) {
    await wrapper.get(`input[value="${slug}"]`).setValue(true)
  }
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('apply')).toEqual([[{
    ...original.preferences,
    types: ['single_choice', 'code_debug', 'en_to_zh', 'case_analysis'],
  }]])
  wrapper.unmount()
})

it('supports switching between material-only and authoritative-first source modes', async () => {
  const original = settings()
  const wrapper = mount(StudyQuizSettings, { props: { settings: original } })
  await wrapper.get('input[name="study-source-mode"][value="prefer_authoritative"]').setValue(true)
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('apply')).toEqual([[{
    ...original.preferences,
    sourceMode: 'prefer_authoritative',
  }]])
  wrapper.unmount()
})
