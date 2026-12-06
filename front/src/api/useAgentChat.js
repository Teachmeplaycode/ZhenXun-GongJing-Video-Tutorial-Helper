import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { QUIZ_COMMAND, quizQuestionCount } from '../lib/commands'
import { apiUrl, manualReplay, replayAgentRun, saveStudio, stopAgentRun, streamAgentRun } from './client'

let seq = 0
const nextId = () => `m${(seq += 1)}`
const requestId = () => globalThis.crypto.randomUUID?.()
  ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')

// An answer is a sequence of parts in the order they happened, like Claude or Codex:
//   { kind: 'steps', id, calls: [...], from, to }   consecutive tool calls (`from`/`to`: seconds into the run)
//   { kind: 'text', text }                           answer text
// Text arriving after tool calls opens a new text part; a tool call after text opens a new steps part.
const lastPart = (parts) => parts[parts.length - 1]
const findCall = (parts, id, fn) => parts.map((p) => (p.kind === 'steps' && p.calls.some((c) => c.id === id)
  ? { ...p, calls: p.calls.map((c) => (c.id === id ? fn(c) : c)) }
  : p))
const closeSteps = (parts, t) => parts.map((p) => (p.kind === 'steps' && p.to == null ? { ...p, to: t } : p))

const OBSERVATION_FRAME = /^\/api\/link-jobs\/[A-Za-z0-9_-]+\/(?:frames|extra|crops|replay)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.jpg$/

function observationFrames(frames) {
  if (!Array.isArray(frames)) return undefined
  const selected = []
  for (const entry of frames) {
    const { src, time } = entry || {}
    if (typeof src !== 'string' || !OBSERVATION_FRAME.test(src) || !Number.isFinite(time) || time < 0) continue
    if (selected.some((frame) => frame.src === src)) continue
    selected.push({ src, time })
    if (selected.length === 2) break
  }
  return selected.length ? selected : undefined
}

