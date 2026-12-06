import type { GradedQuestion, LanguageReview, QuestionVisual } from '../../types'
import { ruleBasedScore, isManualAssessment } from '../grading/grader'
import { languageAnswerGroups } from '../grading/language'
import { isChoiceQuestion, isVisualOnlyQuestion } from '../questions/visualQuestion'
import { hasMathAnswer, isMathImage, isMathQuestionType, mathResponse } from '../questions/mathResponse'
import { judgeRequest } from './codeReview'

function hasReviewableAnswer(result: GradedQuestion): boolean {
  const { question, userAnswer } = result
  if (isMathQuestionType(question.type)) return hasMathAnswer(question.type, userAnswer)
  if (isVisualOnlyQuestion(question)) return hasMathAnswer('proof', userAnswer)
  return Array.isArray(userAnswer) ? userAnswer.some((item) => item.trim()) : Boolean(userAnswer.trim())
}

export function needsLanguageReview(result: GradedQuestion): boolean {
  return !result.languageReview && !result.codeReview && !isManualAssessment(result) && hasReviewableAnswer(result)
}

async function questionImage(visual: QuestionVisual, assetUrl?: string): Promise<string> {
  if (!assetUrl) throw new Error('题面截图暂未加载，无法判题')
  const image = new Image()
  image.src = assetUrl
  await image.decode()
  const { x, y, width, height } = visual.box
  const left = Math.max(0, Math.floor(x * image.naturalWidth))
  const top = Math.max(0, Math.floor(y * image.naturalHeight))
  const cropWidth = Math.min(Math.ceil(width * image.naturalWidth), image.naturalWidth - left)
  const cropHeight = Math.min(Math.ceil(height * image.naturalHeight), image.naturalHeight - top)
  if (!Number.isFinite(cropWidth) || !Number.isFinite(cropHeight) || cropWidth <= 0 || cropHeight <= 0) {
    throw new Error('题面截图范围无效')
  }
  const scale = Math.min(1, 1600 / Math.max(cropWidth, cropHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(cropWidth * scale))
  canvas.height = Math.max(1, Math.round(cropHeight * scale))
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new Error('当前浏览器无法准备题面截图')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, left, top, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.9)
}

export async function requestLanguageReview(result: GradedQuestion, assetUrl?: string, savedScore?: number): Promise<LanguageReview> {
  const { question, userAnswer } = result
  if (!hasReviewableAnswer(result)) throw new Error('本题没有可判的作答')
  const visualOnly = isVisualOnlyQuestion(question)
  const type = visualOnly ? 'short' : question.type
  const isChoice = isChoiceQuestion(question) && !visualOnly
  const isGap = !isChoice && ['blank', 'cloze', 'passage_cloze', 'vocabulary'].includes(type)
  const submittedBlanks = isGap ? (Array.isArray(userAnswer) ? userAnswer : [userAnswer]) : undefined
  const expectedBlanks = isGap ? question.cloze?.blanks.map((blank) => [blank.answer])
    ?? question.blankAnswers ?? languageAnswerGroups(question) : undefined
  let answer = Array.isArray(userAnswer) ? userAnswer.join(isChoice ? ', ' : '\n') : userAnswer
  let image: string | undefined
  let problemImage: string | undefined
  if (isMathQuestionType(type) || visualOnly) {
    const [finalResult, working, attachment] = mathResponse(userAnswer, isMathQuestionType(type) ? type : 'proof')
    answer = [finalResult.trim() && `结果：${finalResult.trim()}`, working.trim()].filter(Boolean).join('\n')
    image = isMathImage(attachment) ? attachment : undefined
  }
  if (question.visual && question.visual.source !== 'synthetic_text') {
    problemImage = await questionImage(question.visual, assetUrl)
  }
  const fixedScore = ruleBasedScore(result) ?? savedScore
  const codeEvidence = result.codeResult?.total
    ? `代码运行结果：${result.codeResult.verdict}，通过 ${result.codeResult.passed}/${result.codeResult.total} 个用例。` : ''
  const rubric = [question.explanation, codeEvidence].filter(Boolean).join('\n').slice(0, 8000)
  const stem = question.cloze ? `${question.stem}\n${question.cloze.text.replace(/\[\[blank:\d+\]\]/g, '____')}` : question.stem
  return judgeRequest('/api/language/review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type,
      answerLanguage: type === 'writing' ? question.answerLanguage : undefined,
      stem: stem.slice(0, 8000),
      passage: question.passage?.slice(0, 12000),
      answer: answer.slice(0, 12000),
      image,
      problemImage,
      rubric: rubric || undefined,
      options: isChoice ? question.options : undefined,
      submittedBlanks,
      expectedBlanks: expectedBlanks?.length ? expectedBlanks : undefined,
      authoritativeScore: fixedScore !== undefined ? Math.round(fixedScore * 100) : undefined,
      reference: question.answer.trim().slice(0, 8000),
    }),
  })
}
