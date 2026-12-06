import { apiUrl, readEventStream } from '../api/client'

export async function runStudyAgent(body, onStep, signal, onObservation) {
  const response = await fetch(apiUrl('/api/study/questions/stream'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(typeof error?.detail === 'string' ? error.detail : '出题服务暂时不可用，请稍后重试。')
  }
  const interrupted = () => new Error('与出题服务的连接中断，可以重新发送这一轮。')
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw interrupted()
  let quiz
  await readEventStream(response, (data, event) => {
    if (event === 'step') onStep(data)
    if (event === 'observation') onObservation?.(data)
    if (event === 'error') throw new Error(data.detail || '本轮出题失败，可以重新发送。')
    if (event === 'result') quiz = data
  }, interrupted)
  signal.throwIfAborted()
  if (!quiz?.questions?.length) throw interrupted()
  return quiz
}

export { requestedCount } from './questionCount'