// Fold a §9.2 event into the assistant message it belongs to. `ev.t` is seconds since the question.
export function applyEvent(msg, ev) {
  const parts = msg.parts
  const t = ev.t ?? null
  switch (ev.type) {
    case 'progress.update':
      return { ...msg, progress: { step: ev.step, percent: ev.percent } }
    case 'tool_call.started': {
      const call = { id: ev.call_id, tool: ev.tool_name, status: 'running', started: t }
      const last = lastPart(parts)
      if (last?.kind === 'steps' && last.to == null) {
        return { ...msg, parts: [...parts.slice(0, -1), { ...last, calls: [...last.calls, call] }] }
      }
      return { ...msg, parts: [...parts, { kind: 'steps', id: ev.call_id, calls: [call], from: t, to: null }] }
    }
    case 'tool_call.input':
      return { ...msg, parts: findCall(parts, ev.call_id, (c) => ({ ...c, input: ev.input })) }
    case 'tool_call.output':
      return {
        ...msg,
        parts: findCall(parts, ev.call_id, (c) => ({ ...c, stdout: ev.stdout, stderr: ev.stderr, exitCode: ev.exit_code, data: ev.data })),
      }
    case 'tool_call.completed':
      return {
        ...msg,
        parts: findCall(parts, ev.call_id, (c) => ({
          ...c, status: c.exitCode && c.exitCode !== 0 ? 'error' : 'done', resultCount: ev.result_count, ended: t,
        })),
        browser: msg.browser && msg.browser.callId === ev.call_id ? { ...msg.browser, status: 'done' } : msg.browser,
      }
    case 'file.edit.diff':
      return { ...msg, parts: findCall(parts, ev.call_id, (c) => ({ ...c, diff: { path: ev.path, diff: ev.diff } })) }
    case 'browser.open':
      return { ...msg, browser: { callId: ev.call_id, url: ev.url, status: 'running', actions: [], frame: null } }
    case 'browser.action':
      if (!msg.browser) return msg
      return { ...msg, browser: { ...msg.browser, url: ev.url || msg.browser.url, actions: [...msg.browser.actions, ev] } }
    case 'browser.frame':
      if (!msg.browser) return msg
      return { ...msg, browser: { ...msg.browser, frame: ev.src } }
    case 'assistant.message.delta': {
      const last = lastPart(parts)
      const next = last?.kind === 'text'
        ? [...parts.slice(0, -1), { ...last, text: last.text + ev.delta }]
        : [...closeSteps(parts, t), { kind: 'text', text: ev.delta }]
      return { ...msg, parts: next, text: msg.text + ev.delta }
    }
    case 'assistant.observation.delta': {
      const last = lastPart(parts)
      const next = last?.kind === 'observation' && last.id === ev.id
        ? [...parts.slice(0, -1), { ...last, text: last.text + ev.delta }]
        : [...closeSteps(parts, t), { kind: 'observation', id: ev.id, title: ev.title, text: ev.delta, status: 'running' }]
      return { ...msg, parts: next }
    }
    case 'assistant.observation.completed': {
      const frames = ev.status === 'done' ? observationFrames(ev.frames) : undefined
      return {
        ...msg, parts: parts.map((part) => part.kind === 'observation' && part.id === ev.id
          ? { ...part, status: ev.status, evidence: ev.evidence, frames } : part),
      }
    }
    case 'study.quiz':
      return { ...msg, quiz: { url: ev.url, persistId: ev.persistId, title: ev.title, count: ev.count, preview: ev.preview || [] } }
    case 'evidence.checked': // backend modules/agent/evidence.py: each citation, checked before the answer is final
      return { ...msg, evidence: { items: ev.items || [], summary: ev.summary || null } }
    case 'run.completed':
      return {
        ...msg, status: 'done', progress: null, parts: closeSteps(parts, t), stopPending: false, stopError: null,
        completed: { steps: ev.steps, elapsedMs: ev.elapsed_ms, summary: ev.summary },
      }
    case 'run.error': {
      // A step still running when the run ends was cut off: by the user (stopped) or by the failure.
      const cut = ev.code === 'stopped' ? 'stopped' : 'error'
      const ended = parts.map((p) => {
        if (p.kind === 'steps') return { ...p, to: p.to ?? t, calls: p.calls.map((c) => c.status === 'running' ? { ...c, status: cut } : c) }
        if (p.kind === 'observation' && p.status === 'running') return { ...p, status: 'partial' }
        return p
      })
      return { ...msg, status: 'error', progress: null, error: ev.message, parts: ended, stopPending: false, stopError: null }
    }
    default:
      return msg
  }
}

const emptyAnswer = () => ({ id: nextId(), role: 'assistant', status: 'running', text: '', parts: [], progress: null, browser: null, completed: null })

/** Saved messages from the backend → UI messages; answers replay their stored events in order.
 * `savedId` keeps the backend row id, so the note export can name the turns to include. */
