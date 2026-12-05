import React, { useCallback, useEffect, useRef, useState } from 'react'
import { apiUrl } from '../api/client'
import { IconChevron, IconSend } from '../components/Icons'
import './study-workspace.css'

const CHANNEL = 'frameseek-study'
const LABELS = { knowledge: '个人知识库', practice: '学习练习', mistakes: '错题本' }
const STUDY_FRAME = `${import.meta.env.BASE_URL}study/index.html`
const RECALL_MATERIAL = 'recall'
const EMPTY_THREAD = { turns: [], questions: [] }

function questionText(questions) {
  return questions.map((question) => question.stem || question.prompt || question.text)
    .filter((stem) => typeof stem === 'string' && stem.trim()).slice(0, 30).map((stem) => stem.slice(0, 600))
}

async function generateQuestions(body, signal) {
  const response = await fetch(apiUrl('/api/study/questions'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = typeof result?.detail === 'string' ? result.detail : result?.detail?.message
    throw new Error(detail || (response.status >= 500 ? '生成暂时失败，请重试。' : '请检查资料和题数。'))
  }
  if (!Array.isArray(result?.questions) || !result.questions.length) {
    throw new Error('没有生成可导入的题目，请补充资料后再试。')
  }
  return result
}

export default function StudyWorkspace({ view, sessions = [], conversationId, sourceId, publicDemo, onReturnToChat }) {
  const active = Boolean(LABELS[view])
  const iframe = useRef(null)
  const latestView = useRef(view)
  latestView.current = view
  const request = useRef(null)
  const delivered = useRef(null)
  const waiting = useRef(null)
  const deliveryTimeout = useRef(null)
  const [mounted, setMounted] = useState(active)
  const [ready, setReady] = useState(false)
  const [material, setMaterial] = useState(null)
  const [source, setSource] = useState('')
  const [includeMaterial, setIncludeMaterial] = useState(false)
  const [count, setCount] = useState('8')
  const [instruction, setInstruction] = useState('')
  const [threads, setThreads] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [delivery, setDelivery] = useState(null)

  const recentVideos = sessions.filter((item) => item.kind !== 'images')
  const currentVideo = recentVideos.find((item) => item.id === conversationId)
  const availableVideos = conversationId && !currentVideo && !sessions.some((item) => item.id === conversationId)
    ? [{ id: conversationId, title: '当前视频对话' }, ...recentVideos]
    : recentVideos
  const defaultSource = availableVideos.find((item) => item.id === conversationId)?.id || availableVideos[0]?.id || RECALL_MATERIAL
  const selection = source === RECALL_MATERIAL || availableVideos.some((item) => item.id === source) ? source : defaultSource
  const isRecall = selection === RECALL_MATERIAL
  const contextKey = isRecall ? `material:${material?.id || material?.title || ''}` : selection
  const thread = threads[contextKey] || EMPTY_THREAD

  const post = useCallback((message) => {
    iframe.current?.contentWindow?.postMessage({ channel: CHANNEL, ...message }, window.location.origin)
  }, [])

  useEffect(() => {
    if (active) setMounted(true)
  }, [active])

  useEffect(() => {
    const receive = (event) => {
      if (event.origin !== window.location.origin || event.source !== iframe.current?.contentWindow) return
      const message = event.data
      if (message?.channel !== CHANNEL) return
      if (message.type === 'ready') {
        setReady(true)
        if (LABELS[latestView.current]) post({ type: 'navigate', view: latestView.current })
      } else if (message.type === 'material') {
        const incoming = message.material
        setMaterial(typeof incoming?.title === 'string' && typeof incoming?.text === 'string'
          ? { id: incoming.setId || incoming.id, title: incoming.title.slice(0, 180), text: incoming.text.slice(0, 16_000) }
          : null)
      } else if (message.type === 'import-result') {
        const draft = waiting.current
        if (!draft || message.requestId !== draft.id) return
        clearTimeout(deliveryTimeout.current)
        setBusy(false)
        if (message.ok === true) {
          waiting.current = null
          setDelivery(null)
          setThreads((previous) => {
            const current = previous[draft.contextKey] || EMPTY_THREAD
            const nextKey = draft.isRecall && message.setId ? `material:${message.setId}` : draft.contextKey
            return {
              ...previous,
              [nextKey]: {
                material: draft.material,
                questions: questionText(draft.payload.questions),
                turns: [...current.turns, { id: draft.id, request: draft.request, instruction: draft.instruction, result: `已生成 ${draft.payload.questions.length} 道题` }],
              },
            }
          })
          setInstruction('')
        } else {
          setError(typeof message.error === 'string' ? message.error : '写入题库失败，请重试。')
        }
      }
    }
    window.addEventListener('message', receive)
    return () => {
      window.removeEventListener('message', receive)
      clearTimeout(deliveryTimeout.current)
      request.current?.abort()
    }
  }, [post])

  useEffect(() => {
    if (ready && active) post({ type: 'navigate', view })
  }, [ready, active, view, post])

  useEffect(() => {
    if (!ready || view !== 'practice' || !delivery || delivered.current === delivery.id) return
    delivered.current = delivery.id
    post({ type: 'import-quiz', requestId: delivery.id, payload: delivery.payload })
    clearTimeout(deliveryTimeout.current)
    deliveryTimeout.current = setTimeout(() => {
      setBusy(false)
      setError('学习工作台没有确认写入，可以重试导入。')
    }, 12_000)
  }, [ready, view, delivery, post])

  const noteCount = Number(count)
  const validCount = Number.isInteger(noteCount) && noteCount >= 1 && noteCount <= 30
  const hasSource = isRecall ? Boolean(material?.text.trim()) : Boolean(selection)

  const submit = async (event) => {
    event.preventDefault()
    if (!ready || !validCount || !hasSource || busy) return
    setBusy(true)
    setError('')
    const controller = new AbortController()
    request.current = controller
    const text = instruction.trim()
    const earlier = thread.turns.map((turn) => turn.instruction).filter(Boolean).slice(-3)
    const adjustment = [...earlier, text].filter(Boolean).join('\n').slice(-1500)
    const video = selection === conversationId && sourceId ? sourceId : selection
    const sourceMaterial = isRecall ? thread.material || material : includeMaterial ? material : null
    try {
      const payload = await generateQuestions({
        question_count: noteCount,
        ...(isRecall ? {} : { session_id: video }),
        ...(sourceMaterial ? { material: { title: sourceMaterial.title, text: sourceMaterial.text } } : {}),
        instruction: adjustment,
        previous_questions: thread.questions,
      }, controller.signal)
      const id = globalThis.crypto.randomUUID()
      const draft = {
        id, payload, contextKey, isRecall, material: sourceMaterial, instruction: text,
        request: text || `根据${isRecall ? '当前资料' : '所选视频'}出 ${noteCount} 道题`,
      }
      waiting.current = draft
      setDelivery(draft)
    } catch (cause) {
      if (cause.name !== 'AbortError') setError(cause.message)
      setBusy(false)
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  const retryDelivery = () => {
    if (!waiting.current || busy) return
    setError('')
    setBusy(true)
    delivered.current = null
    setDelivery({ ...waiting.current })
  }

  if (!mounted) return null
  return (
    <section className="study-workspace" hidden={!active} aria-label={LABELS[view] || '学习工作台'}
      data-practice={view === 'practice' ? '' : undefined}>
      {publicDemo ? (
        <div className="study-workspace__offline">
          <h1>{LABELS[view]}</h1>
          <p>在本机打开帧寻，即可使用个人题库、背诵和错题记录。</p>
        </div>
      ) : (
        <>
          <div className="study-workspace__frame">
            {!ready ? <p className="study-workspace__loading" role="status">正在打开学习工作台…</p> : null}
            <iframe ref={iframe} title="Recall 学习工作台" src={STUDY_FRAME} />
          </div>
          {view === 'practice' ? (
            <aside className="study-assist" aria-label="对话出题">
              <header className="study-assist__header">
                <h2>对话出题</h2>
                {(conversationId || !isRecall) && onReturnToChat ? (
                  <button className="link-btn" type="button" onClick={() => onReturnToChat(isRecall ? undefined : selection)}>回到对话 <IconChevron size={12} /></button>
                ) : null}
              </header>
              <form className="study-assist__form" onSubmit={submit}>
                <div className="study-assist__fields">
                  <label>
                    <span>资料来源</span>
                    <select value={selection} disabled={busy} onChange={(event) => { setSource(event.target.value); setError('') }}>
                      {availableVideos.map((item) => <option key={item.id} value={item.id}>{item.title || '视频对话'}</option>)}
                      <option value={RECALL_MATERIAL}>{material ? `当前题库 · ${material.title}` : '使用当前题库'}</option>
                    </select>
                  </label>
                  <label>
                    <span>题数</span>
                    <input type="number" inputMode="numeric" min="1" max="30" step="1" value={count}
                      disabled={busy} onChange={(event) => setCount(event.target.value)} />
                  </label>
                </div>
                {!isRecall && material?.text ? (
                  <label className="study-assist__supplement">
                    <input type="checkbox" checked={includeMaterial} disabled={busy}
                      onChange={(event) => setIncludeMaterial(event.target.checked)} />
                    <span>同时参考当前题库</span>
                  </label>
                ) : null}
                {thread.turns.length ? (
                  <ol className="study-assist__turns">
                    {thread.turns.map((turn) => (
                      <li key={turn.id}>
                        <p>{turn.request}</p>
                        <span>{turn.result}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="study-assist__help">
                    {isRecall && !hasSource ? '先在工作台导入学习资料，或打开一个已有题库。' : '生成后可继续调整题型、重点和难度。'}
                  </p>
                )}
                <label className="study-assist__instruction">
                  <span>出题要求</span>
                  <textarea rows={3} maxLength={1500} placeholder="例如：集中考后半段，增加两道判断题"
                    value={instruction} disabled={busy} onChange={(event) => setInstruction(event.target.value)} />
                </label>
                {error ? <p className="study-assist__error" role="alert">{error}</p> : null}
                <div className="study-assist__actions">
                  {waiting.current && !busy ? (
                    <button className="btn btn--dark" type="button" onClick={retryDelivery}>重试导入</button>
                  ) : (
                    <button className="btn btn--dark" type="submit" disabled={!ready || !validCount || !hasSource || busy}>
                      {busy ? delivery ? '正在写入…' : '正在出题…' : thread.turns.length ? '按要求调整' : '生成题目'}
                      <IconSend size={14} />
                    </button>
                  )}
                </div>
              </form>
            </aside>
          ) : null}
        </>
      )}
    </section>
  )
}
