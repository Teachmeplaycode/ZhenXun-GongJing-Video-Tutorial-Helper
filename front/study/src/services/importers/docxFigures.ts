import type { ImportedOcrAsset, ParsedQuestion } from '../../types'

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'])
const FIGURE_SOURCE = 'data:,'
const MAX_FIGURE_BASE64_LENGTH = Math.ceil(25 * 1024 * 1024 / 3) * 4
const BLOCK_SELECTOR = 'p,li,td,th,caption,pre,h1,h2,h3,h4,h5,h6'
const ANSWER_HEADING = /^(?:第?[一二三四五六七八九十\d]+[.．、)）]\s*)?(?:(?:参考|标准)?答案(?:与解析|及解析|解析|部分|汇总|表)?|参考解析|答案及评分标准|answers?|answer key)(?:\s*[（(][^）)]*[）)])?\s*[:：]?$/i
const QUESTION_HEADING = /^(?:[一二三四五六七八九十\d]+[.．、)）]\s*)?(?:试题|题目(?:部分)?|(?:单项|多项)?选择题|填空题|判断题|简答题|计算题|作图题|证明题|编程题)(?:[（(][^）)]*[）)])?\s*[:：]?$/
const ANSWER_START = /(^|[\s。；;])(?:参考答案|标准答案|答案|参考解析|解题思路|解析|解答|答|answer|explanation)\s*[:：]/i
const OPTION_START = /^[A-Ha-hＡ-Ｈａ-ｈ]\s*[.．、)）]/

type FigureBlock = {
  text: string
  figures: { id: string; offset: number }[]
}

export async function extractDocxFigures(arrayBuffer: ArrayBuffer, signal?: AbortSignal) {
  const { default: mammoth } = await import('mammoth')
  const figureAssets: ImportedOcrAsset[] = []
  let retainedLength = 0
  let unreadable = 0
  const convertImage = mammoth.images.imgElement(async (image) => {
    signal?.throwIfAborted()
    try {
      const mimeType = image.contentType === 'image/jpg' ? 'image/jpeg' : image.contentType
      if (!IMAGE_TYPES.has(mimeType)) throw new Error('Unsupported image type')
      const base64 = await image.readAsBase64String()
      if (!base64 || retainedLength + base64.length > MAX_FIGURE_BASE64_LENGTH) {
        throw new Error('Document image size limit exceeded')
      }
      const dataUrl = `data:${mimeType};base64,${base64}`
      const probe = new Image()
      probe.src = dataUrl
      await probe.decode()
      const { naturalWidth: width, naturalHeight: height } = probe
      if (!width || !height) throw new Error('Image dimensions unavailable')
      signal?.throwIfAborted()
      const id = `docx_${crypto.getRandomValues(new Uint32Array(3)).join('_')}`
      figureAssets.push({ id, mimeType, dataUrl, width, height })
      retainedLength += base64.length
      return { src: FIGURE_SOURCE + id }
    } catch {
      signal?.throwIfAborted()
      unreadable += 1
      return { src: FIGURE_SOURCE }
    }
  })
  const rendered = await mammoth.convertToHtml({ arrayBuffer }, {
    convertImage,
    includeEmbeddedStyleMap: false,
    externalFileAccess: false,
  })
  signal?.throwIfAborted()
  return { html: rendered.value, figureAssets, unreadable }
}

function readBlocks(html: string, assetIds: Set<string>): FigureBlock[] {
  // Keep parsed HTML inert. Only text and the image IDs emitted by the converter are read.
  const template = document.createElement('template')
  template.innerHTML = html
  const tree = document.createTreeWalker(template.content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  const blocks: FigureBlock[] = []
  let owner: Element | null | undefined
  let active: FigureBlock | undefined
  for (let node = tree.nextNode(); node; node = tree.nextNode()) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : undefined
    if (element?.tagName === 'BR') {
      active = undefined
      continue
    }
    if (node.nodeType !== Node.TEXT_NODE && element?.tagName !== 'IMG') continue
    const block = (element ?? node.parentElement)?.closest(BLOCK_SELECTOR) ?? null
    if (!active || owner !== block) {
      active = { text: '', figures: [] }
      blocks.push(active)
      owner = block
    }
    const id = element?.getAttribute('src')?.slice(FIGURE_SOURCE.length)
    if (id && assetIds.has(id) && element?.getAttribute('src') === FIGURE_SOURCE + id) {
      active.figures.push({ id, offset: active.text.length })
    } else if (!element) {
      active.text += node.textContent ?? ''
    }
  }
  return blocks
}

function anchorKey(text: string) {
  return text.normalize('NFKC')
    .replace(/^\s*(?:#{1,6}\s*)?(?:\d+[.、)]\s*|\(\d+\)\s*)/, '')
    .replace(/\s+/g, '')
}

export function bindDocxFigures(html: string, figureAssets: ImportedOcrAsset[], questions: ParsedQuestion[]) {
  const anchors = new Map<string, string | null>()
  for (const question of questions) {
    for (const candidate of [question.stem, question.raw.split('\n')[0]]) {
      const key = anchorKey(candidate)
      if (!key) continue
      const previous = anchors.get(key)
      anchors.set(key, previous === undefined || previous === question.id ? question.id : null)
    }
  }

  const remaining = new Set(figureAssets.map(({ id }) => id))
  const byQuestion = new Map<string, string[]>()
  let current: string | null = null
  let answerSection = false
  for (const block of readBlocks(html, remaining)) {
    const text = block.text.trim()
    if (ANSWER_HEADING.test(text)) {
      answerSection = true
      current = null
      continue
    }
    if (QUESTION_HEADING.test(text)) {
      answerSection = false
      current = null
      continue
    }
    if (answerSection) continue

    const answerStart = block.text.match(ANSWER_START)
    const answerAt = answerStart?.index === undefined ? -1 : answerStart.index + answerStart[1].length
    const prompt = (answerAt < 0 ? block.text : block.text.slice(0, answerAt)).trim()
    if (prompt && !OPTION_START.test(prompt)) current = anchors.get(anchorKey(prompt)) ?? null
    if (current) {
      for (const figure of block.figures) {
        if (answerAt >= 0 && figure.offset >= answerAt) continue
        const attached = byQuestion.get(current) ?? []
        attached.push(figure.id)
        byQuestion.set(current, attached)
        remaining.delete(figure.id)
      }
    }
    if (answerAt >= 0) current = null
  }
  return {
    questions: questions.map((question) => {
      const figures = byQuestion.get(question.id)
      return figures ? { ...question, figureAssetIds: figures } : question
    }),
    unassignedFigureAssetIds: [...remaining],
  }
}