export function restoreMessages(saved, frames, activeVideoId = null) {
  const out = []
  for (const m of saved) {
    if (m.role === 'user') {
      const frameIndices = m.frames || []
      const attachmentSourceId = m.video_id || activeVideoId
      const attachments = attachmentSourceId && activeVideoId && attachmentSourceId !== activeVideoId
        ? [] : frameIndices.map((i) => frames.find((f) => f.index === i)).filter(Boolean)
      const images = (m.images || []).map((image) => ({ ...image, url: apiUrl(image.url) }))
      const command = m.command || null
      const options = { web: m.web ?? true, papers: m.papers ?? true, images, frameIndices, attachmentSourceId,
        ...(command ? { command } : {}), ...(m.question_count != null ? { questionCount: m.question_count } : {}) }
      out.push({ id: nextId(), role: 'user', text: m.content, command, attachments, images, options, turnId: m.turn_id || null, savedId: m.id })
      continue
    }
    if (m.manual === 'clip') { // a clip studio card: the request, then the card
      out.push({ id: nextId(), role: 'user', text: m.request || '', command: m.command || null, attachments: [], images: [] })
      out.push({ ...emptyAnswer(), status: 'done', manual: 'clip', range: m.range, format: m.format, source: m.source || null, savedId: m.id })
      continue
    }
    const events = m.events || []
    let msg = events.reduce(applyEvent, emptyAnswer())
    if (m.content && !events.some((e) => e.type === 'assistant.message.delta')) {
      // Saved before answers kept their text in order: the text goes after the steps.
      msg = applyEvent(msg, { type: 'assistant.message.delta', delta: m.content })
    }
    // manual: a replay framed by hand on the timeline (no model, no question): shown as its own card.
    out.push({ ...msg, text: m.content, progress: null, status: m.status === 'done' ? 'done' : 'error',
      manual: m.manual || null, source: m.source || null, turnId: m.turn_id || null, sourceOrder: m.source_order, savedId: m.id })
  }
  return out
}

const EMPTY_MESSAGES = []
const EMPTY_SOURCES = []

function createAgentSessions() {
  const sessions = new Map()
  const subscriptions = new Map()
  const notify = (key) => subscriptions.get(key)?.forEach((listener) => listener())

  const open = (key, initialMessages) => {
    if (!sessions.has(key)) sessions.set(key, { messages: initialMessages, answer: null, replay: null })
    return sessions.get(key)
  }
  const subscribe = (key, listener) => {
    const listeners = subscriptions.get(key) || new Set()
    subscriptions.set(key, listeners)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) subscriptions.delete(key)
    }
  }
  const update = (key, session, fn) => {
    if (sessions.get(key) !== session) return
    session.messages = fn(session.messages)
    notify(key)
  }
  const stop = async (key) => {
    const session = sessions.get(key)
    session?.replay?.abort()
    const active = session?.answer
    if (!active || active.stopping) return
    const requests = [...active.requests]
    if (!requests.length) {
      active.controller.abort()
      return
    }
    const markStop = (stopPending, stopError) => update(key, session, (list) => list.map((message) => (
      message.role === 'assistant' && !message.manual && message.status === 'running'
        ? { ...message, stopPending, stopError } : message
    )))
    active.stopping = true
    markStop(true, null)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10_000)
    const results = await Promise.allSettled(requests.map((id) => stopAgentRun(id, { signal: controller.signal })))
    clearTimeout(timeout)
    if (session.answer !== active) return
    let failed = false
    results.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value?.ok === true) active.stopAcknowledged.set(requests[index], result.value.status)
      else failed = true
    })
    // An acknowledged stop can race a natural completion. Let the stream's terminal
    // event settle the answer so we keep the actual result and final text.
    if (failed) {
      active.stopping = false
      markStop(false, '未确认停止，请重试。')
    }
  }
  const remove = (key) => {
    void stop(key)
    if (sessions.delete(key)) notify(key)
  }
  const dispose = () => {
    for (const [key, session] of sessions) {
      session.answer?.controller.abort()
      session.replay?.abort()
      sessions.delete(key)
      notify(key)
    }
  }
  return { open, subscribe, update, stop, remove, dispose,
    snapshot: (key, fallback) => sessions.get(key)?.messages ?? fallback,
    cancelReplay: (key) => sessions.get(key)?.replay?.abort() }
}

// The app owns each conversation's requests. Mounting a different chat only changes the subscriber.
export function useAgentChatSessions() {
  const [sessions] = useState(createAgentSessions)
  useEffect(() => sessions.dispose, [sessions])
  return sessions
}

function beginAnswer(session) {
  const active = { controller: new AbortController(), requests: new Set(), stopAcknowledged: new Map() }
  session.answer = active
  return active
}

