import React, { useCallback, useEffect, useRef, useState } from 'react'
import { apiUrl, createLinkJob, getLinkJob, streamLinkJob } from '../api/client'
import { IconArrowLeft, IconChevron, IconClose, IconGlobe, IconPlus, IconSend, IconSettings, IconStop } from '../components/Icons'
import Glyph from '../components/Glyph'
import { samplingSpec } from '../components/SamplingOptions'
import { extractLinks, withoutLinks } from '../lib/links'
import { captureWindowOrigin } from '../lib/window-motion'
import { loadSampling } from '../stages/ImportPanel'
import StudySettingsDialog from './StudySettingsDialog'
import './study-workspace.css'

const CHANNEL = 'frameseek-study'
const LABELS = { knowledge: '个人知识库', practice: '学习练习', mistakes: '错题本' }
const STUDY_FRAME = `${import.meta.env.BASE_URL}study/index.html`
const BANK = 'bank'
const MAX_FILE = 25 * 1024 * 1024
const FILES = '.txt,.md,.pdf,.docx,.pptx,.jpg,.jpeg,.png,.webp,.bmp'
const EMPTY_CONTEXT = { source: null, material: null, topic: '', questions: [], instructions: [] }
const WORKING = ['pending', 'queued', 'running']

function sourceLabel(source) {
  return source?.title || '视频对话'
}

function questionText(questions) {
  return questions.map((question) => question.stem || question.prompt || question.text)
    .filter((stem) => typeof stem === 'string' && stem.trim()).slice(0, 30).map((stem) => stem.slice(0, 600))
}

function evidencePending(transcript) {
  return WORKING.includes(transcript?.status)
}

