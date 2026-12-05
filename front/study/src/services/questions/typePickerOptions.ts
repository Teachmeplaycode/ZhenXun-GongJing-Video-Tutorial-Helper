import { MATH_QUESTION_TYPES, READING_WRITING_QUESTION_TYPES, type QuestionType } from '../../types'
import { QUESTION_TYPE_LABELS } from './visualQuestion'

const groups: Partial<Record<QuestionType, string>> = {
  code: '编程',
  ...Object.fromEntries(MATH_QUESTION_TYPES.map((type) => [type, '理工科'])),
  ...Object.fromEntries(READING_WRITING_QUESTION_TYPES.map((type) => [type, '阅读与表达'])),
}

const keywords: Partial<Record<QuestionType, string[]>> = {
  choice: ['单选', '多选'],
  true_false: ['对错', '正误'],
  passage_cloze: ['完形', '语篇'],
  reading: ['阅读', '阅读选择'],
  writing: ['作文'],
  translation: ['互译', '英译汉', '汉译英'],
  vocabulary: ['单词', '词组', '短语'],
  code: ['代码', '程序'],
  calculation: ['解答', '高数', '求值', '推导'],
  drawing: ['画图', '绘图', '草图', '函数图像', '几何'],
  proof: ['论证', '推理', '证明题'],
}

export function questionTypePickerOptions(types: readonly QuestionType[]) {
  return types.map((value) => ({
    value,
    label: QUESTION_TYPE_LABELS[value],
    group: groups[value] ?? '常用题型',
    keywords: keywords[value],
  }))
}