// Reattach to the existing assistant message instead of creating another turn.
async function receiveAnswer(active, request, update, { since = 0, resume = false, replay = false } = {}) {
  const { controller, requests } = active
  if (request.request_id) requests.add(request.request_id)
  let terminal = null
  let cursor = since
  try {
    const receive = (event) => {
      if (event.type === 'run.completed' || event.type === 'run.error') terminal = event
      else update((message) => applyEvent(message, event))
      if (Number.isInteger(event.seq)) cursor = event.seq + 1
    }
    if (replay) await replayAgentRun(request.request_id, receive, controller.signal, { since })
    else await streamAgentRun(request, receive, controller.signal, { since, resume })
    if (!terminal) {
      controller.signal.throwIfAborted()
      throw new Error('与分析服务的连接中断')
    }
  } catch (err) {
    const acknowledged = active.stopAcknowledged.get(request.request_id)
    const stopped = controller.signal.aborted || err.name === 'AbortError' || acknowledged === 'stopped' || acknowledged === 'pending'
    if (!terminal && !stopped && request.request_id && err.code === 'stream_disconnected') {
      return (message) => ({
        ...message, status: 'error', progress: null, error: '连接中断，已保留当前进度',
        resume: { request, since: cursor, replay }, stopPending: false, stopError: null,
      })
    }
    terminal ??= { type: 'run.error', code: stopped ? 'stopped' : 'client', message: stopped ? '已停止' : err.message }
  } finally {
    requests.delete(request.request_id)
  }
  return (message) => applyEvent(message, terminal)
}

// Match the active answer to the saved question. A grouped turn may already have
// answers from other sources, so keep the same order as the persisted conversation.
export function restoreActiveAnswers(agentSessions, conversationKey, initialMessages, runs = []) {
  if (!runs.length) return
  const session = agentSessions.open(conversationKey, initialMessages)
  if (session.answer) return
  const pending = []
  const containsQuestion = (messages, run) => messages.some((message) => message.role === 'user' && message.savedId === run.user_message_id)
  const messages = (runs.every((run) => containsQuestion(session.messages, run)) ? session.messages : initialMessages).slice()
  for (const run of runs) {
    const user = messages.findIndex((message) => message.role === 'user' && message.savedId === run.user_message_id)
    if (user < 0) continue
    const placeholder = (run.events || []).reduce(applyEvent, {
      ...emptyAnswer(), turnId: run.turn_id || null, sourceOrder: run.source_order,
      source: run.turn_id ? run.source : null,
    })
    const first = user + 1
    let index = first
    if (run.turn_id) {
      while (index < messages.length && messages[index].role === 'assistant' && messages[index].turnId === run.turn_id
        && (messages[index].sourceOrder ?? 0) <= run.source_order) index += 1
    }
    const interrupted = messages.findIndex((message) => message.resume?.request.request_id === run.request_id)
    if (interrupted >= 0) messages[interrupted] = placeholder
    else messages.splice(index, 0, placeholder)
    if (placeholder.status === 'running') pending.push({ run, id: placeholder.id })
  }
  const active = pending.length ? beginAnswer(session) : null
  for (const { run } of pending) active.requests.add(run.request_id)
  agentSessions.update(conversationKey, session, () => messages)
  let remaining = pending.length
  for (const { run, id } of pending) {
    const apply = (fn) => agentSessions.update(conversationKey, session, (list) => list.map((message) => message.id === id ? fn(message) : message))
    receiveAnswer(active, { request_id: run.request_id }, apply, { since: run.since, replay: true }).then((finish) => {
      remaining -= 1
      if (!remaining) session.answer = null
      apply(finish)
    })
  }
}

