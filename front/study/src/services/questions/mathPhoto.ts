import { isMathImage } from './mathResponse'

const MAX_PHOTO_EDGE = 1400
const MAX_PHOTO_FILE_SIZE = 25 * 1024 * 1024
const MAX_EXPORT_LENGTH = 1_390_000

export function isPreparedMathImage(value: string): boolean {
  return value.length <= MAX_EXPORT_LENGTH && isMathImage(value)
}

export async function readMathPhoto(file: File): Promise<string> {
  if (file.size > MAX_PHOTO_FILE_SIZE) throw new Error('图片不能超过 25 MB。')
  if (file.type && !/^image\/(?:jpeg|png|webp)$/i.test(file.type)) throw new Error('请选择 JPG、PNG 或 WebP 图片。')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    try {
      await image.decode()
    } catch {
      throw new Error('图片无法打开，请重新选择。')
    }

    const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前浏览器无法处理图片。')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.88, 0.74, 0.6, 0.45]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality)
      if (isPreparedMathImage(dataUrl)) return dataUrl
    }
    throw new Error('图片压缩后仍过大，请裁剪后重试。')
  } finally {
    URL.revokeObjectURL(url)
  }
}
