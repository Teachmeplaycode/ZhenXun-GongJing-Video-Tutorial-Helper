import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import QuestionEditor from './QuestionEditor.vue'
import { validateQuestionBankFormulas } from '../services/questions/mathText'
import type { ParsedQuestion } from '../types'

function makeQuestion(overrides: Partial<ParsedQuestion> = {}): ParsedQuestion {
  return {
    id: 'q-1',
    type: 'calculation',
    stem: '设平面图形 $D$ 由曲线 $y=x^2$、直线 $x=0$、$x=1$ 以及 $x$ 轴围成。求 $D$ 绕 $x$ 轴旋转一周所得旋转体的体积 $V$。',
    options: [],
    answer: '$V=\\pi\\int_0^1(x^2)^2\\,dx=\\pi\\int_0^1 x^4\\,dx=\\pi\\cdot\\dfrac{1}{5}=\\dfrac{\\pi}{5}$',
    explanation: '由圆盘法，微元体积 $dV=\\pi x^4\\,dx$，累加得 $V=\\dfrac{\\pi}{5}$。',
    raw: '',
    confidence: 1,
    warnings: [],
    enabled: true,
    ...overrides,
  }
}

describe('QuestionEditor math formula preview', () => {
  it('renders formulas directly by default and toggles to editable textareas via the edit button', async () => {
    const wrapper = mount(QuestionEditor, {
      props: { question: makeQuestion(), index: 0, canMergeNext: false },
    })

    // Default mode renders KaTeX directly without duplicate textareas.
    const stemView = wrapper.find('[aria-label="题干公式视图"]')
    const answerView = wrapper.find('[aria-label="标准答案公式视图"]')
    const explanationView = wrapper.find('[aria-label="解析公式视图"]')

    expect(stemView.exists()).toBe(true)
    expect(stemView.findAll('.katex').length).toBeGreaterThanOrEqual(4)
    expect(answerView.exists()).toBe(true)
    expect(answerView.findAll('.katex').length).toBeGreaterThanOrEqual(1)
    expect(explanationView.exists()).toBe(true)
    expect(explanationView.findAll('.katex').length).toBeGreaterThanOrEqual(2)
    expect(wrapper.find('textarea[id^="standard-answer-"]').exists()).toBe(false)

    // Clicking the bottom-right Edit button switches to editable textareas with live preview.
    const editBtn = wrapper.find('.editor-toggle-btn')
    expect(editBtn.text()).toContain('编辑')
    await editBtn.trigger('click')

    expect(wrapper.find('textarea[id^="standard-answer-"]').exists()).toBe(true)
    expect((wrapper.find('textarea[id^="standard-answer-"]').element as HTMLTextAreaElement).value).toContain('\\dfrac{\\pi}{5}')
    expect(wrapper.find('[aria-label="标准答案公式预览"]').findAll('.katex').length).toBeGreaterThanOrEqual(1)
    expect(editBtn.text()).toContain('完成编辑')

    await editBtn.trigger('click')
    expect(wrapper.find('textarea[id^="standard-answer-"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="标准答案公式视图"]').exists()).toBe(true)
  })

  it('keeps plain text questions directly editable without formula preview boxes', () => {
    const wrapper = mount(QuestionEditor, {
      props: {
        question: makeQuestion({
          type: 'short',
          stem: '简述圆盘法求旋转体体积的基本步骤。',
          answer: '确定积分区间与旋转半径，写出微元体积再积分。',
          explanation: '先画草图确定上下限。',
        }),
        index: 0,
        canMergeNext: false,
      },
    })

    expect(wrapper.find('textarea[id^="standard-answer-"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="题干公式视图"]').exists()).toBe(false)
    expect(wrapper.find('.editor-toggle-btn').exists()).toBe(false)
  })

  it('renders KaTeX for choice options in default view and shows preview while editing', async () => {
    const wrapper = mount(QuestionEditor, {
      props: {
        question: makeQuestion({
          type: 'choice',
          stem: '求积分 $\\int_0^1 x^2\\,dx$ 的值。',
          options: [
            { label: 'A', text: '$\\dfrac{1}{3}$' },
            { label: 'B', text: '无法确定' },
          ],
          answer: 'A',
          explanation: '直接用幂函数积分公式。',
        }),
        index: 0,
        canMergeNext: false,
      },
    })

    const renderedOpts = wrapper.findAll('.math-option-rendered')
    expect(renderedOpts.length).toBe(2)
    expect(renderedOpts[0].findAll('.katex').length).toBe(1)

    await wrapper.find('.editor-toggle-btn').trigger('click')
    expect(wrapper.find('[aria-label="选项 A 公式预览"]').findAll('.katex').length).toBe(1)
    expect(wrapper.find('[aria-label="选项 B 公式预览"]').exists()).toBe(false)
  })

  it('validates bank formulas for syntax errors and unbalanced dollar delimiters', () => {
    const valid = validateQuestionBankFormulas([makeQuestion()])
    expect(valid.checked).toBe(1)
    expect(valid.formulaFields).toBe(3)
    expect(valid.issues).toEqual([])

    const broken = validateQuestionBankFormulas([
      makeQuestion({
        id: 'q-bad',
        stem: '求 $y = x^2 的导数',
        answer: '$\\frac{1}{$',
      }),
    ])
    expect(broken.issues.length).toBeGreaterThanOrEqual(2)
    expect(broken.issues[0].field).toBe('题干')
    expect(broken.issues[0].message).toContain('未闭合')
  })
})
