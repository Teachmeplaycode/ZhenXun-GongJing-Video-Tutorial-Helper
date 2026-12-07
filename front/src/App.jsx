import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import gsap from 'gsap'
import TimelineTray from './components/TimelineTray'
import BackButton from './components/BackButton'
import ConversationSidebar from './components/ConversationSidebar'
import WorkspaceRail from './components/WorkspaceRail'
import { HistoryDrawer } from './components/SessionList'
import { IconFilm, IconHistory, IconPanel, IconPlus, IconUser } from './components/Icons'
import { useTheme } from './lib/theme'
import HeroOrnaments from './components/HeroOrnaments'
import HomeTicker from './components/HomeTicker'
import Wordmark from './components/Wordmark'
import SnakeMark from './components/SnakeMark'
import useMobileViewport from './lib/useMobileViewport'
import ClickSpark from './components/ClickSpark'
import DockNav from './components/DockNav'
import ImportPanel, { loadSampling } from './stages/ImportPanel'
import { apiUrl, createLinkJob, deleteSource, downloadClip, fetchChapters, fetchCuts, fetchSource, getHealth, getLinkJob, getSession, signOut, linkFrameUrl, retryLinkJob, streamLinkJob, uploadImages, uploadVideo } from './api/client'
import useSessionLibrary from './hooks/useSessionLibrary'
import { hasConfiguredCloudKey, missingRequiredItems, needsLocalAiSetup } from './lib/envCheck'
import EvidenceBadge from './components/EvidenceBadge'
import { EvidenceContext } from './lib/evidence'
import { mockUpload } from './api/mock'
import { restoreActiveAnswers, restoreMessages, submitAgentQuestion, useAgentChatSessions } from './api/useAgentChat'
import { pickFrameCount, syntheticFrames } from './lib/video'
import { startClientOcr } from './lib/clientOcr'
import { token } from './lib/tokens'
import { DUR, EASE, prefersReducedMotion } from './lib/motion'
import { captureWindowOrigin } from './lib/window-motion'
import { fmtTime } from './lib/format'
import { BRAND } from './config/workspace'
import { hasSourceIssue, importProgressPatch, videoImportOverview } from './lib/importProgress'
import { samplingSpec } from './components/SamplingOptions'
import { loadSwitches } from './components/Composer'
import { clipIntent } from './lib/clipIntent'
import './styles/desktop-workspace.css'

const SculptureCanvas = lazy(() => import('./components/SculptureCanvas'))
const ChatStage = lazy(() => import('./stages/ChatStage'))
const TimelineSculpture = lazy(() => import('./components/TimelineSculpture'))
const StudyWorkspace = lazy(() => import('./study/StudyWorkspace'))
const SettingsPage = lazy(() => import('./components/SettingsPage'))
const MemberDialog = lazy(() => import('./components/MemberDialog'))
const GuideDialog = lazy(() => import('./components/GuideDialog'))
const DocsDialog = lazy(() => import('./components/DocsDialog'))
const ProfileDrawer = lazy(() => import('./components/ProfileDrawer'))
const FramePicker = lazy(() => import('./components/FramePicker'))
const PictureGallery = lazy(() => import('./components/PictureGallery'))
const SourcePlayer = lazy(() => import('./components/SourcePlayer'))
const UploadMask = lazy(() => import('./stages/UploadMask'))
const AnalyzeHud = lazy(() => import('./stages/AnalyzeHud'))
const MobileProcessing = lazy(() => import('./stages/MobileProcessing'))
const CommandPalette = lazy(() => import('./components/CommandPalette'))
const EnvironmentSetupDialog = lazy(() => import('./components/EnvironmentSetupDialog'))

// The standalone sample keeps its walkthrough; real imports open the conversation on send.
const STEPS = [
  { n: '01', label: '导入视频', picturesLabel: '导入图片', stages: ['idle'] },
  { n: '02', label: '解析时间轴', picturesLabel: '读取图片', stages: ['uploading', 'analyzing', 'ready'] },
  { n: '03', label: '对话分析', stages: ['chat', 'pictures'] }, // pictures: an image post's page, straight from import
]
const GUIDE_SEEN = 'zhenxun.guide.v1' // localStorage: the walkthrough has been shown once
const SAMPLE_META = { name: '示例素材.mp4', size: 0, type: 'video/mp4', duration: 192, width: 1920, height: 1080, sample: true }
const EMPTY_ANALYSIS = { meta: false, frames: 0, total: 0, missing: 0, index: false, transcript: null, screentext: null }
const CACHED_SOURCE = { state: 'cache' }
// Frames sampled before chat may start while the rest keep arriving in the background.
const EARLY_CHAT_FRAMES = 16
const WIPE_PIXEL_COUNT = 160
const WIPE_PIXELS = Array.from({ length: WIPE_PIXEL_COUNT }, (_, index) => index)
const DOCKED_SIDEBAR = '(min-width: 1100px)'
const DRAWER_WORKBENCH = '(max-width: 1179px)'
const SIDEBAR_PREFERENCE = 'frameseek.desktop-sidebar'

function pixelDelay(index, reverse = false) {
  const columns = window.innerWidth <= 860 ? 10 : 16
  const rows = Math.ceil(WIPE_PIXEL_COUNT / columns)
  const x = index % columns
  const y = Math.floor(index / columns)
  return (reverse ? (columns - 1 - x) + (rows - 1 - y) : x + y) * 0.009
}

// Missing-frame reasons as sent in a job snapshot (live events carry the message themselves).
const MISSING_REASONS = {
  trial: '试看限制，无法读取',
  unreachable: '播放地址均无法读取',
  timeout: '读取超时',
  error: '解码失败',
  interrupted: '抓取被中断（后端重启）',
}

// Partial coverage is a normal outcome: say what is missing and keep going.
function coverageNotice(coverage) {
  if (!coverage || !coverage.total) return ''
  if (!coverage.ok) return '没有取到任何画面，仍可基于视频标题和简介对话，也可以稍后补抓'
  if (!coverage.missing) return ''
  const ranges = coverage.missing_ranges.slice(0, 3).map(([a, b]) => `${fmtTime(a)}–${fmtTime(b)}`).join('、')
  const more = coverage.missing_ranges.length > 3 ? ' 等' : ''
  return `已获取 ${coverage.ok}/${coverage.total} 帧，${ranges}${more} 未取得画面；可以直接对话，也可以补抓`
}

// Frames in time order: shot-fill keyframes arrive later with higher indexes (backend modules/frames/job.py).
const byTime = (list) => [...list].sort((a, b) => a.time - b.time)

const screentextActive = (screentext) => ['pending', 'running'].includes(screentext?.status)
const visibleScreentext = (screentext, enabled = true) =>
  enabled && screentext?.status !== 'disabled' ? screentext ?? null : null

function readSettingsTab() {
  const match = /^#\/settings(?:\/(model|routing|quiz|env|accounts|runtime))?\/?$/.exec(window.location.hash)
  if (!match) return null
  return match[1] === 'quiz' ? 'routing' : (match[1] || 'model')
}

function rememberConversation(conversation) {
  const state = { ...window.history.state }
  if (conversation) state.frameSeekConversation = conversation
  else delete state.frameSeekConversation
  window.history.replaceState(state, '')
}

