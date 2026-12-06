// “第 2 题”和“第 2、3 题”指定修改位置；只有明确的数量要求改变题数。
function numberValue(value) {
  if (/^\d+$/.test(value)) return Number(value)
  const digits = '零一二三四五六七八九'
  const [tens, units] = value.replace(/两/g, '二').split('十')
  return units === undefined ? digits.indexOf(tens) : (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0)
}

export function requestedCount(instruction, fallback) {
  const withoutPositions = instruction.replace(/第\s*[\d零一二两三四五六七八九十]+(?:\s*[,，、和至到\-~～]\s*(?:第\s*)?[\d零一二两三四五六七八九十]+)*\s*(?:道题?|题)/g, '')
  const adjustment = withoutPositions.match(/(追加|增加|加上|再加|补充|减少|减去|减掉|删掉|删除)\s*([0-9]+|[零一二两三四五六七八九十]+)\s*(?:道|题)/)
  if (adjustment) return fallback + (/^[减删]/.test(adjustment[1]) ? -1 : 1) * numberValue(adjustment[2])
  const match = withoutPositions.match(/(?:^|(?:改成|改为|总共|一共|总数|出|生成|需要|要|保留|共|做|到|为|成)\s*|[，,。\s])([0-9]+|[零一二两三四五六七八九十]+)\s*(?:道|题)/)
  return match ? numberValue(match[1]) : fallback
}
