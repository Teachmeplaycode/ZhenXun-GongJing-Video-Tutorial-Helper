import React, { useEffect, useMemo, useRef, useState } from 'react'
import { apiUrl } from '../api/client'
import {
  installableMissingItems,
  missingRequiredItems,
  needsLocalAiSetup,
  pickRecommendedLocalModel,
} from '../lib/envCheck'
import { notifyStudyModelsUpdated } from '../lib/studyPrefs'
import { IconCheck, IconClose, IconDownload } from './Icons'
import '../styles/env-setup-dialog.css'

async function fetchJson(path, options) {
  const resp = await fetch(apiUrl(path), options)
  const payload = await resp.json().catch(() => null)
  if (!resp.ok) {
    const err = new Error(typeof payload?.detail === 'string' ? payload.detail : `HTTP ${resp.status}`)
    err.status = resp.status
    throw err
  }
  return payload
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  return bytes >= 1e9 ? `约 ${(bytes / 1e9).toFixed(1)} GB` : `约 ${Math.round(bytes / 1e6)} MB`
}

export default function EnvironmentSetupDialog({
  open,
  initialStatus,
  initialLocalAi = null,
  onStatusUpdate,
  onOpenSettings,
  onOpenModelSettings,
  onClose,
}) {
  const dialogRef = useRef(null)
  const aliveRef = useRef(true)
  const [envStatus, setEnvStatus] = useState(initialStatus)
  const [localAi, setLocalAi] = useState(initialLocalAi)
  const [trackedIds, setTrackedIds] = useState(() => missingRequiredItems(initialStatus?.items).map((i) => i.id))
  const [busy, setBusy] = useState(false)
  const [stepNote, setStepNote] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    setEnvStatus(initialStatus)
    const missing = missingRequiredItems(initialStatus?.items).map((i) => i.id)
    if (missing.length) {
      setTrackedIds((prev) => Array.from(new Set([...prev, ...missing])))
    }
  }, [initialStatus])

  useEffect(() => {
    setLocalAi(initialLocalAi)
  }, [initialLocalAi])

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return undefined
    if (open) {
      if (!dialog.open) dialog.showModal()
    } else if (dialog.open) {
      dialog.close()
    }
    return undefined
  }, [open])

  const allItems = envStatus?.items || []
  const displayItems = useMemo(() => {
    const byId = new Map(allItems.map((item) => [item.id, item]))
    const list = trackedIds.map((id) => byId.get(id)).filter(Boolean)
    return list.length ? list : missingRequiredItems(allItems)
  }, [allItems, trackedIds])

  const remainingMissing = useMemo(() => missingRequiredItems(allItems), [allItems])
  const remainingInstallable = useMemo(() => installableMissingItems(allItems), [allItems])
  const activeJob = envStatus?.job || null
  const jobRunning = activeJob?.status === 'running'

  const localStatus = localAi?.localStatus || null
  const installedModels = localAi?.installedModels || []
  const localJob = localStatus?.job || null
  const localJobRunning = localJob?.status === 'running'
  const showLocalAiCard = Boolean(localAi?.show)
  const localAiStillNeeded = showLocalAiCard && needsLocalAiSetup({
    settingsValues: localAi?.settingsValues,
    localStatus,
    installedModels,
  })
  const recommended = useMemo(() => pickRecommendedLocalModel(localStatus), [localStatus])

  const allReady = remainingMissing.length === 0 && !localAiStillNeeded
  const working = busy || jobRunning || localJobRunning

  const refreshLocalAiState = async () => {
    const [statusData, ollamaData] = await Promise.all([
      fetchJson('/api/study/recall/api/local-models/status', { cache: 'no-store' }).catch(() => null),
      fetchJson('/api/study/recall/api/ai/ollama', { cache: 'no-store' }).catch(() => null),
    ])
    if (!aliveRef.current) return null
    const models = Array.isArray(ollamaData?.models) ? ollamaData.models : []
    setLocalAi((prev) => (prev ? { ...prev, localStatus: statusData || prev.localStatus, installedModels: models } : prev))
    return { statusData, models }
  }

  const installSingle = async (targetId) => {
    const payload = await fetchJson('/api/environment/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: targetId }),
    })
    if (aliveRef.current && payload?.job) {
      setEnvStatus((prev) => (prev ? { ...prev, job: payload.job } : prev))
    }

    for (let attempt = 0; attempt < 240; attempt += 1) {
      if (!aliveRef.current) return null
      await new Promise((r) => setTimeout(r, 800))
      const fresh = await fetchJson('/api/environment/status', { cache: 'no-store' })
      if (!aliveRef.current) return null
      setEnvStatus(fresh)
      onStatusUpdate?.(fresh)
      const status = fresh?.job?.status
      if (status && status !== 'running') {
        if (targetId === 'study' && status === 'complete') {
          notifyStudyModelsUpdated()
          await refreshLocalAiState()
        }
        return fresh.job
      }
    }
    throw new Error('安装等待超时，请前往「设置 → 环境与模型」查看详情。')
  }

  const runLocalModelJob = async (action, model) => {
    const payload = await fetchJson(`/api/study/recall/api/local-models/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(model ? { model } : {}),
    })
    if (aliveRef.current && payload?.job) {
      setLocalAi((prev) => (prev && prev.localStatus
        ? { ...prev, localStatus: { ...prev.localStatus, job: payload.job } }
        : prev))
    }

    for (let attempt = 0; attempt < 600; attempt += 1) {
      if (!aliveRef.current) return null
      await new Promise((r) => setTimeout(r, 1000))
      const latest = await refreshLocalAiState()
      const job = latest?.statusData?.job
      if (job && job.status !== 'running') {
        if (job.status === 'complete') notifyStudyModelsUpdated()
        return job
      }
    }
    throw new Error('本地模型下载超时，请前往「设置 → 环境与模型」查看进度。')
  }

  const setupLocalAiFlow = async () => {
    let latest = await refreshLocalAiState()
    let status = latest?.statusData || localStatus
    let models = latest?.models || installedModels

    if (!status) {
      throw new Error('学习组件尚未就绪，无法自动初始化 Ollama，请先完成上方学习组件安装。')
    }

    if (!status.running) {
      setStepNote(status.installed ? '正在启动本机 Ollama 服务…' : '正在自动下载并安装 Ollama…')
      const job = await runLocalModelJob('setup')
      if (!aliveRef.current) return
      if (job?.status === 'failed') {
        throw new Error(job.message || 'Ollama 安装或启动失败')
      }
      latest = await refreshLocalAiState()
      status = latest?.statusData || status
      models = latest?.models || models
    }

    const targetModel = models[0]?.name || recommended.model || 'qwen3.5:9b'
    if (!models.length) {
      setStepNote(`正在下载推荐本地多模态模型 ${targetModel}…`)
      const job = await runLocalModelJob('pull', targetModel)
      if (!aliveRef.current) return
      if (job?.status === 'failed') {
        throw new Error(job.message || `下载模型 ${targetModel} 失败`)
      }
      await refreshLocalAiState()
    }

    setStepNote('正在应用免 Key 全本地运行配置…')
    await fetchJson('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        values: {
          ROUTE_CHAT: 'local',
          ROUTE_NOTES: 'local',
          ROUTE_QUIZ: 'local',
          ROUTE_VISION: 'local',
          ROUTE_LIGHT: 'local',
          ASR_BACKEND: 'auto',
          LOCAL_LLM_MODEL: targetModel,
          ROUTE_FALLBACK_CLOUD: 'off',
        },
        clear: [],
      }),
    })
    setStepNote('')
  }

  const handleInstallOne = async (targetId) => {
    if (working) return
    setBusy(true)
    setError('')
    try {
      const job = await installSingle(targetId)
      if (job?.status === 'failed') {
        setError(job.message || '安装失败，请查看下方日志。')
      }
    } catch (err) {
      if (aliveRef.current) setError(err?.message || '安装失败')
    } finally {
      if (aliveRef.current) {
        setBusy(false)
        setStepNote('')
      }
    }
  }

  const handleOneClickAll = async () => {
    if (working) return
    setBusy(true)
    setError('')
    const queue = remainingInstallable.map((item) => item.id)
    try {
      for (const id of queue) {
        setStepNote(`正在安装核心组件：${id}…`)
        const job = await installSingle(id)
        if (!aliveRef.current) return
        if (job?.status === 'failed') {
          setError(job.message || `组件 ${id} 安装失败，已停止后续安装。`)
          return
        }
      }
      if (localAiStillNeeded) {
        await setupLocalAiFlow()
      }
    } catch (err) {
      if (aliveRef.current) setError(err?.message || '自动安装过程中出错')
    } finally {
      if (aliveRef.current) {
        setBusy(false)
        setStepNote('')
      }
    }
  }

  const primaryLabel = () => {
    if (working) return stepNote || '正在自动配置…'
    if (remainingInstallable.length && localAiStillNeeded) return '一键配齐本地环境与模型'
    if (localAiStillNeeded) return '一键配好纯本地模式（免 Key）'
    return `一键安装全部（${remainingInstallable.length}）`
  }

  const localStatusBadge = localStatus?.running && installedModels.length
    ? '已就绪'
    : localJobRunning
      ? '配置中…'
      : !localStatus?.installed
        ? '未安装 Ollama'
        : !localStatus?.running
          ? '未启动'
          : '待下载模型'

  return (
    <dialog
      ref={dialogRef}
      className="env-setup-dialog"
      aria-label="运行环境缺失提醒"
      onCancel={(e) => {
        e.preventDefault()
        if (!working) onClose?.()
      }}
    >
      <div className="env-setup-dialog__header">
        <div>
          <h2 className="env-setup-dialog__title">
            {allReady
              ? '本地运行环境已全部就绪'
              : displayItems.length
                ? '检测到缺失核心运行组件'
                : '一键开启免 Key 纯本地模式'}
          </h2>
          <p className="env-setup-dialog__sub">
            {allReady
              ? '必需组件与模型均已就绪，现在可以立即开始分析视频与刷题。'
              : '无需手动敲命令或折腾多个 API Key，点一下即可自动下载安装并完成配置。'}
          </p>
        </div>
        <button
          type="button"
          className="env-setup-dialog__close"
          aria-label="关闭环境提醒"
          disabled={working}
          onClick={() => onClose?.()}
        >
          <IconClose size={15} />
        </button>
      </div>

      <div className="env-setup-dialog__body">
        {displayItems.length ? (
          <>
            <div className="env-setup-dialog__section-label">核心运行组件</div>
            {displayItems.map((item) => {
              const isInstallingThis = working && activeJob?.target === item.id && activeJob?.status === 'running'
              return (
                <div key={item.id} className="env-setup-dialog__item">
                  <div className="env-setup-dialog__item-main">
                    <div className="env-setup-dialog__item-top">
                      <span className="env-setup-dialog__item-name">{item.label}</span>
                      {item.installed ? (
                        <span className="env-setup-dialog__badge env-setup-dialog__badge--ok">已就绪</span>
                      ) : isInstallingThis ? (
                        <span className="env-setup-dialog__badge">安装中…</span>
                      ) : (
                        <span className="env-setup-dialog__badge env-setup-dialog__badge--missing">必装 · 缺失</span>
                      )}
                    </div>
                    <div className="env-setup-dialog__item-desc">{item.purpose}</div>
                    {!item.installed && !item.installable && item.manualHint ? (
                      <code className="env-setup-dialog__cmd">{item.manualHint}</code>
                    ) : null}
                  </div>
                  {item.installed ? (
                    <IconCheck size={16} />
                  ) : item.installable ? (
                    <button
                      type="button"
                      className="env-setup-dialog__item-btn"
                      disabled={working}
                      onClick={() => handleInstallOne(item.id)}
                    >
                      <IconDownload size={14} />
                      <span>{isInstallingThis ? '安装中…' : '安装'}</span>
                    </button>
                  ) : null}
                </div>
              )
            })}
          </>
        ) : null}

        {showLocalAiCard ? (
          <>
            <div className="env-setup-dialog__section-label">免 Key 本地大模型（文本 + 视觉一体）</div>
            <div className="env-setup-dialog__item">
              <div className="env-setup-dialog__item-main">
                <div className="env-setup-dialog__item-top">
                  <span className="env-setup-dialog__item-name">Ollama + {recommended.model}</span>
                  <span className={`env-setup-dialog__badge ${localAiStillNeeded ? 'env-setup-dialog__badge--missing' : 'env-setup-dialog__badge--ok'}`}>
                    {localStatusBadge}
                  </span>
                </div>
                <div className="env-setup-dialog__item-desc">
                  {localAiStillNeeded
                    ? `未配置云端 API Key；自动安装启动 Ollama 并拉取 ${recommended.model}${recommended.sizeBytes ? `（${formatSize(recommended.sizeBytes)}）` : ''}，语音转写默认走本机，零 Key 开箱即用。`
                    : `已就绪：${installedModels[0]?.name || recommended.model}，全部功能已切换为纯本地运行。`}
                </div>
              </div>
              {!localAiStillNeeded ? <IconCheck size={16} /> : null}
            </div>
          </>
        ) : null}

        {localJob && localJob.status === 'running' ? (
          <div className="env-setup-dialog__progress">
            <span>{localJob.message || stepNote || '正在下载…'}</span>
            <progress value={localJob.progress ?? undefined} max="100" />
            {Number.isFinite(localJob.progress) ? <span>{Math.floor(localJob.progress)}%</span> : null}
          </div>
        ) : null}

        {activeJob ? (
          <pre className="env-setup-dialog__log">
            {[activeJob.message, ...(activeJob.log || [])].filter(Boolean).join('\n')}
          </pre>
        ) : null}
        {error ? <p className="env-setup-dialog__error" role="alert">{error}</p> : null}
      </div>

      <div className="env-setup-dialog__footer">
        {localAiStillNeeded && onOpenModelSettings ? (
          <button
            type="button"
            className="env-setup-dialog__btn"
            disabled={working}
            onClick={() => {
              onClose?.()
              onOpenModelSettings()
            }}
          >
            已有云端 API Key
          </button>
        ) : onOpenSettings ? (
          <button
            type="button"
            className="env-setup-dialog__btn"
            disabled={working}
            onClick={() => {
              onClose?.()
              onOpenSettings()
            }}
          >
            环境设置
          </button>
        ) : null}
        <div className="env-setup-dialog__actions">
          {allReady ? (
            <button type="button" className="env-setup-dialog__btn env-setup-dialog__btn--primary" onClick={() => onClose?.()}>
              开始使用
            </button>
          ) : (
            <>
              <button
                type="button"
                className="env-setup-dialog__btn"
                disabled={working}
                onClick={() => onClose?.()}
              >
                稍后再说
              </button>
              {remainingInstallable.length || localAiStillNeeded ? (
                <button
                  type="button"
                  className="env-setup-dialog__btn env-setup-dialog__btn--primary"
                  disabled={working}
                  onClick={handleOneClickAll}
                >
                  <IconDownload size={15} />
                  <span>{primaryLabel()}</span>
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