export default function App() {
  const desktopApp = typeof window !== 'undefined' && Boolean(window.frameSeekDesktop)
  const mobile = useMobileViewport()
  const [stage, setStage] = useState(() => (desktopApp ? 'chat-lobby' : 'idle'))
  const [importPanelKey, setImportPanelKey] = useState(0)
  const [conversationId, setConversationId] = useState(null)
  const [studyView, setStudyView] = useState(null)
  const [studyMounted, setStudyMounted] = useState(false)
  const quizOpenerRef = useRef(null)
  const pendingQuizRef = useRef(null)
  useEffect(() => {
    if (studyView) setStudyMounted(true)
  }, [studyView])
  const flushPendingQuiz = useCallback(() => {
    const pending = pendingQuizRef.current
    if (!pending || !quizOpenerRef.current) return
    pendingQuizRef.current = null
    Promise.resolve(quizOpenerRef.current(pending.quiz)).then(pending.resolve, pending.reject)
  }, [])
  const openStudyQuiz = useCallback((quiz) => {
    if (quizOpenerRef.current) return quizOpenerRef.current(quiz)
    return new Promise((resolve, reject) => {
      pendingQuizRef.current = { quiz, resolve, reject }
      setStudyMounted(true)
    })
  }, [])
  const lastConversation = useRef(null)
  const [viewKey, setViewKey] = useState(null)
  const [importActivities, setImportActivities] = useState({})
  const importActivity = importActivities[conversationId || viewKey] || null
  const agentSessions = useAgentChatSessions()
  const updateActivity = useCallback((id, update) => {
    setImportActivities((activities) => {
      const next = update(activities[id])
      return next === activities[id] ? activities : { ...activities, [id]: next }
    })
  }, [])
  const moveActivity = (draft, id) => {
    setImportActivities(({ [draft]: activity, ...rest }) => ({ ...rest, [id]: activity }))
  }
  const [meta, setMeta] = useState(null)
  const [video, setVideo] = useState(null)
  useEffect(() => {
    if (conversationId && video?.jobId) {
      lastConversation.current = { conversationId, sourceId: video.jobId }
    }
  }, [conversationId, video?.jobId])
  const [uploadProgress, setUploadProgress] = useState(0)
  const [maskMounted, setMaskMounted] = useState(false)
  const [analysis, setAnalysis] = useState(EMPTY_ANALYSIS)
  const [frames, setFrames] = useState([])
  const [notice, setNotice] = useState('')
  const [clipToast, setClipToast] = useState(null) // cutting a GIF / MP4: { text, error }
  const [selected, setSelected] = useState([])
  const [importError, setImportError] = useState('')
  const [coverage, setCoverage] = useState(null)
  const [initialMessages, setInitialMessages] = useState([])
  const {
    sessions,
    sessionFolders,
    sessionsError,
    setSessionsError,
    refreshSessions,
    dropSessionLocal,
    removeSession: removeSavedSession,
    handleCreateFolder,
    handleRenameFolder,
    handleDeleteFolder,
    handleMoveSession,
  } = useSessionLibrary()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [envSetupStatus, setEnvSetupStatus] = useState(null)
  const [envSetupLocalAi, setEnvSetupLocalAi] = useState(null)
  const [envSetupOpen, setEnvSetupOpen] = useState(false)
  const inConversation = stage === 'chat' || stage === 'pictures'
  const chatLobby = stage === 'chat-lobby'
  const desktopLayout = !mobile && (inConversation || chatLobby)
  const [dockedSidebar, setDockedSidebar] = useState(() => window.matchMedia(DOCKED_SIDEBAR).matches)
  const [sidebarPinned, setSidebarPinned] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_PREFERENCE) !== '0' } catch { return true }
  })
  const [sidebarDrawerOpen, setSidebarDrawerOpen] = useState(false)
  const sidebarToggleRef = useRef(null)
  const sidebarOpen = dockedSidebar ? sidebarPinned : sidebarDrawerOpen
  useEffect(() => {
    const media = window.matchMedia(DOCKED_SIDEBAR)
    const onChange = () => {
      setDockedSidebar(media.matches)
      setSidebarDrawerOpen(false)
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  const [settingsTab, setSettingsTab] = useState(readSettingsTab)
  const [settingsVersion, setSettingsVersion] = useState(0)
  const [settingsFocus, setSettingsFocus] = useState(null)
  const [settingsEntranceOrigin, setSettingsEntranceOrigin] = useState(null)
  const settingsReturnFocus = useRef(null)
  const openSettings = (tab = 'model', focus = null, control = document.activeElement) => {
    settingsReturnFocus.current = control?.closest('.more-menu')?.querySelector('.btn--more') || control
    setSettingsEntranceOrigin(captureWindowOrigin(control))
    setSettingsFocus(focus)
    window.history.pushState({ ...window.history.state, frameSeekSettingsFromWorkspace: true }, '', `#/settings/${tab}`)
    setSettingsTab(tab)
  }
  const changeSettingsTab = (tab) => {
    window.history.replaceState(window.history.state, '', `#/settings/${tab}`)
    setSettingsTab(tab)
  }
  const closeSettings = useCallback(() => {
    if (window.history.state?.frameSeekSettingsFromWorkspace) window.history.back()
    else {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
      setSettingsEntranceOrigin(null)
      setSettingsTab(null)
    }
  }, [])
  useEffect(() => {
    const sync = () => {
      setSettingsTab(readSettingsTab())
      setSettingsFocus(null)
      setSettingsEntranceOrigin(null)
    }
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    return () => { window.removeEventListener('popstate', sync); window.removeEventListener('hashchange', sync) }
  }, [])
  useLayoutEffect(() => {
    if (settingsTab || !settingsReturnFocus.current) return
    const target = settingsReturnFocus.current
    settingsReturnFocus.current = null
    if (target.isConnected && target.getClientRects().length) target.focus({ preventScroll: true })
    if (document.activeElement !== target) document.querySelector('.workspace-rail__settings, .btn--more')?.focus({ preventScroll: true })
  }, [settingsTab])
  const [publicDemo, setPublicDemo] = useState(false) // the web demo: no platform logins
  // The web demo's account: { user, oauth }; the sign-in dialog when open: { mode, reason }.
  const [member, setMember] = useState(null)
  const [memberDialog, setMemberDialog] = useState(null)
  const [guideDialog, setGuideDialog] = useState(null) // the mascot's walkthrough; opens by itself on a first visit to the web demo
  const [docsDialog, setDocsDialog] = useState(null)
  const [picker, setPicker] = useState(null)
  const [profileOpen, setProfileOpen] = useState(false) // 我的: the signed-in person's allowance, logins and sign-out
  const closeGuide = useCallback(() => {
    setGuideDialog(null)
    try { localStorage.setItem(GUIDE_SEEN, '1') } catch { /* private mode: it shows again next time */ }
  }, [])
  const [theme, themeChoice, cycleTheme] = useTheme()
  // A time clicked in an answer: the timeline points at the nearest frame. `key` re-triggers the same time.
  const [seek, setSeek] = useState(null)
  // How cited moments can be looked at again (original / cache / none), and the open player, if any.
  const [source, setSource] = useState(CACHED_SOURCE)
  const [player, setPlayer] = useState(null) // { time, key }
  const [workbenchOpen, setWorkbenchOpenState] = useState(false)
  const [workbenchBusy, setWorkbenchBusy] = useState(false)
  const setWorkbenchOpen = useCallback((open) => {
    setWorkbenchOpenState(open)
    if (open) setSidebarDrawerOpen(false)
    else setPlayer(null)
  }, [])
  const setSidebarOpen = (open) => {
    if (dockedSidebar) {
      setSidebarPinned(open)
      try { localStorage.setItem(SIDEBAR_PREFERENCE, open ? '1' : '0') } catch { /* private mode */ }
    } else {
      setSidebarDrawerOpen(open)
      if (open) setWorkbenchOpen(false)
    }
  }
  const [visionEnabled, setVisionEnabled] = useState(true)
  useEffect(() => {
    getHealth().then((health) => {
      setPublicDemo(Boolean(health?.public))
      setVisionEnabled(health?.vision !== false)
      if (health?.public) setMember({ user: health.user || null, oauth: health.oauth || [] })
      let seen = false
      try { seen = localStorage.getItem(GUIDE_SEEN) === '1' } catch { /* show it */ }
      if (health?.public && !seen && !new URLSearchParams(window.location.search).get('login')) setGuideDialog({})
      if (health?.public && new URLSearchParams(window.location.search).get('login') === 'failed') {
        setMemberDialog({ mode: 'login', reason: '第三方登录没有成功，请再试一次或用用户名登录。' })
      }
      if (!health?.public) {
        let dismissed = false
        try { dismissed = sessionStorage.getItem('frameseek.envSetupDismissed') === '1' } catch { /* show */ }
        if (!dismissed) {
          Promise.all([
            fetch(apiUrl('/api/environment/status'), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
            fetch(apiUrl('/api/settings'), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
          ]).then(async ([envData, settingsData]) => {
            if (!envData) return
            const missingCount = missingRequiredItems(envData.items).length
            const studyInstalled = Boolean(envData.items?.find((item) => item.id === 'study')?.installed)
            let localStatus = null
            let installedModels = []
            if (studyInstalled && settingsData?.values && !hasConfiguredCloudKey(settingsData.values)) {
              const [statusRes, ollamaRes] = await Promise.all([
                fetch(apiUrl('/api/study/recall/api/local-models/status'), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
                fetch(apiUrl('/api/study/recall/api/ai/ollama'), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
              ])
              localStatus = statusRes
              installedModels = Array.isArray(ollamaRes?.models) ? ollamaRes.models : []
            }
            const needLocalAi = needsLocalAiSetup({
              settingsValues: settingsData?.values,
              localStatus,
              installedModels,
            })
            if (missingCount > 0 || needLocalAi) {
              setEnvSetupStatus(envData)
              setEnvSetupLocalAi(needLocalAi ? {
                show: true,
                settingsValues: settingsData?.values,
                localStatus,
                installedModels,
              } : null)
              setEnvSetupOpen(true)
            }
          }).catch(() => {})
        }
      }
    }).catch(() => {})
  }, [])
  const sourceJob = video?.jobId
  const visibleJob = useRef(null)
  useLayoutEffect(() => { visibleJob.current = sourceJob }, [sourceJob])
  const retrying = Boolean(importActivity?.sources.find((item) => sourceJob && item.id === sourceJob)?.retrying)
  const analysisDone = analysis.index
  const ocrMode = video?.ocrMode || 'server'
  const ocrActive = screentextActive(analysis.screentext)
  useEffect(() => {
    if (!sourceJob || !ocrActive || !['hybrid', 'local'].includes(ocrMode)) return undefined
    return startClientOcr(sourceJob, { mode: ocrMode })
  }, [sourceJob, ocrMode, ocrActive])
  const sourceOcrStops = useRef(new Map())
  useEffect(() => {
    const stops = sourceOcrStops.current
    const others = (stage === 'chat' || stage === 'pictures' ? importActivity?.sources || [] : [])
      .filter((item) => item.id && item.id !== sourceJob && screentextActive(item.screentext)
        && ['hybrid', 'local'].includes(item.ocrMode))
    const ids = new Set(others.map((item) => item.id))
    for (const [id, stop] of stops) {
      if (ids.has(id)) continue
      stop()
      stops.delete(id)
    }
    for (const { id, ocrMode: mode } of others) {
      if (!stops.has(id)) stops.set(id, startClientOcr(id, { mode }))
    }
  }, [importActivity?.sources, sourceJob, stage])
  useEffect(() => () => {
    sourceOcrStops.current.forEach((stop) => stop())
    sourceOcrStops.current.clear()
  }, [])
  useEffect(() => {
    setPlayer(null)
    if (!sourceJob) return undefined
    const ctl = new AbortController()
    fetchSource(sourceJob, { signal: ctl.signal }).catch(() => null).then((next) => {
      if (!ctl.signal.aborted) setSource(next ?? CACHED_SOURCE)
    })
    return () => ctl.abort()
  }, [sourceJob, analysisDone])
  const [pictureFocus, setPictureFocus] = useState(null) // { index, key }: an answer's 「第 n 张」 shows that picture
  const focusPicture = (index) => setPictureFocus({ index: Math.floor(index), key: Date.now() })
  const [extraFrames, setExtraFrames] = useState([]) // replayed / closer-look frames from the chat, shown on the timeline
  const [hiddenExtras, setHiddenExtras] = useState(() => new Set()) // those groups cleared off the timeline
  const [cited, setCited] = useState([]) // times the answers point at, marked on the timeline
  const [cuts, setCuts] = useState([]) // the video's shot changes, marked on the timeline
  const [chapterRevision, setChapterRevision] = useState(0)
  const [chaptersData, setChaptersData] = useState(null) // the video's chapter list (modules/chapters)
  const [activeChapter, setActiveChapter] = useState(null) // index picked in the workbench, lit on the timeline
  const [hoverChapter, setHoverChapter] = useState(null) // index pointed at in the workbench
  const [chatBusy, setChatBusy] = useState(false) // an answer or a replay in progress: no new replay meanwhile
  useEffect(() => {
    if (!inConversation || !conversationId || !video?.jobId) return
    const answering = agentSessions.snapshot(conversationId, []).some(
      (message) => message.role === 'assistant' && !message.manual && message.status === 'running'
    )
    rememberConversation({ id: conversationId, sourceId: video.jobId, answering })
  }, [agentSessions, inConversation, conversationId, video?.jobId, chatBusy])
  const [clip, setClip] = useState(null) // { start, end } framed on the timeline to ask about
  const [replayRequest, setReplayRequest] = useState(null) // { start, end, key, jobId } framed to replay now
  // A stretch framed on the timeline (or the phone's picker): replay it, ask about it, or cut it out.
  const onRangeAction = (start, end, action) => {
    if (action === 'play') setReplayRequest({ start, end, key: Date.now(), jobId: video?.jobId })
    else if (action === 'gif' || action === 'mp4') cutClip(start, end, action)
    else setClip({ start, end })
  }
  const cutClip = async (start, end, format) => {
    const jobId = video?.jobId
    if (!jobId) return
    const long = format === 'gif' ? end - start > 10 : end - start > 60
    setClipToast({ text: `正在截取 ${format.toUpperCase()}${long ? `（只取前 ${format === 'gif' ? 10 : 60} 秒）` : ''}…` })
    try {
      const name = await downloadClip(jobId, start, end, format)
      setClipToast({ text: `已保存 ${name}` })
    } catch (err) {
      setClipToast({ text: err.message, error: true })
    }
    setTimeout(() => setClipToast(null), 4000)
  }
  // Shot changes: detected in the background since the import; ask until they're ready (marks are optional).
  const inChat = stage === 'chat'
  useEffect(() => {
    setCuts([])
    const jobId = video?.jobId
    if (!jobId || !inChat) return undefined
    let stopped = false
    let timer = 0
    const poll = async (tries) => {
      try {
        const r = await fetchCuts(jobId)
        if (stopped) return
        if (r.status === 'done') setCuts(r.cuts)
        else if (r.status === 'running') timer = setTimeout(() => poll(tries + 1), 3000)
      } catch {
        // no marks: the timeline works without them
      }
    }
    poll(0)
    return () => { stopped = true; clearTimeout(timer) }
  }, [video?.jobId, inChat])
  // Chapters use available frames/text first; keep that list while later evidence updates it.
  useEffect(() => {
    setChaptersData(null)
    const jobId = video?.jobId
    if (!jobId || !inChat) return undefined
    let stopped = false
    let timer = 0
    const poll = async (tries) => {
      try {
        const r = await fetchChapters(jobId)
        if (stopped) return
        setChaptersData(r)
        if (r.status === 'running' || r.provisional || r.updating) timer = setTimeout(() => poll(tries + 1), 3000)
      } catch {
        if (!stopped) timer = setTimeout(() => poll(tries + 1), 3000)
      }
    }
    poll(0)
    return () => { stopped = true; clearTimeout(timer) }
  }, [video?.jobId, inChat, chapterRevision])
  // Start each conversation with the filmstrip folded into the composer.
  const [timelineOpen, setTimelineOpen] = useState(false)
  const [timelineTime, setTimelineTime] = useState(0)
  const [timelinePulse, setTimelinePulse] = useState(0)
  const seekTimeline = (time) => {
    setTimelineOpen(true)
    setTimelineTime(time)
    setSeek({ time, key: Date.now() })
  }

  const sculptureLayerRef = useRef(null)
  const uiLayerRef = useRef(null)
  const slideRef = useRef(null)
  const maskEnterRef = useRef(null)
  const maskRef = useRef(null)
  const contourRef = useRef(null)
  const wipeRef = useRef(null)
  const abortRef = useRef(null) // the currently visible timeline and sample
  const importControllerRef = useRef(null) // sources keep parsing when the view changes
  const watchingSources = useRef(new Map())
  const sourceRetries = useRef(new Set())
  const importSequence = useRef(0)
  const sessionRequestRef = useRef(null)
  const navigationRef = useRef(null)

  useLayoutEffect(() => () => {
    abortRef.current?.abort()
    importControllerRef.current?.abort()
    sessionRequestRef.current?.abort()
    navigationRef.current?.kill()
  }, [])

  // Refresh after the backend has assigned the new conversation an ID.
  useEffect(() => {
    if (stage === 'idle' || chatLobby || historyOpen || paletteOpen || (desktopLayout && sourceJob)) refreshSessions()
  }, [stage, chatLobby, historyOpen, paletteOpen, desktopLayout, sourceJob, refreshSessions])

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.isComposing || e.altKey || e.shiftKey) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // §7.1 idle_to_uploading: the import slide opens into a window that grows to the full screen,
  // revealing the contour terrain through it, while the headline lifts away and the model recedes.
  // Keyed on the mask only: a fast upload must not cut the opening short.
  useLayoutEffect(() => {
    if (!maskMounted || !maskRef.current) return undefined
    const mask = maskRef.current
    const frame = mask.querySelector('.upload-mask__frame')
    const vw = window.innerWidth
    const vh = window.innerHeight
    const r = slideRef.current?.getBoundingClientRect()
    const box = r && r.width
      ? { t: r.top, r: vw - r.right, b: vh - r.bottom, l: r.left, rad: 8 }
      : { t: vh / 2, r: vw / 2, b: vh / 2, l: vw / 2, rad: 8 }
    const apply = () => {
      mask.style.clipPath = `inset(${box.t}px ${box.r}px ${box.b}px ${box.l}px round ${box.rad}px)`
      Object.assign(frame.style, { top: `${box.t}px`, right: `${box.r}px`, bottom: `${box.b}px`, left: `${box.l}px`, borderRadius: `${box.rad}px` })
    }
    const heroParts = uiLayerRef.current?.querySelectorAll('[data-exit]') ?? []
    const slideBody = slideRef.current?.querySelector('.import-slide__body')
    const entering = mask.querySelectorAll('[data-enter]')
    const tl = gsap.timeline()
    maskEnterRef.current = tl
    if (prefersReducedMotion()) {
      tl.set(mask, { opacity: 1, clipPath: 'none' }).set(contourRef.current, { opacity: 1 }).set(sculptureLayerRef.current, { opacity: 0 })
      return () => tl.kill()
    }
    apply()
    tl.set(mask, { opacity: 1 })
      .set(frame, { opacity: 1 })
      .to(slideBody, { opacity: 0, duration: DUR.micro, ease: EASE.exit }, 0)
      .to(heroParts, { opacity: 0, y: -12, duration: DUR.short, ease: EASE.exit, stagger: 0.04 }, 0)
      .to(sculptureLayerRef.current, { opacity: 0, scale: 0.96, duration: DUR.medium, ease: EASE.move }, 0)
      .to(slideRef.current, { opacity: 0, duration: DUR.short, ease: EASE.move }, 0.1)
      .to(box, { t: 0, r: 0, b: 0, l: 0, rad: 0, duration: DUR.long, ease: EASE.expand, onUpdate: apply }, 0.12)
      .fromTo(contourRef.current, { opacity: 0 }, { opacity: 1, duration: DUR.medium, ease: EASE.enter }, 0.12)
      .to(frame, { opacity: 0, duration: DUR.short, ease: EASE.enter }, 1.15)
      .set(mask, { clipPath: 'none' })
      .fromTo(entering, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: DUR.short, ease: EASE.enter, stagger: 0.06 }, 1.0)
    return () => tl.kill()
  }, [maskMounted]) // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the upload screen: it wipes up like a curtain onto the analysis scene underneath.
  const exitMask = async (signal) => {
    signal.throwIfAborted()
    if (!maskRef.current) return
    await waitMaskEnter(signal)
    return new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const onAbort = () => {
        tl.kill()
        reject(new DOMException('aborted', 'AbortError'))
      }
      const tl = gsap.timeline({ onComplete: () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      } })
      signal.addEventListener('abort', onAbort, { once: true })
      if (prefersReducedMotion()) {
        tl.set(maskRef.current, { opacity: 0 }).set(sculptureLayerRef.current, { opacity: 1, scale: 1 })
        return
      }
      const mask = maskRef.current
      const box = { b: 0 }
      tl.to(mask.querySelectorAll('[data-enter]'), { opacity: 0, y: -12, duration: DUR.short, ease: EASE.exit, stagger: 0.04 }, 0.1)
        .to(box, {
          b: 100,
          duration: DUR.long,
          ease: EASE.expand,
          onUpdate: () => { mask.style.clipPath = `inset(0 0 ${box.b}% 0)` },
        }, 0.2)
        .fromTo(sculptureLayerRef.current, { opacity: 0, scale: 1.04 }, { opacity: 1, scale: 1, duration: DUR.scene, ease: EASE.move }, 0.4)
    })
  }

  const waitMaskEnter = async (signal) => {
    signal.throwIfAborted()
    const enter = maskEnterRef.current
    if (!maskRef.current || !enter || enter.progress() === 1) return
    await new Promise((resolve, reject) => {
      const onAbort = () => reject(new DOMException('aborted', 'AbortError'))
      signal.addEventListener('abort', onAbort, { once: true })
      enter.eventCallback('onComplete', () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
  }

  const applyLinkEvent = (jobId, ev, notes) => {
    if (ev.type === 'frame' || ev.type === 'missing') {
      const ok = ev.type === 'frame'
      setFrames((list) => list.map((f) => (f.index === ev.index
        ? { ...f, src: ok ? linkFrameUrl(jobId, ev.index) : null, status: ok ? 'ok' : 'missing', reason: ok ? '' : ev.message, reasonCode: ok ? '' : ev.reason }
        : f)))
      setAnalysis((a) => ({ ...a, frames: a.frames + (ok ? 1 : 0), missing: a.missing + (ok ? 0 : 1) }))
    } else if (ev.type === 'slots') {
      setFrames((list) => byTime([...list, ...ev.slots.map((slot) => ({ index: slot.index, time: slot.time, src: null, status: 'pending' }))]))
    } else if (ev.type === 'status') {
      setAnalysis((a) => ({ ...a, status: ev.message }))
    } else if (ev.type === 'transcript') {
      setAnalysis((a) => ({ ...a, transcript: { status: ev.status, message: ev.message, count: ev.count } }))
    } else if (ev.type === 'screentext') {
      setAnalysis((a) => ({ ...a, screentext: { ...ev } }))
    } else if (ev.type === 'done') {
      setCoverage(ev.coverage)
      setNotice([...notes, coverageNotice(ev.coverage)].filter(Boolean).join('；'))
      setAnalysis((a) => ({ ...a, index: true, status: '' }))
      setStage((current) => (current === 'analyzing' ? 'ready' : current))
    }
  }

  const followLinkJob = async (jobId, since, signal, notes = [], { onEvent, includeScreentext = true } = {}) => {
    await streamLinkJob(jobId, since, (event) => {
      if (signal.aborted || (event.type === 'screentext' && !visibleScreentext(event, includeScreentext))) return
      onEvent?.(event)
      applyLinkEvent(jobId, event, notes)
    }, signal)
    signal.throwIfAborted()
    setAnalysis((a) => ({ ...a, index: true, status: '' }))
    setStage((current) => (current === 'analyzing' ? 'ready' : current))
  }

  const pendingEvidence = (status) => ['pending', 'running'].includes(status?.status)
  const sourceFromJob = (job, includeScreentext = true) => {
    const v = job.video
    const screentext = visibleScreentext(job.screentext, includeScreentext)
    return {
      id: job.job_id, video_id: v.video_id, url: job.url || v.canonical_url, title: v.title || v.video_id, kind: v.kind || 'video',
      duration: v.duration, platform: v.platform, ocrMode: v.ocr_mode,
      status: job.running || pendingEvidence(job.transcript) || pendingEvidence(screentext) ? 'reading' : 'done',
      framesDone: !job.running, ok: job.coverage?.ok ?? 0, missing: job.coverage?.missing ?? 0, total: job.slots.length,
      reasons: job.coverage?.reasons,
      transcript: job.transcript, screentext,
    }
  }

  const updateSourceRow = (id, test, patch) => updateActivity(id, (activity) => activity && {
    ...activity, sources: activity.sources.map((source) => test(source)
      ? { ...source, ...(typeof patch === 'function' ? patch(source) : patch) } : source),
  })

  const importSignal = () => {
    if (!importControllerRef.current || importControllerRef.current.signal.aborted) {
      importControllerRef.current = new AbortController()
    }
    return importControllerRef.current.signal
  }

  const watchSource = (id, job, {
    onVisibleEvent, includeScreentext = true, waitForSpeech = pendingEvidence(job.transcript),
    waitForText = pendingEvidence(visibleScreentext(job.screentext, includeScreentext)),
  } = {}) => {
    const jobId = job.job_id
    const current = watchingSources.current.get(jobId)
    if (current) return current
    const signal = importSignal()
    const patch = (value) => updateSourceRow(id, (item) => item.id === jobId, value)
    let framesDone = !job.running
    const incomplete = () => !framesDone || waitForSpeech || waitForText
    const watch = async () => {
      try {
        await streamLinkJob(jobId, job.seq || 0, (event) => {
          if (signal.aborted || (event.type === 'screentext' && !visibleScreentext(event, includeScreentext))) return
          if (event.type === 'started' || event.type === 'slots') framesDone = false
          if (event.type === 'done') framesDone = true
          if (event.type === 'transcript') waitForSpeech = pendingEvidence(event)
          if (event.type === 'screentext') waitForText = pendingEvidence(event)
          patch((item) => {
            const change = importProgressPatch(item, event)
            return pendingEvidence(change.transcript) || pendingEvidence(change.screentext)
              ? { ...change, detail: '' } : change
          })
          onVisibleEvent?.(event)
        }, signal, { incomplete })
        if (incomplete()) throw new Error('与解析服务的连接中断，请恢复解析')
        if (!signal.aborted) patch({ status: 'done', detail: '', error: '' })
      } catch (err) {
        if (!signal.aborted) patch({ status: 'failed', error: err.message })
      } finally {
        watchingSources.current.delete(jobId)
      }
    }
    const task = watch()
    watchingSources.current.set(jobId, task)
    return task
  }

  const displayJob = (job, { isImport = false, file, includeScreentext = true } = {}) => {
    const v = job.video
    const item = sourceFromJob(job, includeScreentext)
    const nextFrames = byTime(job.slots.map((slot) => ({
      index: slot.index, time: slot.time, src: slot.status === 'ok' ? linkFrameUrl(item.id, slot.index) : null,
      status: slot.status || 'pending', reasonCode: slot.reason,
      reason: slot.status === 'missing' ? MISSING_REASONS[slot.reason] || slot.reason : '',
    })))
    setMeta({ name: file?.name || item.title, size: file?.size || 0, duration: v.duration, width: 0, height: 0,
      link: v.platform !== 'local', backend: true, sample: false, platform: v.platform, videoId: v.video_id,
      author: v.author, part: v.part, partCount: v.parts?.length || 0, kind: item.kind, description: v.description || '',
      tags: v.tags || [], stats: v.stats || {} })
    setVideo({ videoId: item.id, jobId: item.id, task: job.task, title: item.title, description: v.description,
      ocrMode: includeScreentext ? v.ocr_mode || 'server' : 'server' })
    setFrames(nextFrames)
    setCoverage(job.coverage)
    setAnalysis({ ...EMPTY_ANALYSIS, meta: true, frames: item.ok, missing: item.missing, total: item.total,
      transcript: item.transcript, screentext: item.screentext, index: !job.running || item.kind === 'images' })
    setNotice(!isImport && job.running ? '' : [...(v.notes || []), !job.running && coverageNotice(job.coverage)].filter(Boolean).join('；'))
    return nextFrames
  }

  const runImport = async ({ links, file, images, task, sampling }, draftKey, viewSignal) => {
    const signal = importSignal()
    const autoWatch = !task && Boolean(links?.length)
    const localName = file?.name || `${images?.length || 0} 张图片`
    const sources = links?.length ? links.map((url, order) => ({ key: `${draftKey}:${order}`, url, title: url, order, sampling, status: 'resolving' }))
      : [{ title: localName, status: 'uploading', upload: 0 }]
    let key = draftKey
    let rootId = null
    let rootItem = null
    let destination = 'chat'
    let pageSwapped = false
    updateActivity(key, () => ({ task, autoWatch, sources, showActivity: true }))
    wipeThrough(() => {
      if (viewSignal.aborted) return
      pageSwapped = true
      setStage(destination)
    })

    const update = (index, patch) => updateActivity(key, (activity) => activity && {
      ...activity, sources: activity.sources.map((source, i) => i === index ? { ...source, ...patch } : source),
    })
    const importOne = async (source, index) => {
      try {
        const onProgress = (upload) => update(index, { upload })
        const job = source.url
          ? await createLinkJob(source.url, { task: rootId ? '' : task, sampling, sessionId: rootId, sourceOrder: index, signal })
          : images?.length
            ? await uploadImages(images, { task, signal, onProgress })
            : await uploadVideo(file, { task, sampling, signal, onProgress })
        signal.throwIfAborted()
        const primary = !rootId
        const includeScreentext = job.video.kind === 'images' || sampling?.ocr_fps !== 0
        const item = sourceFromJob(job, includeScreentext)
        if (primary) {
          rootId = job.session_id || job.job_id
          rootItem = item
          moveActivity(key, rootId)
          key = rootId
          if (!viewSignal.aborted) {
            setConversationId(rootId)
            displayJob(job, { isImport: true, file, includeScreentext })
            if (item.kind === 'images') {
              destination = 'pictures'
              if (pageSwapped) setStage(destination)
            }
          }
          refreshSessions()
        }
        update(index, { ...item, url: source.url })
        if (primary || item.status === 'reading') watchSource(key, job, {
          includeScreentext,
          onVisibleEvent: primary ? (event) => {
            if (!viewSignal.aborted) applyLinkEvent(job.job_id, event, job.video.notes || [])
          } : undefined,
        })
        return item
      } catch (err) {
        if (!signal.aborted) update(index, { status: 'failed', error: err.message, retryable: err.retryable })
        return null
      }
    }

    // The first working source anchors the conversation. Once it exists, the rest resolve in parallel.
    let next = 0
    while (next < sources.length && !rootId && !signal.aborted) {
      await importOne(sources[next], next)
      next += 1
    }
    const others = await Promise.all(sources.slice(next).map((source, index) => importOne(source, next + index)))
    if (!rootId || signal.aborted) return
    if (viewSignal.aborted && !agentSessions.snapshot(rootId, []).length) {
      const ready = [rootItem, ...others.filter(Boolean)]
      const overview = autoWatch ? videoImportOverview(ready) : null
      const initial = task && (rootItem.kind === 'images' || !clipIntent(task)) ? {
        question: task, options: { ...loadSwitches(), sourceIds: ready.map((item) => item.id) },
      } : overview
      if (initial && submitAgentQuestion({
        agentSessions, conversationKey: rootId, videoId: rootItem.id,
        video: { jobId: rootItem.id, title: rootItem.title }, sources: ready, ...initial,
      })) updateActivity(rootId, (activity) => activity && { ...activity, submitted: true })
    }
    refreshSessions()
  }

  const addConversationLinks = (links, task, switches) => {
    if (!conversationId) return false
    const key = conversationId
    const signal = importSignal()
    const batchId = ++importSequence.current
    const sampling = samplingSpec(loadSampling())
    const order = importActivity?.sources.length || 1
    const items = links.map((url, index) => ({
      key: `${batchId}:${index}`, url, title: url, order: order + index, sampling, status: 'resolving',
    }))
    updateActivity(key, (activity) => ({
      ...activity, sources: [...(activity?.sources || []), ...items], showActivity: true,
    }))
    return Promise.all(items.map(async (source) => {
      const match = (item) => item.key === source.key
      try {
        const job = await createLinkJob(source.url, { sessionId: key, sourceOrder: source.order, sampling, signal })
        if (signal.aborted) return null
        const item = sourceFromJob(job, job.video.kind === 'images' || sampling.ocr_fps !== 0)
        updateSourceRow(key, match, { ...item, url: source.url })
        if (item.status === 'reading') watchSource(key, job, { includeScreentext: job.video.kind === 'images' || sampling.ocr_fps !== 0 })
        return item
      } catch (err) {
        if (!signal.aborted) updateSourceRow(key, match, { status: 'failed', error: err.message, retryable: err.retryable })
        return null
      }
    })).then((results) => {
      if (signal.aborted) return []
      const imported = results.filter(Boolean)
      const sourceIds = imported.map((item) => item.id)
      if (task && sourceIds.length) {
        submitAgentQuestion({
          agentSessions, conversationKey: key, initialMessages, videoId: video.jobId, video,
          sources: imported, question: task, options: { ...switches, sourceIds },
        })
      }
      refreshSessions()
      return sourceIds
    })
  }

  const retrySource = async (source) => {
    let key = conversationId || viewKey
    if (!key || !source?.id && !source?.url) return
    const lock = source.id || (conversationId ? source.key || source.url : key)
    if (sourceRetries.current.has(lock)) return
    sourceRetries.current.add(lock)
    const signal = importSignal()
    const match = (item) => source.key ? item.key === source.key : source.id ? item.id === source.id : item.url === source.url
    const patch = (value) => {
      if (!signal.aborted) updateSourceRow(key, match, value)
    }
    const watch = (job, options = {}) => {
      const viewSignal = options.viewSignal || (visibleJob.current === job.job_id ? abortRef.current?.signal : null)
      return watchSource(key, job, { ...options, onVisibleEvent: (event) => {
        if (viewSignal && !viewSignal.aborted) applyLinkEvent(job.job_id, event, job.video?.notes || [])
      } })
    }

    updateActivity(key, (activity) => activity && { ...activity, showActivity: true })
    patch({ retrying: true, retryError: '' })
    try {
      if (!source.id) {
        const viewSignal = abortRef.current?.signal
        patch({ status: 'resolving', error: '' })
        const job = await createLinkJob(source.url, {
          task: conversationId ? '' : importActivity?.task,
          sampling: source.sampling, sessionId: conversationId, sourceOrder: source.order, signal,
        })
        signal.throwIfAborted()
        const includeScreentext = job.video.kind === 'images' || source.sampling?.ocr_fps !== 0
        if (!conversationId) {
          const root = job.session_id || job.job_id
          moveActivity(key, root)
          key = root
          if (!viewSignal?.aborted) {
            setConversationId(root)
            displayJob(job, { isImport: true, includeScreentext })
            setStage(job.video.kind === 'images' ? 'pictures' : 'chat')
          }
        }
        const next = sourceFromJob(job, includeScreentext)
        patch({ ...next, url: source.url, error: '', retryable: undefined })
        refreshSessions()
        if (next.status === 'reading') await watch(job, { includeScreentext, viewSignal: conversationId ? null : viewSignal })
        return
      }

      const refreshSource = async () => {
        const job = await getLinkJob(source.id, { signal })
        signal.throwIfAborted()
        const next = sourceFromJob(job)
        patch({ ...next, url: next.url || source.url, error: '', retryError: '' })
        if (visibleJob.current === source.id && !abortRef.current?.signal.aborted) displayJob(job)
        return { job, next }
      }
      if (source.status === 'failed') {
        const { job, next } = await refreshSource()
        if (next.status === 'reading') {
          await watch(job, { waitForSpeech: pendingEvidence(next.transcript), waitForText: pendingEvidence(next.screentext) })
          return
        }
        if (!hasSourceIssue(next)) return
      }

      const { retrying: count, transcript, screentext, since } = await retryLinkJob(source.id, { signal })
      signal.throwIfAborted()
      if (!count && !transcript && !screentext) {
        const { job, next } = await refreshSource()
        if (next.status === 'reading') await watch(job, { waitForSpeech: pendingEvidence(next.transcript), waitForText: pendingEvidence(next.screentext) })
        else if (hasSourceIssue(next)) patch({ retryError: '暂时没有可重新执行的解析项' })
        return
      }
      const speech = transcript ? { status: 'running', message: '正在重新转写语音', count: 0 } : null
      const screen = screentext ? { status: 'running', message: '正在重新识别画面文字', count: 0 } : null
      const detail = [count ? `正在补抓 ${count} 帧` : '', speech?.message, screen?.message].filter(Boolean).join('，')
      patch((item) => ({
        status: 'reading', error: '', missing: Math.max(0, item.missing - count), framesDone: count ? false : item.framesDone, detail,
        ...(speech ? { transcript: speech } : {}), ...(screen ? { screentext: screen } : {}),
      }))
      if (visibleJob.current === source.id && !abortRef.current?.signal.aborted) {
        if (count) setFrames((list) => list.map((frame) => frame.status === 'missing' && frame.reasonCode !== 'trial'
          ? { ...frame, status: 'pending', reason: '' } : frame))
        setAnalysis((current) => ({ ...current, missing: Math.max(0, current.missing - count),
          ...(speech ? { transcript: speech } : {}), ...(screen ? { screentext: screen } : {}),
        }))
        if (speech || screen) setChapterRevision((n) => n + 1)
      }
      await watch({ job_id: source.id, seq: since, running: Boolean(count) }, { waitForSpeech: transcript, waitForText: screentext })
    } catch (err) {
      patch(source.id ? { retryError: err.message } : { status: 'failed', error: err.message, retryable: err.retryable })
    } finally {
      sourceRetries.current.delete(lock)
      patch({ retrying: false })
    }
  }

  const retryMissing = () => retrySource(importActivity?.sources.find((item) => item.id === sourceJob) || { id: sourceJob })

  const start = useCallback(async ({ file, task, links = null, images = null, sampling = null, trigger = document.activeElement, onAccepted }) => {
    // The wipe blocks pointer input while the focused importer can still receive Enter.
    if (navigationRef.current) return
    if (publicDemo && member && !member.user) { // the web demo: importing needs an account
      setMemberDialog({
        mode: 'register',
        reason: '登录后才能导入视频和提问。可以直接点「游客体验」试用，或注册一个账号。',
        entranceOrigin: captureWindowOrigin(trigger),
      })
      return
    }
    onAccepted?.()
    setStudyView(null)
    sessionRequestRef.current?.abort()
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller
    const draftKey = `import-${++importSequence.current}`
    setConversationId(null)
    setViewKey(draftKey)
    setAnalysis(EMPTY_ANALYSIS)
    setFrames([])
    setNotice('')
    setReplayRequest(null)
    setSelected([]); setExtraFrames([]); setHiddenExtras(new Set()); setCited([]); setClip(null); setActiveChapter(null); setHoverChapter(null); setPictureFocus(null)
    setUploadProgress(0)
    setVideo(null)
    setImportError('')
    setCoverage(null)
    setInitialMessages([])
    setTimelineOpen(false)
    setTimelineTime(0)
    setWorkbenchOpen(false)
    setSeek(null)
    if (links?.length || file || images?.length) {
      await runImport({ links, file, images, task, sampling }, draftKey, signal)
      return
    }

    // The sample: a scripted demo on placeholder frames, with mocked upload and answers.
    const nextMeta = SAMPLE_META
    const openSample = () => {
      setMeta(nextMeta)
      setMaskMounted(!mobile)
      setStage('uploading')
    }
    try {
      if (mobile) {
        if (!await wipeThrough(openSample)) return
        signal.throwIfAborted()
      } else openSample()
      const uploaded = await mockUpload(null, {
        onProgress: (progress) => { if (!signal.aborted) setUploadProgress(progress) },
        signal,
      })
      signal.throwIfAborted()
      setVideo({ videoId: uploaded.video_id, task })
      if (mobile) {
        if (!await wipeThrough(() => setStage('analyzing'))) return
      } else {
        await waitMaskEnter(signal)
        signal.throwIfAborted()
        setStage('analyzing')
        await exitMask(signal)
        setMaskMounted(false)
      }
      signal.throwIfAborted()

      setAnalysis((a) => ({ ...a, meta: true }))
      const total = pickFrameCount(nextMeta.duration)
      setAnalysis((a) => ({ ...a, total }))
      const list = syntheticFrames(total, nextMeta.duration, {
        surface: token('--bg-surface-alt'),
        line: token('--border-strong'),
        ink: token('--text-secondary'),
      })
      for (let i = 0; i < list.length; i += 1) {
        // Keep the demo slow enough for the frame queue to read as real work,
        // rather than flashing past as a decorative transition.
        await new Promise((r) => setTimeout(r, 80))
        if (signal.aborted) throw new DOMException('aborted', 'AbortError')
        setFrames(list.slice(0, i + 1))
        setAnalysis((a) => ({ ...a, frames: i + 1 }))
      }
      await new Promise((r) => setTimeout(r, 600))
      signal.throwIfAborted()
      setFrames(list)
      setAnalysis((a) => ({ ...a, index: true }))
      setStage('ready')
    } catch (err) {
      if (!signal.aborted && err.name !== 'AbortError') setNotice(err.message)
    }
  }, [publicDemo, member, mobile, setWorkbenchOpen])

  // Container refresh: pixel cells cover the workspace, `apply` swaps the content behind them at the
  // peak, then the cells release diagonally like extracted video frames. The snake mark either flies
  // to `snakeTo` (an {x, y} offset from the centre) or fades where it is.
  const wipeThrough = (apply, snakeTo = null) => {
    navigationRef.current?.kill()
    const wipe = wipeRef.current
    if (prefersReducedMotion() || !wipe) {
      apply()
      return Promise.resolve(true)
    }
    const wipeSnake = wipe.querySelector('.wipe__snake')
    const pixels = [...wipe.querySelectorAll('.wipe__pixel')]
    return new Promise((resolve) => {
      const finish = (completed) => {
        navigationRef.current = null
        resolve(completed)
      }
      navigationRef.current = gsap.timeline({ onComplete: () => finish(true), onInterrupt: () => finish(false) })
      .set(wipe, { display: 'block' })
      .set(pixels, { scale: 0, transformOrigin: '50% 50%' })
      .set(wipeSnake, { opacity: 0, scale: 0.84, x: 0, y: 6, rotation: 0 })
      .to(pixels, { scale: 1.035, duration: 0.2, ease: EASE.enter, stagger: (index) => pixelDelay(index) }, 0)
      .to(wipeSnake, { opacity: 1, scale: 1, x: 0, y: 0, rotation: 0, duration: 0.28, ease: EASE.enter }, 0.24)
      .add(apply, 0.44)
      .to(wipeSnake, snakeTo
        ? { ...snakeTo, scale: 0.32, opacity: 0, duration: 0.42, ease: EASE.enter }
        : { opacity: 0, scale: 0.7, duration: 0.24, ease: EASE.exit }, 0.56)
      .to(pixels, { scale: 0, duration: 0.2, ease: EASE.exit, stagger: (index) => pixelDelay(index, true) }, 0.58)
      .set(wipe, { display: 'none' })
      .set(pixels, { clearProps: 'transform' })
      .set(wipeSnake, { clearProps: 'all' })
    })
  }

  const enterChat = () => {
    // The snake lands on the brand mark: the conversation is "inside" the workbench.
    const brandBox = document.querySelector('.brand__mark')?.getBoundingClientRect()
    const shellStyle = getComputedStyle(document.querySelector('.workspace-shell') || document.documentElement)
    const railWidth = parseFloat(shellStyle.getPropertyValue('--workspace-rail-width')) || 0
    const railBottom = parseFloat(shellStyle.getPropertyValue('--workspace-rail-bottom')) || 0
    const wipeCenterX = railWidth + (window.innerWidth - railWidth) / 2
    const wipeCenterY = (window.innerHeight - railBottom) / 2
    const target = brandBox
      ? {
          x: brandBox.left + brandBox.width / 2 - wipeCenterX,
          y: brandBox.top + brandBox.height / 2 - wipeCenterY,
        }
      : { x: -window.innerWidth * 0.44, y: -window.innerHeight * 0.46 }
    wipeThrough(() => {
      setAnalysis((a) => ({ ...a, index: true }))
      setStage('chat')
    }, target)
  }

  // A source has its own timeline, while the conversation keeps its messages and attachments.
  const openSession = async (id, at = null, withinConversation = false, { reload = null, direct = false } = {}) => {
    setHistoryOpen(false)
    setSidebarDrawerOpen(false)
    sessionRequestRef.current?.abort()
    const switching = inConversation || chatLobby
    if (!withinConversation && id === conversationId && switching && at == null) return
    if (id && id === video?.jobId) {
      if (stage === 'ready') enterChat()
      if (switching && at != null) {
        if (meta?.kind === 'images') focusPicture(at)
        else seekTimeline(at)
      }
      if (switching || stage === 'ready') return
    }
    const controller = new AbortController()
    sessionRequestRef.current = controller
    const { signal } = controller
    let saved
    try {
      if (!id && direct) {
        const recent = await refreshSessions({ signal, rethrow: true })
        if (signal.aborted || !recent) return
        id = recent[0]?.id
        if (!id) {
          sessionRequestRef.current = null
          return
        }
      }
      saved = await getSession(withinConversation ? conversationId : id, { signal })
    } catch (err) {
      if (signal.aborted) return
      sessionRequestRef.current = null
      if (direct && id && err.status === 404) {
        if (lastConversation.current?.sourceId === id) lastConversation.current = null
        dropSessionLocal(id)
      }
      setSessionsError(err.message)
      if (!direct && !chatLobby && (!desktopLayout || !dockedSidebar || !sidebarOpen)) setHistoryOpen(true)
      return
    }
    if (signal.aborted) return
    if (reload && !reload.answering && !saved.active_runs?.length) {
      rememberConversation(null)
      return
    }

    const root = saved.session_id || (withinConversation ? conversationId : id)
    const same = root === conversationId
    const group = saved.sources?.length ? saved.sources : [saved]
    const job = group.find((source) => source.job_id === (reload?.sourceId || id)) || saved
    const openingSource = (source) => source.running || pendingEvidence(source.transcript) || pendingEvidence(visibleScreentext(source.screentext))
    const apply = () => {
      if (signal.aborted) return
      sessionRequestRef.current = null
      abortRef.current?.abort()
      abortRef.current = controller
      setConversationId(root)
      if (!same) {
        setViewKey(root)
      }
      setSessionsError('')
      setTimelineOpen(false)
      setTimelineTime(0)
      if (!same) setWorkbenchOpen(false)
      else setPlayer(null)
      setSeek(null)
      setMaskMounted(false)
      setSource(CACHED_SOURCE)
      const nextFrames = displayJob({ ...job, task: same ? null : saved.task })
      if (!same) {
        const restored = restoreMessages(saved.messages || [], nextFrames, job.job_id)
        setInitialMessages(restored)
        restoreActiveAnswers(agentSessions, root, restored, saved.active_runs)
      }
      setReplayRequest(null)
      setSelected([]); setExtraFrames([]); setHiddenExtras(new Set()); setCited([]); setClip(null); setActiveChapter(null); setHoverChapter(null); setPictureFocus(null)
      setImportError('')
      setStage(job.video.kind === 'images' ? 'pictures' : 'chat')
      if (at != null) {
        if (job.video.kind === 'images') focusPicture(at)
        else seekTimeline(at)
      }

      const alreadyWatching = new Set(watchingSources.current.keys())
      updateActivity(root, (activity) => {
        const latest = new Map(group.map((source) => [source.job_id, sourceFromJob(source)]))
        const reconciled = (activity?.sources || []).map((source) => {
          const fresh = latest.get(source.id)
          if (!fresh) return source
          latest.delete(source.id)
          return alreadyWatching.has(source.id) ? source : { ...source, ...fresh, url: fresh.url || source.url, error: '' }
        })
        return { ...activity, sources: [...reconciled, ...latest.values()] }
      })
      for (const source of group) {
        if (!openingSource(source)) continue
        if (source.job_id !== job.job_id) {
          watchSource(root, source)
        } else if (watchingSources.current.has(source.job_id)) {
          followLinkJob(source.job_id, source.seq || 0, signal, source.video.notes || []).catch((err) => {
            if (!signal.aborted) setNotice(err.message)
          })
        } else {
          watchSource(root, source, { onVisibleEvent: (event) => {
            if (!signal.aborted) applyLinkEvent(source.job_id, event, source.video.notes || [])
          } })
        }
      }
    }
    if (switching || reload || direct) apply()
    else wipeThrough(apply)
  }

  useEffect(() => {
    if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') return
    const remembered = window.history.state?.frameSeekConversation
    if (remembered?.id) openSession(remembered.id, null, false, { reload: remembered })
    // The stored entry describes the workspace before this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openChatSource = (id, at) => {
    const inConversation = importActivity?.sources.some((source) => source.id === id)
    openSession(id, at, inConversation)
  }

  const removeSession = (id) => removeSavedSession(id, () => {
    if (lastConversation.current?.conversationId === id) lastConversation.current = null
    agentSessions.remove(id)
    updateActivity(id, () => undefined)
    if (conversationId === id) reset()
  })

  // Undo the exit animation of the import column so returning shows it intact.
  const restoreImport = () => {
    const parts = uiLayerRef.current?.querySelectorAll('[data-exit], .import-slide, .import-slide__body')
    if (parts?.length) gsap.set(parts, { clearProps: 'opacity,transform' })
  }

  // Back to an empty import screen. Inside a wipe (`midWipe`) the running transition is left alone.
  const reset = ({ midWipe = false } = {}) => {
    rememberConversation(null)
    sessionRequestRef.current?.abort()
    abortRef.current?.abort()
    if (!midWipe) {
      navigationRef.current?.kill()
      gsap.set(wipeRef.current, { display: 'none', clearProps: 'transform' })
      gsap.set(wipeRef.current?.querySelectorAll('.wipe__pixel'), { clearProps: 'transform' })
    }
    if (sculptureLayerRef.current) gsap.set(sculptureLayerRef.current, { opacity: 1, scale: 1 })
    restoreImport()
    setStage(desktopApp ? 'chat-lobby' : 'idle')
    setConversationId(null)
    setViewKey(null)
    setTimelineOpen(false)
    setTimelineTime(0)
    setWorkbenchOpen(false)
    setSidebarDrawerOpen(false)
    setSeek(null)
    setMaskMounted(false)
    setFrames([])
    setReplayRequest(null)
    setSelected([]); setExtraFrames([]); setHiddenExtras(new Set()); setCited([]); setClip(null); setActiveChapter(null); setHoverChapter(null); setPictureFocus(null)
    setMeta(null)
    setVideo(null)
    setAnalysis(EMPTY_ANALYSIS)
    setUploadProgress(0)
    setNotice('')
    setCoverage(null)
  }

  // Back one level behind the same pixel wipe as going forward: chat → timeline, anything else → import.
  const goBack = () => {
    sessionRequestRef.current?.abort()
    return wipeThrough(() => reset({ midWipe: true }))
  }
  const newConversation = () => {
    reset()
    setHistoryOpen(false)
    setStage('chat-lobby')
    setImportPanelKey((key) => key + 1)
    requestAnimationFrame(() => document.querySelector('.import-control__link')?.focus({ preventScroll: true }))
  }

  const returnToChat = (id) => {
    setStudyView(null)
    setHistoryOpen(false)
    if (dockedSidebar && !sidebarOpen) setSidebarOpen(true)
    const target = typeof id === 'string' ? id : null
    if (inConversation && (!target || target === conversationId || target === video?.jobId)) return
    if (stage === 'ready' && video && !target) {
      enterChat()
      return
    }
    if (!inConversation && !chatLobby) {
      abortRef.current?.abort()
      setMaskMounted(false)
      setStage('chat-lobby')
    }
    const next = target || lastConversation.current?.sourceId || sessions[0]?.id
    void openSession(next, null, false, { direct: true })
  }

  const navigateWorkspace = (view) => {
    if (view === 'home') {
      if (desktopApp) {
        setStudyView(null)
        newConversation()
        return
      }
      setStudyView(null)
      if (stage !== 'idle') void goBack()
    } else if (view === 'chat') {
      returnToChat()
    } else {
      sessionRequestRef.current?.abort()
      setHistoryOpen(false)
      setSidebarDrawerOpen(false)
      setStudyView(view)
    }
  }

  const toggleFrame = (frame) =>
    setSelected((list) =>
      list.some((f) => f.index === frame.index)
        ? list.filter((f) => f.index !== frame.index)
        : [...list, frame].sort((a, b) => a.index - b.index),
    )

  // Kept uploads can retry OCR too; the backend checks that the original source still exists.
  const canRetry = Boolean(video?.jobId)
  const showSculpture = !inConversation && !chatLobby
  const homeScene = stage === 'idle' || stage === 'uploading'
  const sculptureMode = stage === 'analyzing' || stage === 'ready' ? 'analyzing' : 'idle'
  const settledFrames = analysis.frames + (analysis.missing || 0)
  const isVerifying = stage === 'analyzing' && Boolean(analysis.total) && settledFrames >= analysis.total && !analysis.index
  const brandMarkState = importError
    ? 'error'
    : stage === 'uploading'
      ? 'uploading'
      : stage === 'analyzing'
        ? (isVerifying ? 'verifying' : 'analyzing')
        : stage === 'ready'
          ? 'confirmed'
          : stage === 'chat' || stage === 'pictures'
            ? 'chat'
            : 'idle'

  const pictures = meta?.kind === 'images' // an image post or uploaded pictures (stage 'pictures')
  const timelineProcessing = importActivity?.sources.some((item) => ['uploading', 'resolving', 'reading'].includes(item.status)) || Boolean(video && !analysis.index)
  const timelineTray = desktopLayout && !pictures && (video || timelineProcessing) ? (
    <TimelineTray open={timelineOpen} onOpenChange={setTimelineOpen} processing={timelineProcessing} busy={chatBusy}
      frames={frames} selected={selected} duration={meta?.duration} time={timelineTime} onSeek={seekTimeline}>
      <Suspense fallback={null}>
        <TimelineSculpture inTray
          frames={frames}
          extras={extraFrames.filter((g) => !hiddenExtras.has(g.id))}
          onClearExtras={(kind) => setHiddenExtras((hidden) => new Set([...hidden, ...extraFrames.filter((g) => g.kind === kind).map((g) => g.id)]))}
          cuts={cuts}
          cited={cited}
          chapters={chaptersData?.status === 'done' ? chaptersData.chapters : []}
          activeChapter={hoverChapter ?? activeChapter}
          busy={chatBusy}
          onRange={onRangeAction}
          duration={meta?.duration}
          selected={selected}
          onToggle={toggleFrame}
          onClear={() => setSelected([])}
          onRetry={canRetry ? retryMissing : null}
          retrying={retrying}
          seek={seek}
          onPositionChange={setTimelineTime}
          open={timelineOpen}
          pulse={timelinePulse}
          onPick={video ? (event) => setPicker({ entranceOrigin: captureWindowOrigin(event.currentTarget) }) : null}
        />
      </Suspense>
    </TimelineTray>
  ) : null
  const sourcePlayer = video?.jobId && player ? (
    <Suspense fallback={null}>
      <SourcePlayer jobId={video.jobId} request={player} label={source.label} onClose={() => setPlayer(null)}
        onFallback={(time) => {
          setWorkbenchOpen(false)
          seekTimeline(time)
        }} />
    </Suspense>
  ) : null
  const evidenceBadge = !pictures && video?.jobId && !player ? (
    <EvidenceBadge source={source} upload={meta?.platform === 'local'}
      onDelete={async () => setSource(await deleteSource(video.jobId))} />
  ) : null
  const chatStage = video || stage === 'chat' ? (
    <Suspense fallback={null}>
    <ChatStage
      key={viewKey || video?.videoId}
      agentSessions={agentSessions}
      onOpenStudyQuiz={publicDemo ? null : openStudyQuiz}
      conversationKey={conversationId || viewKey}
      onImportLinks={conversationId ? addConversationLinks : null}
      onInitialQuestionSent={() => updateActivity(conversationId, (activity) => activity && { ...activity, submitted: true })}
      desktopLayout={desktopLayout}
      timelineTray={timelineTray}
      workbenchOpen={workbenchOpen}
      onWorkbenchOpenChange={setWorkbenchOpen}
      onWorkbenchBusyChange={setWorkbenchBusy}
      workbenchEvidence={desktopLayout ? sourcePlayer : null}
      importActivity={importActivity}
      notice={notice}
      onRetryImport={retrySource}
      onShowAccounts={publicDemo ? null : (platform, control) => openSettings('accounts', platform || null, control)}
      pictures={pictures}
      visionEnabled={visionEnabled}
      initialMessages={initialMessages}
      active={inConversation}
      video={video}
      frames={frames}
      coverage={coverage}
      transcript={analysis.transcript}
      screentext={analysis.screentext}
      duration={meta?.duration}
      onSeek={pictures
        ? focusPicture
        : (time) => {
          if (source.state === 'original') {
            if (desktopLayout) setWorkbenchOpen(true)
            setPlayer({ time, key: Date.now() })
          } else {
            if (desktopLayout && window.matchMedia(DRAWER_WORKBENCH).matches) setWorkbenchOpen(false)
            seekTimeline(time)
          }
        }}
      onPickFrames={() => { setTimelineOpen(true); setTimelinePulse(Date.now()) }}
      pictureFocusKey={pictureFocus?.key}
      picturePanel={pictures && video?.jobId ? (
        <Suspense fallback={null}>
          <PictureGallery key={video.jobId} meta={meta} jobId={video.jobId} frames={frames} selected={selected}
            onToggle={toggleFrame} screentext={analysis.screentext} focus={pictureFocus} />
        </Suspense>
      ) : null}
      framesPanel={mobile && meta?.kind !== 'images' ? (
        <FramePicker embedded frames={frames} duration={meta?.duration} busy={chatBusy} selected={selected} seek={seek}
          chapters={chaptersData?.status === 'done' ? chaptersData.chapters : []}
          onToggle={toggleFrame} onClear={() => setSelected([])}
          onRange={onRangeAction} />
      ) : null}
      selected={selected}
      onClearSelection={() => setSelected([])}
      onRemoveFrame={(index) => setSelected((l) => l.filter((f) => f.index !== index))}
      onExtras={setExtraFrames}
      onCited={setCited}
      onBusy={setChatBusy}
      chapters={chaptersData}
      activeChapter={activeChapter}
      onChapterSelect={setActiveChapter}
      onChapterHover={setHoverChapter}
      replayRequest={replayRequest}
      onOpenSession={openChatSource}
      clip={clip}
      onClearClip={() => setClip(null)}
    />
    </Suspense>
  ) : null

  const mobileProcessing = mobile && meta && ['uploading', 'analyzing', 'ready'].includes(stage)
  const desktopTitle = chatLobby ? '对话' : video?.title
  const workspaceView = studyView || (desktopApp || inConversation || chatLobby ? 'chat' : 'home')
  const studyConversation = conversationId ? { conversationId, sourceId: video?.jobId } : lastConversation.current

  const handlePaletteSelect = (payload) => {
    if (!payload) return
    if (payload.type === 'navigate') {
      navigateWorkspace(payload.target)
    } else if (payload.type === 'session') {
      setStudyView(null)
      openSession(payload.sessionId)
    } else if (payload.type === 'chapter') {
      setStudyView(null)
      seekTimeline(payload.time)
    } else if (payload.type === 'new-chat') {
      setStudyView(null)
      reset()
    } else if (payload.type === 'settings') {
      openSettings(payload.tab || 'model')
    } else if (payload.type === 'theme') {
      cycleTheme()
    } else if (payload.type === 'docs') {
      setDocsDialog({})
    }
  }

  return (
    <div className="workspace-shell">
    <WorkspaceRail
      active={workspaceView}
      onNavigate={navigateWorkspace}
      hideHome={desktopApp}
      settingsOpen={Boolean(settingsTab)}
      onOpenSettings={(tab, control) => openSettings(tab || 'model', null, control)}
      themeChoice={themeChoice}
      onCycleTheme={cycleTheme}
      onOpenDocs={(control) => setDocsDialog({ entranceOrigin: captureWindowOrigin(control) })}
      onOpenSearch={() => setPaletteOpen(true)}
      publicDemo={publicDemo}
    />
    <div hidden={Boolean(studyView)} data-sidebar={desktopLayout && sidebarOpen || undefined}
      className={`app app--${stage === 'uploading' ? 'idle app--uploading' : stage}${mobileProcessing ? ' app--mobile-processing' : ''}${desktopLayout ? ' app--desktop-chat' : ''}`}>
      {mobileProcessing ? (
        <Suspense fallback={null}>
          <MobileProcessing
            stage={stage} meta={meta} analysis={analysis} frames={frames} uploadProgress={uploadProgress}
            notice={notice} onBack={goBack} onNext={enterChat}
            canEnterEarly={Boolean(meta.backend) && analysis.frames >= EARLY_CHAT_FRAMES}
            onRetry={canRetry ? retryMissing : null} retrying={retrying}
          />
        </Suspense>
      ) : null}
      {desktopLayout ? (
        <ConversationSidebar open={sidebarOpen} sessions={sessions} folders={sessionFolders} error={sessionsError}
          currentId={conversationId} currentTitle={importActivity?.sources.find((item) => item.id === conversationId)?.title || video?.title}
          onNew={newConversation} onOpen={openSession} onDelete={removeSession}
          onCreateFolder={handleCreateFolder} onRenameFolder={handleRenameFolder}
          onDeleteFolder={handleDeleteFolder} onMoveSession={handleMoveSession}
          onClose={() => {
            setSidebarOpen(false)
            sidebarToggleRef.current?.focus()
          }} />
      ) : null}
      <header className="topbar" hidden={Boolean(mobileProcessing)}>
        {desktopLayout ? (
          <button ref={sidebarToggleRef} type="button" className="desktop-topbar__button desktop-topbar__sidebar"
            aria-expanded={sidebarOpen} aria-controls="desktop-conversations"
            aria-label={sidebarOpen ? '收起会话栏' : '展开会话栏'} onClick={() => setSidebarOpen(!sidebarOpen)}>
            <IconPanel size={17} />
          </button>
        ) : (
          <div className="brand">
            <SnakeMark className="brand__mark" state={brandMarkState} />
            <Wordmark className="brand__name" />
            <span className="brand__sub">{BRAND.product}</span>
          </div>
        )}
        {desktopLayout ? (desktopTitle ? (
          <h1 className="topbar__title desktop-topbar__title" title={desktopTitle}>{desktopTitle}</h1>
        ) : null) : stage === 'uploading' || stage === 'analyzing' || stage === 'ready' ? (
          <ol className="stepper">
            {STEPS.map((s) => {
              const idx = STEPS.findIndex((x) => x.stages.includes(stage))
              const me = STEPS.indexOf(s)
              const state = me < idx ? 'done' : me === idx ? 'active' : 'pending'
              return (
                <li key={s.n} className="stepper__item" data-state={state}>
                  <span className="stepper__n">{s.n}</span>
                  {(pictures && s.picturesLabel) || s.label}
                </li>
              )
            })}
          </ol>
        ) : (stage === 'chat' || stage === 'pictures') && video?.title ? (
          <p className="topbar__title" title={video.title}>{video.title}</p>
        ) : null}
        <DockNav className="topbar__right">
          {stage === 'idle' ? (
            <a className="btn btn--ghost btn--demo" href="https://www.bilibili.com/video/BV1CA4W6kEQP/"
              target="_blank" rel="noopener noreferrer" title="在新标签页打开 B 站项目演示">
              <IconFilm size={14} /> 项目演示
            </a>
          ) : null}
          {desktopLayout ? (
            <>
              {evidenceBadge}
              {!sidebarOpen ? (
                <button type="button" className="desktop-topbar__button desktop-topbar__new" aria-label="新会话" onClick={newConversation}>
                  <IconPlus size={16} />
                </button>
              ) : null}
              {inConversation ? <button type="button" className="desktop-topbar__button desktop-topbar__bench bench__handle"
                aria-expanded={workbenchOpen} aria-controls="bench-body" onClick={() => setWorkbenchOpen(!workbenchOpen)}>
                <IconPanel side="right" size={17} /><span>工作台</span>
                {workbenchBusy ? <span className="bench__busy" aria-label="工作台里有任务正在处理" /> : null}
              </button> : null}
            </>
          ) : (
            <button type="button" className="btn btn--ghost btn--history" onClick={() => setHistoryOpen(true)} aria-haspopup="dialog">
              <IconHistory size={14} /> 历史
            </button>
          )}
          {publicDemo ? (member?.user ? (
            <button type="button" className="btn btn--ghost btn--accounts member-chip" title="我的：额度、平台账号、退出登录"
              onClick={() => setProfileOpen(true)} aria-haspopup="dialog">
              <IconUser size={14} /> {member.user.name}
              {member.user.questions?.limit != null ? (
                <span className="member-chip__left">今日提问 {Math.max(0, member.user.questions.limit - member.user.questions.used)}/{member.user.questions.limit}</span>
              ) : null}
            </button>
          ) : (
            <button type="button" className="btn btn--ghost btn--accounts"
              onClick={(event) => setMemberDialog({ mode: 'login', entranceOrigin: captureWindowOrigin(event.currentTarget) })} aria-haspopup="dialog">
              <IconUser size={14} /> 登录
            </button>
          )) : null}
          {!desktopLayout && stage !== 'idle' && !maskMounted ? <BackButton onClick={goBack} destination="首页" /> : null}
        </DockNav>
      </header>

      <main className="wireframe" hidden={Boolean(mobileProcessing)}>
        <span className="wireframe__tick wireframe__tick--tl" />
        <span className="wireframe__tick wireframe__tick--tr" />
        <span className="wireframe__tick wireframe__tick--bl" />
        <span className="wireframe__tick wireframe__tick--br" />

        {showSculpture ? (
          <div ref={sculptureLayerRef} className="layer layer--sculpture">
            {!mobile ? (
              <>
                {homeScene ? <HeroOrnaments /> : null}
                <Suspense fallback={null}>
                  <SculptureCanvas key={theme} mode={sculptureMode} complete={stage === 'ready'} align={homeScene ? 'side' : 'center'} glassRef={homeScene ? slideRef : null} />
                </Suspense>
              </>
            ) : null}
          </div>
        ) : null}

        {/* Kept visible while uploading so the slide can open into the upload screen. */}
        <div ref={uiLayerRef} className={chatLobby ? 'layer layer--chat chat-lobby' : 'layer layer--ui'}
          hidden={!chatLobby && stage !== 'idle' && stage !== 'uploading'}>
          {chatLobby && sessionsError && (!desktopLayout || !sidebarOpen) ? <p role="status">{sessionsError}</p> : null}
          <ImportPanel
            key={importPanelKey}
            compact={chatLobby}
            showDesktopDetails={!mobile}
            active={(stage === 'idle' || chatLobby) && !settingsTab}
            onStart={start}
            slideRef={slideRef}
            externalError={importError}
            onClearError={() => setImportError('')}
            onShowAccounts={publicDemo ? null : (platform, control) => openSettings('accounts', platform || null, control)}
            publicDemo={publicDemo}
          />
        </div>

        {maskMounted && meta && !mobile ? (
          <Suspense fallback={null}>
            <UploadMask maskRef={maskRef} contourRef={contourRef} progress={uploadProgress} name={meta.name} size={meta.size} link={Boolean(meta.link)} onBack={goBack} />
          </Suspense>
        ) : null}

        {(stage === 'analyzing' || stage === 'ready') && meta && !mobile ? (
          <div className="layer layer--ui">
            <Suspense fallback={null}>
              <AnalyzeHud
                meta={meta}
                analysis={analysis}
                frames={frames}
                ready={stage === 'ready'}
                notice={notice}
                onNext={enterChat}
                canEnterEarly={Boolean(meta.backend) && analysis.frames >= EARLY_CHAT_FRAMES}
                onRetry={canRetry ? retryMissing : null}
                retrying={retrying}
              />
            </Suspense>
          </div>
        ) : null}

        {!chatLobby && (inConversation || video && analysis.index) ? (
          <div className="layer layer--chat" hidden={!inConversation} data-player={player && !desktopLayout ? '' : undefined}>
            <EvidenceContext.Provider value={source}>
              {chatStage}
              {video?.jobId && stage === 'chat' && !desktopLayout ? (
                <>
                  {evidenceBadge}
                  {sourcePlayer}
                </>
              ) : null}
            </EvidenceContext.Provider>
          </div>
        ) : null}

      </main>
      {stage === 'idle' ? <HomeTicker /> : null}

        <div ref={wipeRef} className="wipe" aria-hidden="true">
          <div className="wipe__pixels">
            {WIPE_PIXELS.map((index) => <i key={index} className="wipe__pixel" data-accent={index % 47 === 18 || undefined} />)}
          </div>
          <SnakeMark className="wipe__snake" state="confirmed" framed />
        </div>


      {picker && stage === 'chat' ? (
        <Suspense fallback={null}>
          <FramePicker frames={frames} duration={meta?.duration} busy={chatBusy} selected={selected} entranceOrigin={picker.entranceOrigin}
            chapters={chaptersData?.status === 'done' ? chaptersData.chapters : []}
            onToggle={toggleFrame} onClear={() => setSelected([])} onClose={() => setPicker(null)}
            onRange={meta?.kind === 'images' ? null : onRangeAction} />
        </Suspense>
      ) : null}
      {clipToast ? <div className="clip-toast" role="status" data-error={clipToast.error || undefined}>{clipToast.text}</div> : null}
      {profileOpen && Boolean(member?.user) ? (
        <Suspense fallback={null}>
          <ProfileDrawer open user={member?.user} onClose={() => setProfileOpen(false)}
            onAccounts={(event) => { openSettings('accounts', null, event.currentTarget); setProfileOpen(false) }}
            onHistory={() => { setProfileOpen(false); setHistoryOpen(true) }}
            onRegister={(event) => {
              setMemberDialog({
                mode: 'register',
                reason: '注册后，游客期间导入的视频会一起保留。',
                entranceOrigin: captureWindowOrigin(event.currentTarget),
              })
              setProfileOpen(false)
            }}
            onSignOut={() => { rememberConversation(null); signOut().finally(() => window.location.reload()) }} />
        </Suspense>
      ) : null}
      {guideDialog ? (
        <Suspense fallback={null}>
          <GuideDialog entranceOrigin={guideDialog.entranceOrigin} signedIn={!publicDemo || Boolean(member?.user)} onClose={closeGuide}
            onStart={(event) => {
              if (publicDemo && !member?.user) setMemberDialog({
                mode: 'register',
                reason: '点「游客体验」马上试用，或注册一个账号。',
                entranceOrigin: captureWindowOrigin(event.currentTarget),
              })
              closeGuide()
            }} />
        </Suspense>
      ) : null}
      {docsDialog ? (
        <Suspense fallback={null}>
          <DocsDialog entranceOrigin={docsDialog.entranceOrigin} onClose={() => setDocsDialog(null)}
            onGuide={(event) => {
              setGuideDialog({ entranceOrigin: captureWindowOrigin(event.currentTarget) })
              setDocsDialog(null)
            }} />
        </Suspense>
      ) : null}
      {memberDialog ? (
        <Suspense fallback={null}>
          <MemberDialog mode={memberDialog.mode} reason={memberDialog.reason} entranceOrigin={memberDialog.entranceOrigin} oauth={member?.oauth || []}
            onDone={() => window.location.reload()} onClose={() => setMemberDialog(null)} />
        </Suspense>
      ) : null}
      <HistoryDrawer
        open={historyOpen}
        sessions={sessions}
        error={sessionsError}
        currentId={conversationId}
        onOpen={openSession}
        onDelete={removeSession}
        onClose={() => setHistoryOpen(false)}
      />

      <ClickSpark />
    </div>
    {studyMounted ? (
      <Suspense fallback={null}>
        <StudyWorkspace view={workspaceView} sessions={sessions} conversationId={studyConversation?.conversationId}
          sourceId={studyConversation?.sourceId} theme={theme} publicDemo={publicDemo} onStartVideo={start}
          quizOpenerRef={quizOpenerRef} onQuizOpenerReady={flushPendingQuiz}
          onOpenPractice={() => navigateWorkspace('practice')}
          onOpenSettings={(tab, control) => openSettings(tab || 'model', null, control)}
          settingsVersion={settingsVersion} />
      </Suspense>
    ) : null}
    {settingsTab ? (
      <Suspense fallback={null}>
        <SettingsPage
          tab={settingsTab}
          onTabChange={changeSettingsTab}
          accountFocus={settingsFocus}
          entranceOrigin={settingsEntranceOrigin}
          onClose={closeSettings}
          publicDemo={publicDemo}
          onModelChange={setVisionEnabled}
          onSettingsSaved={() => setSettingsVersion((v) => v + 1)}
          themeChoice={themeChoice}
          onCycleTheme={cycleTheme}
          onOpenDocs={(origin) => setDocsDialog({ entranceOrigin: origin })}
        />
      </Suspense>
    ) : null}
    {paletteOpen ? (
      <Suspense fallback={null}>
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          sessions={sessions}
          folders={sessionFolders}
          chapters={chaptersData?.status === 'done' ? chaptersData.chapters : []}
          activeSessionId={conversationId}
          themeChoice={themeChoice}
          publicDemo={publicDemo}
          hideHome={desktopApp}
          onSelect={handlePaletteSelect}
        />
      </Suspense>
    ) : null}
    {envSetupOpen && envSetupStatus ? (
      <Suspense fallback={null}>
        <EnvironmentSetupDialog
          open={envSetupOpen}
          initialStatus={envSetupStatus}
          initialLocalAi={envSetupLocalAi}
          onStatusUpdate={setEnvSetupStatus}
          onOpenSettings={() => openSettings('env')}
          onOpenModelSettings={() => openSettings('model')}
          onClose={() => {
            setEnvSetupOpen(false)
            try { sessionStorage.setItem('frameseek.envSetupDismissed', '1') } catch { /* ignore */ }
          }}
        />
      </Suspense>
    ) : null}
    </div>
  )
}
