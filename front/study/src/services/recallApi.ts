// The bundled app lives at <FrameSeek base>/study/. Keeping the prefix relative
// to that URL also supports deployments mounted below a path such as /ZhenXun/.
export function recallApiUrl(path: string): string {
  const current = typeof window === 'undefined' ? '' : window.location.pathname
  const studyPage = /\/study(?:\/index\.html)?\/?$/
  return studyPage.test(current) ? `${current.replace(studyPage, '')}/api/study/recall${path}` : path
}