// Imports can start an answer even while their conversation is out of view.
export function submitAgentQuestion({
  agentSessions, conversationKey, videoId, frames = EMPTY_MESSAGES, coverage = null, video = null,
  initialMessages = EMPTY_MESSAGES, sources = EMPTY_SOURCES, question, selected = EMPTY_MESSAGES,
  options = {}, onlySource = null,
}) {
  if (!videoId) return null
  const frameIndices = selected.length ? selected.map((f) => f.index) : options.frameIndices || []
  const attachmentSourceId = options.attachmentSourceId || videoId
  const hasAttachments = frameIndices.length || options.images?.length
  const scope = frameIndices.length ? { type: 'frames', frames: frameIndices } : { type: 'all' }
  const candidates = new Map(sources.filter((source) => source.id).map(({ id, title, duration, kind }) => [id, { id, title, duration, kind }]))
  const activeSource = candidates.get(videoId)
  candidates.set(videoId, { ...activeSource, id: videoId, title: video?.title || activeSource?.title, description: video?.description })
  const requestedIds = options.sourceIds?.length ? options.sourceIds : [videoId]
  const ids = onlySource ? [onlySource] : hasAttachments ? [attachmentSourceId] : requestedIds
  const targets = [...new Set(ids)].map((id) => candidates.get(id)).filter(Boolean)
  if (!targets.length) return null
  const session = agentSessions.open(conversationKey, initialMessages)
  if (session.answer) return null
  const update = (fn) => agentSessions.update(conversationKey, session, fn)
  const grouped = video?.jobId && (candidates.size > 1 || conversationKey !== video.jobId)
  const turnId = grouped ? requestId() : null
  const userMsg = { id: nextId(), role: 'user', text: question, command: options.command || null, turnId,
    attachments: selected, images: options.images || [], options: { ...options, frameIndices, attachmentSourceId } }
  const answers = targets.map((source) => ({ ...emptyAnswer(), source: grouped ? source : null, turnId }))
  const active = beginAnswer(session)
  update((list) => [...list, userMsg, ...answers])
  let remaining = targets.length
  return Promise.all(targets.map(async (target, i) => {
    const apply = (fn) => update((list) => list.map((message) => message.id === answers[i].id ? fn(message) : message))
    const isPrimary = target.id === videoId
    const link = !isPrimary || Boolean(video?.jobId)
    const getsAttachments = target.id === attachmentSourceId
    const available = getsAttachments && frameIndices.length ? selected
      : isPrimary ? frames.filter((f) => f.src && (!f.status || f.status === 'ok')) : []
    const request = {
      video_id: target.id,
      ...(link ? { request_id: requestId() } : {}),
      ...(turnId ? { session_id: conversationKey, turn_id: turnId, source_order: i } : {}),
      link,
      question,
      ...(options.command ? { command: options.command } : {}),
      ...(options.command === QUIZ_COMMAND ? { question_count: options.questionCount ?? quizQuestionCount(question) } : {}),
      scope: getsAttachments ? scope : { type: 'all' },
      web: options.web ?? true,
      papers: options.papers ?? true,
      images: getsAttachments ? (options.images || []).map((image) => image.id) : [],
      frames: available.map(({ index, time }) => ({ index, time })),
      coverage: isPrimary && coverage ? { ok: coverage.ok, total: coverage.total, missing_ranges: coverage.missing_ranges } : undefined,
      video: target.title ? { title: target.title, description: target.description || '' } : undefined,
    }
    const finish = await receiveAnswer(active, request, apply)
    remaining -= 1
    if (!remaining) session.answer = null
    apply(finish)
  }))
}