async function readVideo(url, signal, jobs, reportProgress) {
  const knownId = jobs.get(url)
  const job = knownId
    ? await getLinkJob(knownId, { signal })
    : await createLinkJob(url, { sampling: samplingSpec(loadSampling()), signal })
  const id = job.job_id
  if (job.video.kind === 'images') throw new Error('这个链接是图文帖子。可以上传讲义或选择视频会话来出题。')
  jobs.set(url, id)
  let framesDone = !job.running
  let audioPending = evidencePending(job.transcript)
  const incomplete = () => !framesDone || audioPending
  if (incomplete()) {
    await streamLinkJob(id, job.seq || 0, (event) => {
      if (event.type === 'started' || event.type === 'slots') framesDone = false
      if (event.type === 'done') framesDone = true
      if (event.type === 'transcript') audioPending = evidencePending(event)
      reportProgress(framesDone && audioPending ? '正在转写视频语音' : '正在提取视频证据')
    }, signal, { incomplete })
    if (incomplete()) throw new Error('视频解析中断，重新发送可继续读取该视频。')
  }
  return { id, title: job.video.title || '视频' }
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

export default function StudyWorkspace({ view, sessions = [], conversationId, sourceId, theme, publicDemo, onOpenPractice }) {
  const active = Boolean(LABELS[view])
  const [mounted, setMounted] = useState(active)
  const [ready, setReady] = useState(false)
  const [material, setMaterial] = useState(null)
  const [draft, setDraft] = useState('')
  const [file, setFile] = useState(null)
  const [source, setSource] = useState('')
  const [count, setCount] = useState('8')
  const [settings, setSettings] = useState(null)
  const [web, setWeb] = useState(false)
  const [turns, setTurns] = useState([])
  const [context, setContext] = useState(EMPTY_CONTEXT)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [bankOpen, setBankOpen] = useState(false)
  const [unsaved, setUnsaved] = useState(null)
  const iframe = useRef(null)
  const upload = useRef(null)
  const input = useRef(null)
  const latest = useRef(null)
  const request = useRef(null)
  const pending = useRef(new Map())
  const jobs = useRef(new Map())
  const end = useRef(null)
  latest.current = { onOpenPractice }

  const showFrame = view === 'knowledge' || view === 'mistakes' || (view === 'practice' && bankOpen)
  const recentVideos = sessions.filter((item) => item.kind !== 'images')
  const videos = conversationId && sourceId && !sessions.some((item) => item.id === conversationId)
    ? [{ id: conversationId, title: '当前视频对话' }, ...recentVideos]
    : recentVideos
  const selectedVideo = videos.find((item) => item.id === source)
  const bankTitle = material?.text ? material.title : ''
  const selectedTitle = selectedVideo ? sourceLabel(selectedVideo) : source === BANK ? bankTitle : ''
  const contextTitle = context.source?.title || context.material?.title || context.topic
  const openSettings = (event) => setSettings({ origin: captureWindowOrigin(event.currentTarget) })
  const countNumber = Number(count)
  const validCount = Number.isInteger(countNumber) && countNumber >= 1 && countNumber <= 30
  const busy = Boolean(progress)
  const hasInput = Boolean(draft.trim() || file || selectedVideo || (source === BANK && material?.text))
  const searchByTopic = !context.source && !context.material && !file && !source && Boolean(draft.trim()) && !extractLinks(draft).length

  const post = useCallback((message) => {
    iframe.current?.contentWindow?.postMessage({ channel: CHANNEL, ...message }, window.location.origin)
  }, [])

  const callFrame = useCallback((type, data, signal, timeout = 20_000) => {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const requestId = crypto.randomUUID()
      const complete = (error, result) => {
        pending.current.delete(requestId)
        signal.removeEventListener('abort', cancel)
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(result)
      }
      const cancel = () => complete(signal.reason)
      const timer = setTimeout(() => complete(new Error('学习工作台响应超时，请重试。')), timeout)
      signal.addEventListener('abort', cancel, { once: true })
      pending.current.set(requestId, complete)
      post({ type, requestId, ...data })
    })
  }, [post])

  useEffect(() => {
    if (active && !publicDemo) setMounted(true)
  }, [active, publicDemo])

  useEffect(() => {
    const receive = (event) => {
      if (event.origin !== window.location.origin || event.source !== iframe.current?.contentWindow) return
      const message = event.data
      if (message?.channel !== CHANNEL) return
      if (message.type === 'ready') setReady(true)
      if (message.type === 'material') {
        const incoming = message.material
        setMaterial(typeof incoming?.title === 'string' && typeof incoming?.text === 'string'
          ? { title: incoming.title.slice(0, 180), text: incoming.text.slice(0, 16_000) }
          : null)
      }
      if (message.type === 'open-practice') {
        setBankOpen(false)
        latest.current.onOpenPractice?.()
      }
      if (['material-result', 'import-result', 'open-result'].includes(message.type)) {
        const complete = pending.current.get(message.requestId)
        if (complete) complete(message.ok ? null : new Error(message.error || '学习工作台处理失败'), message)
      }
    }
    window.addEventListener('message', receive)
    return () => {
      window.removeEventListener('message', receive)
      request.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (ready && theme) post({ type: 'theme', theme })
  }, [ready, theme, post])

  useEffect(() => {
    if (ready && active && (view === 'knowledge' || view === 'mistakes')) {
      post({ type: 'navigate', view })
    }
    if (view !== 'practice') setBankOpen(false)
  }, [ready, active, view, post])

  useEffect(() => {
    if (active && view === 'practice' && !bankOpen) end.current?.scrollIntoView({ block: 'nearest' })
  }, [active, view, bankOpen, progress, turns.length])

  const addFile = (incoming) => {
    if (!incoming || busy) return
    if (incoming.size > MAX_FILE) {
      setError('单份资料最多 25 MB。')
      return
    }
    setFile(incoming)
    setError('')
    input.current?.focus({ preventScroll: true })
  }

  const storeQuiz = async (quiz, turnId, imported, signal) => {
    setProgress('正在保存到题库')
    const saved = await callFrame('import-quiz', { payload: quiz, persistId: turnId }, signal)
    setTurns((items) => items.map((turn) => turn.id === turnId
      ? { ...turn, result: { id: saved.setId, title: quiz.title, count: quiz.questions.length, imported, warnings: quiz.importWarnings || [] } }
      : turn))
    setUnsaved(null)
  }

  const execute = async (work) => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    try {
      await work(controller.signal)
    } catch (cause) {
      setError(cause.name === 'AbortError' ? '已停止。可以继续发送。' : cause.message || '操作失败，请重试。')
    } finally {
      if (request.current === controller) {
        request.current = null
        setProgress('')
      }
    }
  }

  const submit = (event) => {
    event.preventDefault()
    if (!ready || !hasInput || !validCount || busy || unsaved) return
    const message = draft.trim()
    const links = extractLinks(message)
    if (links.length > 1) {
      setError('一次发送一个视频链接，或选择已有的多视频会话。')
      return
    }
    const turnId = crypto.randomUUID()
    const label = file?.name || (selectedVideo && sourceLabel(selectedVideo)) || (source === BANK && material?.title)
    const instruction = withoutLinks(message)
    const questionCount = Number(instruction.match(/(?:^|[^\d])([1-9]\d?)\s*(?:道|题)/)?.[1] || countNumber)
    if (questionCount > 30) {
      setError('单轮最多生成 30 道题。')
      return
    }
    void execute(async (signal) => {
      setTurns((items) => [...items, { id: turnId, message: message || (file ? '整理这份资料' : `出 ${questionCount} 道题`), label }])
      setProgress(file ? '正在读取资料' : links.length ? '正在解析视频' : '正在准备出题')
      const read = file ? await callFrame('read-material', { file }, signal, 120_000) : null
      const video = links.length
        ? await readVideo(links[0], signal, jobs.current, setProgress)
        : selectedVideo ? { id: selectedVideo.id === conversationId ? sourceId || selectedVideo.id : selectedVideo.id, title: sourceLabel(selectedVideo) } : null
      const suppliedSource = Boolean(read || video || source === BANK)
      const inherited = suppliedSource ? EMPTY_CONTEXT : context
      const next = {
        source: video || inherited.source,
        material: read?.material || (source === BANK ? material : inherited.material),
        topic: inherited.topic,
        instructions: [...inherited.instructions, instruction].filter(Boolean).slice(-4),
        questions: inherited.questions,
      }
      const imported = Boolean(read?.quiz)
      if (!next.source && !next.material) {
        next.topic ||= instruction.slice(0, 300)
      } else if (web && instruction) {
        next.topic = instruction.slice(0, 300)
      }
      const useWeb = Boolean(next.topic) && (web || (!next.source && !next.material))
      setProgress(useWeb ? '正在查找资料并出题' : '正在根据资料出题')
      const quiz = imported ? read.quiz : await generateQuestions({
        question_count: questionCount,
        ...(next.source ? { session_id: next.source.id } : {}),
        ...(next.material?.text ? { material: next.material } : {}),
        ...(useWeb ? { topic: next.topic, web: true } : {}),
        instruction: next.instructions.join('\n').slice(-3000),
        previous_questions: next.questions,
      }, signal)
      setContext({ ...next, questions: questionText(quiz.questions) })
      if (!imported) setCount(String(questionCount))
      setDraft('')
      setFile(null)
      setSource('')
      setUnsaved({ quiz, turnId, imported })
      await storeQuiz(quiz, turnId, imported, signal)
    })
  }

  const openBank = (id) => {
    void execute(async (signal) => {
      setProgress('正在打开题库')
      await callFrame('open-set', { setId: id }, signal)
      setBankOpen(true)
    })
  }

  const newChat = () => {
    setDraft('')
    setFile(null)
    setSource('')
    setTurns([])
    setContext(EMPTY_CONTEXT)
    setError('')
    setUnsaved(null)
    setBankOpen(false)
    input.current?.focus({ preventScroll: true })
  }

  if (!active && !mounted) return null
  return (
    <section className="study-workspace" hidden={!active} aria-label={LABELS[view] || '学习工作台'}>
      {publicDemo && active ? (
        <div className="study-workspace__offline">
          <h1>{LABELS[view]}</h1>
          <p>在本机打开帧寻，即可使用题库、背诵和错题记录。</p>
        </div>
      ) : null}
      {mounted && !publicDemo ? (
        <div className="study-workspace__frame" hidden={!active || !showFrame}>
          {view === 'practice' && bankOpen ? (
            <button className="btn btn--ghost study-workspace__back" type="button" onClick={() => setBankOpen(false)}>
              <IconArrowLeft size={14} /> 返回练习对话
            </button>
          ) : null}
          {!ready && showFrame ? <p className="study-workspace__loading" role="status">正在打开学习工作台…</p> : null}
          <iframe ref={iframe} title="学习工作台" src={STUDY_FRAME} />
        </div>
      ) : null}
      {active && view === 'practice' && !bankOpen && !publicDemo ? (
        <div className="study-chat">
          <header className="study-chat__header">
            <h1><Glyph name="burst" /> 学习练习</h1>
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={newChat}><IconPlus size={14} /> 新对话</button>
          </header>
          <div className="study-chat__thread" aria-label="练习对话">
            <div className="study-chat__messages">
              {!turns.length ? (
                <div className="study-chat__empty">
                  <Glyph name="burst" />
                  <h2>今天练什么？</h2>
                  <p>上传讲义或题库，粘贴视频链接，也可以输入题目主题。</p>
                  <button type="button" className="study-chat__guide" aria-haspopup="dialog" onClick={openSettings}>
                    <IconSettings size={15} /> 从历史对话出题 <IconChevron size={13} />
                  </button>
                  <small>选择一段对话，再设置想练的题目数量。</small>
                </div>
              ) : null}
              {turns.map((turn) => (
                <article className="study-chat__turn" key={turn.id}>
                  <div className="study-chat__user"><p>{turn.message}</p>{turn.label ? <small>{turn.label}</small> : null}</div>
                  {turn.result ? (
                    <div className="study-chat__result">
                      <Glyph name="burst" />
                      <div>
                        <strong>{turn.result.imported ? '已整理' : '已生成'} {turn.result.count} 道题</strong>
                        <p>{turn.result.title}</p>
                        {turn.result.warnings.length ? <small>{turn.result.warnings.join(' ')}</small> : null}
                        <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => openBank(turn.result.id)}>打开题库</button>
                      </div>
                    </div>
                  ) : null}
                </article>
              ))}
              {progress ? <p className="study-chat__status" role="status">{progress}…</p> : null}
              {error ? <p className="study-chat__error" role="alert">{error}</p> : null}
              {unsaved && !busy ? <button type="button" className="btn btn--ghost"
                onClick={() => execute((signal) => storeQuiz(unsaved.quiz, unsaved.turnId, unsaved.imported, signal))}>重试保存</button> : null}
              <div ref={end} />
            </div>
          </div>
          <form className="study-chat__composer" onSubmit={submit}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { event.preventDefault(); addFile(event.dataTransfer.files[0]) }}>
            <input ref={upload} type="file" accept={FILES} hidden
              onChange={(event) => { addFile(event.target.files?.[0]); event.target.value = '' }} />
            {file ? (
              <div className="study-chat__attachment"><span>{file.name}</span>
                <button type="button" disabled={busy} aria-label="移除资料" onClick={() => setFile(null)}><IconClose size={14} /></button>
              </div>
            ) : null}
            {selectedTitle || (!file && contextTitle) ? (
              <div className="study-chat__context">{selectedTitle || contextTitle}</div>
            ) : null}
            <textarea ref={input} value={draft} aria-label="练习要求" rows={2}
              placeholder={turns.length ? '继续调整题数、题型或难度…' : '例如：出 8 道关于归一化的练习题'}
              disabled={busy} onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }} />
            <div className="study-chat__tools">
              <button type="button" className="study-chat__tool" disabled={busy} onClick={() => upload.current?.click()}>
                <IconPlus size={16} /><span>上传资料</span>
              </button>
              <button type="button" className="study-chat__tool" aria-haspopup="dialog" disabled={busy} onClick={openSettings}>
                <IconSettings size={15} /> 出题设置 <span className="study-chat__setting-count" aria-hidden="true">{count} 题</span>
              </button>
              <button type="button" className="study-chat__tool" aria-pressed={web || searchByTopic} title="仅用输入的主题联网检索"
                onClick={() => setWeb((value) => !value)} disabled={busy || searchByTopic}><IconGlobe size={15} />联网</button>
              {busy ? (
                <button type="button" className="btn btn--dark study-chat__send" aria-label="停止" onClick={() => request.current?.abort()}><IconStop size={16} /></button>
              ) : (
                <button type="submit" className="btn btn--dark study-chat__send" aria-label="发送" disabled={!ready || !hasInput || !validCount || Boolean(unsaved)}>
                  <IconSend size={16} />
                </button>
              )}
            </div>
          </form>
          {settings ? <StudySettingsDialog
            origin={settings.origin} source={source} count={count}
            sources={[
              { id: '', title: '不指定历史对话' },
              ...videos.map((item) => ({ id: item.id, title: sourceLabel(item) })),
              ...(bankTitle ? [{ id: BANK, title: `题库 · ${bankTitle}` }] : []),
            ]}
            onApply={(nextSource, nextCount) => { setSource(nextSource); setCount(String(Number(nextCount))) }}
            onClose={() => setSettings(null)}
          /> : null}
        </div>
      ) : null}
    </section>
  )
}
