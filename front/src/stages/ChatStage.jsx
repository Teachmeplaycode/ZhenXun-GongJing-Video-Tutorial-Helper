import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import gsap from 'gsap'
import MessageBubble from '../components/MessageBubble'
import Composer, { loadSwitches } from '../components/Composer'
import ChaptersPanel from '../components/ChaptersPanel'
import StepsTab from '../components/bench/StepsTab'
import CompareTab from '../components/bench/CompareTab'
import { IconArrowDown } from '../components/Icons'
import { useAgentChat } from '../api/useAgentChat'
import { useConversationSelection } from '../api/useConversationSelection'
import TurnNavigation from '../components/TurnNavigation'
import { completeQuestion, fetchSuggestions, uploadAttachment } from '../api/client'
import AnimatedContent from '../components/react-bits/AnimatedContent'
import { WORKSPACE_CONTENT } from '../config/workspace'
import { prefersReducedMotion } from '../lib/motion'
import { screenStep, speechStep } from './AnalyzeHud'
import Avatar from '../components/Avatar'
import { collectCited, collectExtras } from '../lib/extraFrames'
import { clipIntent, rangeIn } from '../lib/clipIntent'
import ClipStudio from '../components/ClipStudio'
import Workbench from '../components/Workbench'
import NotesTab from '../components/bench/NotesTab'

const STICK_THRESHOLD = 48 // px from bottom that still counts as "following"
// 114.25 → "01:54.3" (the agent reads tenths; whole seconds stay "01:54")
const fineClock = (t) => {
  const tenths = Math.round(t * 10)
  const m = Math.floor(tenths / 600)
  const s = (tenths - m * 600) / 10
  return `${String(m).padStart(2, '0')}:${s % 1 ? s.toFixed(1).padStart(4, '0') : String(s).padStart(2, '0')}`
}