export function useAgentChat({ agentSessions, conversationKey, videoId, frames, coverage = null, video = null, initialMessages = EMPTY_MESSAGES, sources = EMPTY_SOURCES }) {
  const subscribe = useCallback((listener) => agentSessions.subscribe(conversationKey, listener), [agentSessions, conversationKey])
  const snapshot = useCallback(() => agentSessions.snapshot(conversationKey, initialMessages), [agentSessions, conversationKey, initialMessages])
  const messages = useSyncExternalStore(subscribe, snapshot)
  const open = useCallback(() => agentSessions.open(conversationKey, initialMessages), [agentSessions, conversationKey, initialMessages])
  const update = useCallback((session, fn) => agentSessions.update(conversationKey, session, fn), [agentSessions, conversationKey])
  const running = messages.some((m) => m.role === 'assistant' && m.status === 'running')
  const stopping = messages.some((m) => m.role === 'assistant' && m.status === 'running' && m.stopPending)

  // The selected task stays separate from the question typed by the user.
  const send = useCallback((question, selected, options = {}, onlySource = null) => submitAgentQuestion({
    agentSessions, conversationKey, videoId, frames, coverage, video, initialMessages, sources, question, selected, options, onlySource,
  }), [agentSessions, conversationKey, videoId, frames, coverage, video, initialMessages, sources])

  const regenerate = useCallback((answerId) => {
    const i = messages.findIndex((m) => m.id === answerId)
    if (i < 0) return
    const answer = messages[i]
    if (answer.resume) {
      const session = open()
      if (session.answer) return
      const active = beginAnswer(session)
      const apply = (fn) => update(session, (list) => list.map((m) => m.id === answerId ? fn(m) : m))
      apply((message) => ({ ...message, status: 'running', error: null, resume: null }))
      return receiveAnswer(active, answer.resume.request, apply, { since: answer.resume.since, resume: true, replay: answer.resume.replay }).then((finish) => {
        session.answer = null
        apply(finish)
      })
    }
    const question = messages.slice(0, i).reverse().find((m) => m.role === 'user')
    if (!question) return
    const sourceId = answer.source?.id || question.options?.attachmentSourceId
    return send(question.text, question.attachments || [], {
      ...question.options, ...(question.command ? { command: question.command } : {}),
    }, sourceId)
  }, [messages, open, send, update])

  const stop = useCallback(() => agentSessions.stop(conversationKey), [agentSessions, conversationKey])
  const cancelReplay = useCallback(() => agentSessions.cancelReplay(conversationKey), [agentSessions, conversationKey])

  // A stretch framed on the timeline, replayed without the model; the card shows while it loads.
  const replay = useCallback(async (start, end) => {
    if (!video?.jobId) return
    const id = nextId()
    const source = video.jobId !== conversationKey ? sources.find((item) => item.id === video.jobId) : null
    const base = { ...emptyAnswer(), id, source, manual: 'replay', range: [start, end] }
    const session = open()
    update(session, (list) => [...list, base])
    session.replay?.abort()
    const ctl = new AbortController()
    session.replay = ctl
    try {
      const body = await manualReplay(video.jobId, start, end, { signal: ctl.signal })
      const msg = body.events.reduce(applyEvent, base)
      update(session, (list) => list.map((m) => (m.id === id ? { ...msg, status: 'done' } : m)))
    } catch (err) {
      const stopped = err.name === 'AbortError' || ctl.signal.aborted
      update(session, (list) => list.map((m) => (m.id === id
        ? { ...m, status: stopped ? 'stopped' : 'error', error: stopped ? '已取消慢放' : err.message } : m)))
    } finally {
      if (session.replay === ctl) session.replay = null
    }
  }, [video, conversationKey, sources, open, update])

  // "我要这段的 GIF": the clip studio card, no model; the person's words stay above it.
  const studio = useCallback((text, range, format, options = {}) => {
    const user = { id: nextId(), role: 'user', text, command: options.command || null, attachments: [], images: [] }
    const source = video?.jobId !== conversationKey ? sources.find((item) => item.id === video?.jobId) : null
    const card = { ...emptyAnswer(), source, status: 'done', manual: 'clip', range, format }
    update(open(), (list) => [...list, user, card])
    if (video?.jobId) saveStudio(video.jobId, text, range, format, options.command).catch(() => {}) // kept with the session; the card works either way
  }, [video, conversationKey, sources, open, update])

  return { messages, send, regenerate, stop, running, stopping, replay, cancelReplay, studio }
}