// onPickFrames: open the timeline so frames can be picked as attachments.
// onExtras: receives the frames replayed or looked at closer in this conversation, for the timeline;
// onCited the times the answers point at; onBusy whether an answer (or a replay) is in progress.
// replayRequest { start, end, key }: a stretch framed on the timeline to replay now, without the model.
// clip { start, end }: a stretch framed on the timeline to ask about; the question asks to replay it first.
export default function ChatStage({ active, video, frames, duration = null, onSeek = null, coverage = null, transcript = null, screentext = null, chapters = null, pictures = false, visionEnabled = true, activeChapter = null, onChapterSelect = null, onChapterHover = null, initialMessages, selected, onClearSelection, onRemoveFrame, onPickFrames, onExtras = null, onCited = null, onBusy = null, replayRequest = null, clip = null, onClearClip = null, framesPanel = null, onOpenSession = null }) {
  const { messages, send, regenerate, stop, running, replay, cancelReplay, studio } = useAgentChat({ videoId: video?.videoId, frames, coverage, video, initialMessages })
  // The workbench sidebar: open or not and which tab, remembered across visits.
  const [bench, setBench] = useState(() => {
    try {
      const saved = localStorage.getItem('bench.open') // never chosen: open on a wide screen, where it fits beside the chat
      return { open: saved === null ? window.innerWidth >= 1280 : saved === '1', tab: localStorage.getItem('bench.tab') || 'chapters' }
    } catch {
      return { open: false, tab: 'chapters' }
    }
  })
  const setBenchOpen = useCallback((open) => setBench((b) => ({ ...b, open })), [])
  const setBenchTab = useCallback((tab) => setBench((b) => ({ ...b, tab, open: true })), [])
  const seekKey = framesPanel?.props.seek?.key
  useEffect(() => { if (seekKey) setBenchTab('frames') }, [seekKey, setBenchTab])
  useEffect(() => {
    try {
      localStorage.setItem('bench.open', bench.open ? '1' : '0')
      localStorage.setItem('bench.tab', bench.tab)
    } catch {
      // private mode: the sidebar still works for this visit
    }
  }, [bench])
  const extras = useMemo(() => collectExtras(messages), [messages])
  const extrasKey = extras.map((g) => `${g.id}:${g.frames.length}`).join('|')
  useEffect(() => {
    onExtras?.(extras)
    // only when a group arrives or grows, not on every streamed token
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extrasKey])
  const cited = useMemo(() => collectCited(messages, duration), [messages, duration])
  const citedKey = cited.map((c) => `${c.time}:${c.n}`).join('|')
  useEffect(() => {
    onCited?.(cited)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [citedKey])
  useEffect(() => { onBusy?.(running) }, [running, onBusy])

  // Questions written for this very video (backend modules/suggest.py), once its speech and on-screen
  // text are read; until then, and if they can't be made, the general ones.
  const [tailored, setTailored] = useState([])
  const jobId = video?.jobId
  const conversationSelection = useConversationSelection(jobId, messages)
  const fresh = !messages.length
  useEffect(() => {
    if (!jobId || !fresh) return undefined
    let stopped = false
    let timer = null
    const ctl = new AbortController()
    const poll = async (tries) => {
      try {
        const r = await fetchSuggestions(jobId, { signal: ctl.signal })
        if (stopped) return
        if (r.status === 'done') {
          setTailored(r.questions.map((q) => ({ title: q.label, description: q.hint || '为这个视频推荐', question: q.question, tailored: true })))
          return
        }
        if (r.status === 'failed') return
      } catch {
        if (stopped) return
      }
      if (tries > 0) timer = setTimeout(() => poll(tries - 1), 4000)
    }
    poll(60) // about four minutes: long videos read their text for a while
    return () => { stopped = true; clearTimeout(timer); ctl.abort() }
  }, [jobId, fresh])
  // A replay framed before this chat opened belongs to another video (or an earlier visit): ignore it.
  const openedAt = useRef(Date.now())
  useEffect(() => {
    if (!replayRequest || running || replayRequest.key < openedAt.current) return
    followRef.current = true
    setFollowing(true)
    navigationLockRef.current = false
    replay(replayRequest.start, replayRequest.end)
    // only a new request replays, not a re-render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replayRequest?.key])
  const [draft, setDraft] = useState('')
  const [command, setCommand] = useState(null)
  const [following, setFollowing] = useState(true)
  const scrollRef = useRef(null)
  const followRef = useRef(true)
  const jumpRef = useRef(null)
  const chatRef = useRef(null)
  const messageRefs = useRef(new Map())
  const navigationLockRef = useRef(false)
  const targetTimerRef = useRef(0)
  const [compactDirectory, setCompactDirectory] = useState(true)
  const [activeTurnKey, setActiveTurnKey] = useState(null)
  const latestTurns = useRef(conversationSelection.turns)
  latestTurns.current = conversationSelection.turns
  const turnIdentity = conversationSelection.turns.map((turn) => `${turn.key}:${turn.anchorId}`).join('|')

  useLayoutEffect(() => {
    const chat = chatRef.current
    if (!chat) return undefined
    const measure = () => setCompactDirectory(chat.clientWidth < 680)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(chat)
    return () => observer.disconnect()
  }, [])

  // Read the actual visible question, including after images or tool panels change height.
  // Token updates don't reattach observers or cache increasingly stale absolute positions.
  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return undefined
    let frame = 0
    const update = () => {
      frame = 0
      const turns = latestTurns.current
      if (!turns.length) return
      const top = scroll.getBoundingClientRect().top + 48
      let current = turns[0].key
      for (const turn of turns) {
        const node = messageRefs.current.get(turn.anchorId)
        if (node && node.getBoundingClientRect().top <= top) current = turn.key
        else break
      }
      if (followRef.current && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < STICK_THRESHOLD) current = turns.at(-1).key
      setActiveTurnKey((old) => old === current ? old : current)
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }
    scroll.addEventListener('scroll', schedule, { passive: true })
    const observer = new ResizeObserver(schedule)
    observer.observe(scroll)
    if (scroll.firstElementChild) observer.observe(scroll.firstElementChild)
    schedule()
    return () => { scroll.removeEventListener('scroll', schedule); observer.disconnect(); cancelAnimationFrame(frame) }
  }, [turnIdentity, active])
  useEffect(() => () => clearTimeout(targetTimerRef.current), [])

  const jumpToTurn = useCallback((key) => {
    const turn = latestTurns.current.find((item) => item.key === key)
    const node = turn && messageRefs.current.get(turn.anchorId)
    const scroll = scrollRef.current
    if (!node || !scroll) return
    navigationLockRef.current = true
    followRef.current = false
    setFollowing(false)
    setActiveTurnKey(key)
    const top = Math.max(0, node.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - 8)
    const far = Math.abs(top - scroll.scrollTop) > scroll.clientHeight * 2
    scroll.scrollTo({ top, behavior: prefersReducedMotion() || far ? 'auto' : 'smooth' })
    node.focus({ preventScroll: true })
    messageRefs.current.forEach((element) => element.removeAttribute('data-turn-target'))
    node.setAttribute('data-turn-target', '')
    clearTimeout(targetTimerRef.current)
    targetTimerRef.current = setTimeout(() => node.removeAttribute('data-turn-target'), 900)
  }, [])

  useEffect(() => {
    if (!active) stop()
  }, [active, stop])

  // Sticky-bottom: follow the stream unless the user scrolled up; then offer a way back.
  const onScroll = () => {
    const el = scrollRef.current
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD
    followRef.current = near && !navigationLockRef.current
    setFollowing(followRef.current)
  }
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && messages.length && followRef.current) el.scrollTop = el.scrollHeight
  }, [messages, active])
  useLayoutEffect(() => {
    if (!following && jumpRef.current && !prefersReducedMotion()) {
      gsap.fromTo(jumpRef.current, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.2, ease: 'power2.out' })
    }
  }, [following])
  const jumpToEnd = () => {
    const el = scrollRef.current
    navigationLockRef.current = false
    followRef.current = true
    setFollowing(true)
    el.scrollTo({ top: el.scrollHeight, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }

  // The question typed on the import screen: asked right away when it came with 「带着问题看」, else
  // seeded into the input to edit and send. Once per video.
  const seeded = useRef(null)
  useEffect(() => {
    if (!video?.task || messages.length || seeded.current === video.jobId) return
    seeded.current = video.jobId
    if (video.autoAsk) ask(video.task)
    else setDraft(video.task)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.jobId])

  // Suggested questions as pills above the input: the ones written for this video, else general ones,
  // less those already asked. They also seed the grey Tab completion, with the questions asked before.
  const asked = messages.filter((m) => m.role === 'user').map((m) => m.text)
  const suggestions = (tailored.length ? tailored : pictures ? WORKSPACE_CONTENT.pictureSuggestions : WORKSPACE_CONTENT.suggestions)
    .filter((s) => !asked.includes(s.question))
  const hints = [...suggestions.map((s) => s.question), ...asked]

  const ask = (question, switches = {}) => {
    const chosenCommand = switches.command || null
    if ((!question && !clip && !chosenCommand) || running) return false
    navigationLockRef.current = false
    followRef.current = true
    setFollowing(true)
    // "我要这段的 GIF": the clip studio, not the model. Its stretch: the times written, else the
    // stretch framed on the timeline, else around the last time an answer cited, else the start.
    const wants = pictures ? null : chosenCommand === 'GIF'
      ? clipIntent(question) || { format: /mp4|视频|有声|声音/i.test(question) ? 'mp4' : 'gif' }
      : chosenCommand ? null : question ? clipIntent(question) : null
    if (wants && video?.jobId) {
      const last = cited.length ? cited[cited.length - 1].time : null
      const range = rangeIn(question, duration ?? Infinity) || (clip ? [clip.start, clip.end] : null)
        || (last !== null ? [Math.max(0, last - 1), last + 2] : [0, Math.min(3, duration || 3)])
      studio(question, range, wants.format, { command: chosenCommand })
      setDraft('')
      setCommand(null)
      onClearClip?.()
      return true
    }
    // A framed stretch: say so in the question, which makes the agent replay it before answering.
    const q = clip ? `慢放 ${fineClock(clip.start)} 到 ${fineClock(clip.end)}：${question || '这段发生了什么？'}` : question
    send(q, selected, switches)
    setDraft('')
    setCommand(null)
    onClearSelection()
    onClearClip?.()
    return true
  }

  const scopeNote = pictures
    ? `范围：${selected.length ? `已选 ${selected.length} 张` : '全部图片'}${screentext ? ` · 图片文字 ${screenStep(screentext).value || '等待'}` : ''}`
    : `范围：${clip ? `先慢放 ${fineClock(clip.start)}–${fineClock(clip.end)}` : selected.length ? `已选 ${selected.length} 帧` : '整段视频'}${transcript ? ` · 语音 ${speechStep(transcript).value || '等待'}` : ''}${screentext ? ` · 字幕 ${screenStep(screentext).value || '等待'}` : ''}`

  const chapterList = chapters?.status === 'done' ? chapters.chapters || [] : []
  const [busyTabs, setBusyTabs] = useState({}) // tabs with a job running: a pulsing dot on the tab and the handle
  const [stepsToNotes, setStepsToNotes] = useState(0) // bumped by 导入笔记 on the steps tab: the notes tab starts a note from them
  const conversation = {
    ...conversationSelection,
    onJump: (key) => { jumpToTurn(key); if (window.matchMedia('(max-width: 900px)').matches) setBenchOpen(false) },
    onReview: () => { conversationSelection.onSelectingChange(true); setBenchTab('notes') },
  }
  const panels = {
    // Phones: the frame grid lives here (the timeline is gone); a choice made in it closes the workbench.
    ...(framesPanel ? { frames: React.cloneElement(framesPanel, { onClose: () => setBenchOpen(false) }) } : {}),
    chapters: <ChaptersPanel data={chapters} onSeek={onSeek} embedded active={activeChapter}
      onSelect={onChapterSelect} onHover={onChapterHover} />,
    steps: <StepsTab video={video} onSeek={onSeek} onBusy={(b) => setBusyTabs((t) => ({ ...t, steps: b }))}
      onStuck={(s, kind) => {
        if (kind === 'content') { setDraft(`第 ${s.n} 步「${s.action}」这里我没看懂，能展开讲讲吗？`); return }
        setCommand('卡点'); setDraft(`我做到第 ${s.n} 步「${s.action}」卡住了，下一步该怎么做？（可以附上截图）`)
      }}
      onToNotes={() => { setStepsToNotes((n) => n + 1); setBenchTab('notes') }} />,
    compare: <CompareTab video={video} onSeek={onSeek} onOpenSession={onOpenSession} onBusy={(b) => setBusyTabs((t) => ({ ...t, compare: b }))} />,
    notes: <NotesTab video={video} messages={messages} conversation={conversation} stepsToNotes={stepsToNotes} />,
  }

  return (
    <div className="chat-shell" data-bench={bench.open || undefined}>
    <div ref={chatRef} className="chat" data-turn-rail={!compactDirectory && conversation.turns.length > 0 || undefined}>
      <TurnNavigation conversation={conversation} activeKey={activeTurnKey} compact={compactDirectory} onJump={jumpToTurn} />
      <div className="chat__reading">
      <div ref={scrollRef} className="chat__scroll" onScroll={onScroll}
        onWheel={() => { navigationLockRef.current = false }} onTouchStart={() => { navigationLockRef.current = false }}
        onKeyDown={(e) => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) navigationLockRef.current = false }}>
        <div className="chat__thread">
          {!messages.length ? (
            <AnimatedContent className="chat__empty" distance={12} duration={0.5}>
              <div className="chat__agent">
                <Avatar role="assistant" animated />
                <span className="chat__agent-copy">
                  <strong>帧寻 Agent</strong>
                  <span>视频理解与事实核验</span>
                </span>
              </div>
              <h1 className="h1">{pictures ? '关于这组图片，你想知道什么？' : '关于这段视频，你想知道什么？'}</h1>
              {pictures ? (
                <p className="body-sm muted">默认理解全部图片；在左边把某几张「选作附件」，就只针对它们提问。</p>
              ) : (
                <div className="chat__starts" aria-label="可以从这里开始">
                  {[
                    ['ask', '直接提问', '在下面输入，回答会标出视频里的出处', () => document.querySelector('.composer__input')?.focus()],
                    ['stuck', '卡住了，发截图', '附上你屏幕的截图，说出你在第几步、下一步点哪里', () => document.querySelector('.composer__pill--stuck, .composer [title^="附上图片"]')?.click()],
                    ['steps', '看操作步骤', '按顺序列出每一步，配画面，自动检查漏步', () => setBenchTab('steps')],
                    ['notes', '整理笔记', '图文笔记，可导出 Markdown、长图、PDF', () => setBenchTab('notes')],
                  ].map(([key, title, note, go]) => (
                    <button key={key} type="button" className="chat__start" data-start={key} onClick={go}>
                      <strong>{title}</strong><span>{note}</span>
                    </button>
                  ))}
                </div>
              )}
            </AnimatedContent>
          ) : (
            messages.map((m) => (
              <div key={m.id} className="chat__message-anchor" data-message-id={m.id} tabIndex={-1}
                ref={(node) => { if (node) messageRefs.current.set(m.id, node); else messageRefs.current.delete(m.id) }}>
              <MessageBubble message={m} onStop={stop} onTime={onSeek} duration={duration} pictures={pictures}
                renderStudio={(msg) => <ClipStudio jobId={video?.jobId} title={video?.title} duration={duration} frames={frames} range={msg.range} format={msg.format} />}
                onRegenerate={m.role === 'assistant' && !running ? () => { navigationLockRef.current = false; followRef.current = true; regenerate(m.id) } : null} />
              </div>
            ))
          )}
          <div className="chat__anchor" />
        </div>
      </div>
      {!following && messages.length ? (
        <button ref={jumpRef} type="button" className="chat__jump" onClick={jumpToEnd} aria-label="回到底部">
          <IconArrowDown size={14} /> {running ? '回到最新' : '回到底部'}
        </button>
      ) : null}
      </div>
      {!visionEnabled ? <p className="mono-sm muted">仅文字模式。截图问答需启用视觉模型。</p> : null}
      <Composer
        draft={draft}
        setDraft={setDraft}
        command={command}
        setCommand={setCommand}
        running={running}
        onSend={ask}
        onStop={stop}
        selected={selected}
        onRemoveFrame={onRemoveFrame}
        onClearSelection={onClearSelection}
        onPickFrames={pictures ? null : framesPanel ? () => setBenchTab('frames') : onPickFrames}
        clip={clip}
        onClearClip={onClearClip}
        scopeNote={scopeNote}
        suggestions={suggestions}
        stuckPill={!pictures && visionEnabled}
        onSuggest={(question) => ask(question, loadSwitches())}
        onUpload={video?.jobId && visionEnabled ? (file) => uploadAttachment(video.jobId, file) : null}
        complete={video?.jobId && !pictures ? (text, signal) => completeQuestion(video.jobId, text, { signal }) : null}
        hints={hints}
      />
    </div>
    <Workbench open={bench.open} onOpenChange={setBenchOpen} tab={bench.tab} onTab={setBenchTab} panels={panels} hide={[...(pictures ? ['chapters', 'steps', 'compare'] : []), ...(framesPanel ? [] : ['frames'])]}
      badges={{ chapters: chapters?.status === 'running' ? 'busy' : chapterList.length || null,
        steps: busyTabs.steps ? 'busy' : null, compare: busyTabs.compare ? 'busy' : null }} />
    </div>
  )
}
