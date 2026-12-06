import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { apiUrl } from '../api/client'
import { notifyStudyModelsUpdated } from '../lib/studyPrefs'
import { IconDownload, IconRefresh } from './Icons'

const ROLE_LABELS = {
  generator: '整理与出题',
  codeReviewer: 'AI 判题',
  visionReviewer: '视觉判题',
  assistProvider: '提示与背诵',
  completionProvider: '编程补全',
  typeReviewProvider: '题型复核',
}

const PLATFORM_LABELS = { macos: 'macOS', windows: 'Windows', linux: 'Linux' }

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}

async function fetchJson(path, options) {
  const response = await fetch(apiUrl(path), options)
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    const error = new Error(typeof payload?.detail === 'string' ? payload.detail : `HTTP ${response.status}`)
    error.status = response.status
    throw error
  }
  return payload
}

export default function EnvironmentModelsPanel({ publicDemo }) {
  const [localStatus, setLocalStatus] = useState(null)
  const [localUnavailable, setLocalUnavailable] = useState('')
  const [installedModels, setInstalledModels] = useState([])
  const [customModel, setCustomModel] = useState('')
  const [modelActionBusy, setModelActionBusy] = useState(false)
  const [modelActionError, setModelActionError] = useState('')

  const [envStatus, setEnvStatus] = useState(null)
  const [envError, setEnvError] = useState('')
  const [envActionError, setEnvActionError] = useState('')
  const [envActionBusy, setEnvActionBusy] = useState(false)

  const [judgeEnv, setJudgeEnv] = useState(null)
  const [judgeBusy, setJudgeBusy] = useState(false)
  const [judgeError, setJudgeError] = useState('')

  const aliveRef = useRef(true)
  const prevLocalJobRef = useRef(null)
  const prevEnvJobRef = useRef(null)

  const refreshModels = useCallback(async (signal) => {
    try {
      const [statusData, ollamaData] = await Promise.all([
        fetchJson('/api/study/recall/api/local-models/status', { signal, cache: 'no-store' }),
        fetchJson('/api/study/recall/api/ai/ollama', { signal, cache: 'no-store' }).catch(() => null),
      ])
      if (!aliveRef.current || signal?.aborted) return
      setLocalStatus(statusData)
      setLocalUnavailable('')
      if (Array.isArray(ollamaData?.models)) setInstalledModels(ollamaData.models)

      const prev = prevLocalJobRef.current
      prevLocalJobRef.current = statusData?.job || null
      if (prev?.status === 'running' && statusData?.job?.status === 'complete') {
        notifyStudyModelsUpdated()
      }
    } catch (err) {
      if (!aliveRef.current || signal?.aborted) return
      setLocalStatus(null)
      if (err?.status === 503) {
        setLocalUnavailable('学习工作台组件尚未安装，请先在下方「运行环境」点击安装，即可在此一键装好 Ollama 并下载模型。')
      } else {
        setLocalUnavailable(err?.message || '本机模型服务暂不可用。')
      }
    }
  }, [])

  const refreshEnvironment = useCallback(async (signal) => {
    try {
      const [envData, judgeData] = await Promise.all([
        fetchJson('/api/environment/status', { signal, cache: 'no-store' }),
        fetchJson('/api/study/recall/api/judge/environment', { signal, cache: 'no-store' }).catch(() => null),
      ])
      if (!aliveRef.current || signal?.aborted) return
      setEnvStatus(envData)
      setEnvError('')
      setJudgeEnv(judgeData)

      const prev = prevEnvJobRef.current
      prevEnvJobRef.current = envData?.job || null
      if (prev?.status === 'running' && envData?.job?.status === 'complete' && envData?.job?.target === 'study') {
        void refreshModels()
      }
    } catch (err) {
      if (!aliveRef.current || signal?.aborted) return
      if (err?.status === 404) {
        setEnvError('当前运行的后端版本未包含 /api/environment 接口，请重启后端后刷新页面。')
      } else {
        setEnvError(err?.message || '无法读取本机环境状态。')
      }
    }
  }, [refreshModels])

  useEffect(() => {
    if (publicDemo) return undefined
    aliveRef.current = true
    const controller = new AbortController()
    void refreshModels(controller.signal)
    void refreshEnvironment(controller.signal)
    return () => {
      aliveRef.current = false
      controller.abort()
    }
  }, [publicDemo, refreshEnvironment, refreshModels])

  const localJobRunning = localStatus?.job?.status === 'running'
  const envJobRunning = envStatus?.job?.status === 'running'
  const judgeBuilding = judgeEnv?.build?.state === 'building'

  useEffect(() => {
    if (publicDemo || (!localJobRunning && !envJobRunning && !judgeBuilding)) return undefined
    const timer = window.setInterval(() => {
      if (localJobRunning) void refreshModels()
      if (envJobRunning || judgeBuilding) void refreshEnvironment()
    }, 1500)
    return () => window.clearInterval(timer)
  }, [envJobRunning, judgeBuilding, localJobRunning, publicDemo, refreshEnvironment, refreshModels])

  const runModelAction = async (action, model) => {
    if (modelActionBusy) return
    setModelActionBusy(true)
    setModelActionError('')
    try {
      const result = await fetchJson(`/api/study/recall/api/local-models/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(model ? { model } : {}),
      })
      if (result?.job && localStatus) {
        setLocalStatus((old) => (old ? { ...old, job: result.job } : old))
      }
      if (action === 'pull' && result?.job?.status !== 'failed') setCustomModel('')
      void refreshModels()
    } catch (err) {
      setModelActionError(err?.message || '操作失败')
    } finally {
      if (aliveRef.current) setModelActionBusy(false)
    }
  }

  const runEnvInstall = async (target) => {
    if (envActionBusy || envJobRunning) return
    setEnvActionBusy(true)
    setEnvActionError('')
    try {
      const result = await fetchJson('/api/environment/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      })
      if (result?.job) {
        setEnvStatus((old) => (old ? { ...old, job: result.job } : old))
      }
      void refreshEnvironment()
    } catch (err) {
      setEnvActionError(err?.message || '启动安装失败')
    } finally {
      if (aliveRef.current) setEnvActionBusy(false)
    }
  }

  const buildJudgeSandbox = async () => {
    if (judgeBusy || judgeBuilding) return
    setJudgeBusy(true)
    setJudgeError('')
    try {
      await fetchJson('/api/study/recall/api/judge/environment/build', { method: 'POST' })
      void refreshEnvironment()
    } catch (err) {
      setJudgeError(err?.message || '无法开始构建沙箱镜像')
    } finally {
      if (aliveRef.current) setJudgeBusy(false)
    }
  }

  const installedNames = useMemo(() => new Set(installedModels.map((item) => item.name)), [installedModels])
  const downloadable = useMemo(
    () => (localStatus?.recommendations || []).filter((item) => !installedNames.has(item.model)),
    [installedNames, localStatus],
  )
  const recommendedModels = useMemo(() => downloadable.filter((item) => item.recommendedFor?.length), [downloadable])
  const otherModels = useMemo(() => downloadable.filter((item) => !item.recommendedFor?.length), [downloadable])

  if (publicDemo) {
    return (
      <section className="settings-model" aria-label="环境与模型">
        <p className="settings-model__note">本机模型下载与运行环境安装仅在本地运行时开放。</p>
      </section>
    )
  }

  const machine = localStatus?.machine
  const machineSummary = machine ? [
    [PLATFORM_LABELS[machine.platform] || machine.platform, machine.arch].filter(Boolean).join(' '),
    machine.memoryBytes ? `${Math.round(machine.memoryBytes / (1024 ** 3))} GiB 内存` : '',
    machine.freeDiskBytes ? `${formatSize(machine.freeDiskBytes)} 可用空间` : '',
  ].filter(Boolean).join(' · ') : ''

  const localJob = localStatus?.job
  const modelBusy = modelActionBusy || localJobRunning
  const envJob = envStatus?.job

  return (
    <div className="env-panel">
      <section className="settings-model" aria-label="本机模型与 Ollama">
        <div className="env-section-head">
          <div>
            <h3 className="settings-model__title">本机模型（Ollama）</h3>
            {machineSummary ? <p className="env-subnote">{machineSummary}</p> : null}
          </div>
          <button
            type="button"
            className="settings-control-button"
            onClick={() => { void refreshModels() }}
            disabled={modelActionBusy}
          >
            <IconRefresh size={14} /> 重新检测
          </button>
        </div>

        <div className="settings-model__card env-card">
          {localUnavailable ? (
            <p className="settings-model__note" style={{ marginTop: 0 }}>{localUnavailable}</p>
          ) : !localStatus ? (
            <p className="env-subnote" role="status">正在检测本机 Ollama 环境…</p>
          ) : (
            <>
              <div className="env-status-row">
                <div className="env-status-row__info">
                  <span className={`env-badge ${localStatus.running ? 'is-ok' : 'is-warn'}`}>
                    {localStatus.running ? 'Ollama 运行中' : localStatus.installed ? '已安装，未启动' : '尚未安装 Ollama'}
                  </span>
                  {localStatus.setupHint && !localStatus.running ? (
                    <span className="env-subnote">{localStatus.setupHint}</span>
                  ) : null}
                </div>
                {!localStatus.running && localStatus.setupSupported ? (
                  <button
                    type="button"
                    className="btn btn--dark env-action-btn"
                    disabled={modelBusy}
                    onClick={() => runModelAction('setup')}
                  >
                    {localStatus.installed ? '启动 Ollama' : '安装并启动 Ollama'}
                  </button>
                ) : !localStatus.running ? (
                  <a className="settings-control-button" href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">
                    前往下载 Ollama
                  </a>
                ) : null}
              </div>

              {localJob ? (
                <div className="env-job" data-status={localJob.status}>
                  <div className="env-job__head">
                    <span>
                      {localJob.model ? <code>{localJob.model}</code> : null}
                      {localJob.model ? ' · ' : ''}
                      {localJob.message}
                    </span>
                    {localJob.kind === 'pull' && localJob.status === 'running' ? (
                      <button type="button" className="account-card__link" disabled={modelActionBusy} onClick={() => runModelAction('cancel')}>
                        取消下载
                      </button>
                    ) : null}
                  </div>
                  {localJob.status === 'running' ? (
                    <div className="env-job__bar">
                      <progress value={localJob.progress ?? undefined} max="100" />
                      {localJob.progress !== null ? <span>{Math.floor(localJob.progress)}%</span> : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {modelActionError ? <p className="field-error" role="alert">{modelActionError}</p> : null}

              {installedModels.length ? (
                <div className="env-installed">
                  <span className="env-subnote">已安装模型</span>
                  <div className="env-installed-pills">
                    {installedModels.map((item) => (
                      <span key={item.name} className="env-installed-pill">
                        <code>{item.name}</code>
                        {item.size ? <small>{formatSize(item.size)}</small> : null}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              {recommendedModels.length ? (
                <div className="env-model-block">
                  <div className="env-model-block__head">
                    <strong>推荐下载</strong>
                    {!localStatus.running ? <span className="env-subnote">启动 Ollama 后可下载</span> : null}
                  </div>
                  <ul className="env-model-list">
                    {recommendedModels.map((item) => (
                      <li key={item.model} className="env-model-item">
                        <div className="env-model-item__info">
                          <strong>{item.label}</strong>
                          <span>
                            <code>{item.model}</code> · 约 {formatSize(item.sizeBytes)} · {item.recommendedFor.map((r) => ROLE_LABELS[r] || r).join('、')}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="settings-control-button env-compact-btn"
                          disabled={!localStatus.running || modelBusy}
                          onClick={() => runModelAction('pull', item.model)}
                        >
                          <IconDownload size={14} /> 下载
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <details className="settings-advanced env-extra-models">
                <summary>下载其他或自定义模型</summary>
                <div className="study-drawer-body">
                  {otherModels.length ? (
                    <ul className="env-model-list">
                      {otherModels.map((item) => (
                        <li key={item.model} className="env-model-item">
                          <div className="env-model-item__info">
                            <strong>{item.label}</strong>
                            <span>
                              <code>{item.model}</code> · 约 {formatSize(item.sizeBytes)}
                              {item.fits === false && item.minMemoryBytes
                                ? ` · 建议 ${Math.round(item.minMemoryBytes / (1024 ** 3))} GiB 内存`
                                : ''}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="settings-control-button env-compact-btn"
                            disabled={!localStatus.running || modelBusy}
                            onClick={() => runModelAction('pull', item.model)}
                          >
                            <IconDownload size={14} /> 下载
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <form
                    className="env-custom-pull"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (customModel.trim()) void runModelAction('pull', customModel.trim())
                    }}
                  >
                    <input
                      type="text"
                      value={customModel}
                      spellCheck={false}
                      maxLength={120}
                      placeholder="输入 Ollama 模型名，例如 qwen3.5:9b"
                      disabled={!localStatus.running || modelBusy}
                      onChange={(e) => setCustomModel(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="settings-control-button env-compact-btn"
                      disabled={!localStatus.running || modelBusy || !customModel.trim()}
                    >
                      下载模型
                    </button>
                  </form>
                </div>
              </details>
            </>
          )}
        </div>
      </section>

      <section className="settings-model" aria-label="运行环境检测与安装">
        <div className="env-section-head">
          <div>
            <h3 className="settings-model__title">运行环境与依赖</h3>
            {envStatus ? (
              <p className="env-subnote">
                当前系统 {PLATFORM_LABELS[envStatus.platform] || envStatus.platform} {envStatus.arch}
                {envStatus.uvAvailable ? ' · uv 可用' : ' · 未检测到 uv'}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="settings-control-button"
            onClick={() => { void refreshEnvironment() }}
            disabled={envActionBusy}
          >
            <IconRefresh size={14} /> 重新检测
          </button>
        </div>

        <div className="settings-model__card env-card">
          {envError ? (
            <p className="field-error" role="alert">{envError}</p>
          ) : !envStatus ? (
            <p className="env-subnote" role="status">正在检测运行环境…</p>
          ) : (
            <>
              <ul className="env-model-list">
                {envStatus.items.map((item) => (
                  <li key={item.id} className="env-model-item">
                    <div className="env-model-item__info">
                      <div className="env-item-title">
                        <strong>{item.label}</strong>
                        <span className={`env-badge ${item.installed ? 'is-ok' : item.optional ? 'is-muted' : 'is-warn'}`}>
                          {item.installed ? '已就绪' : item.optional ? '可选 · 未安装' : '未安装'}
                        </span>
                      </div>
                      <span>{item.purpose}</span>
                      {!item.installed && item.manualHint && !item.installable ? (
                        <code className="env-manual-cmd">{item.manualHint}</code>
                      ) : null}
                    </div>
                    {!item.installed && item.installable ? (
                      <button
                        type="button"
                        className="settings-control-button env-compact-btn"
                        disabled={envActionBusy || envJobRunning}
                        onClick={() => runEnvInstall(item.id)}
                      >
                        安装
                      </button>
                    ) : null}
                  </li>
                ))}
                {judgeEnv ? (
                  <li className="env-model-item">
                    <div className="env-model-item__info">
                      <div className="env-item-title">
                        <strong>编程题沙箱（Docker）</strong>
                        <span className={`env-badge ${judgeEnv.docker?.imageReady ? 'is-ok' : 'is-muted'}`}>
                          {judgeEnv.docker?.imageReady ? '镜像已就绪' : judgeEnv.docker?.available ? '未构建镜像' : '可选 · 未启用 Docker'}
                        </span>
                      </div>
                      <span>在隔离容器中安全运行编程练习代码并核对输出</span>
                    </div>
                    {judgeEnv.docker?.available && !judgeEnv.docker?.imageReady ? (
                      <button
                        type="button"
                        className="settings-control-button env-compact-btn"
                        disabled={judgeBusy || judgeBuilding}
                        onClick={buildJudgeSandbox}
                      >
                        {judgeBuilding ? '构建中…' : '构建镜像'}
                      </button>
                    ) : null}
                  </li>
                ) : null}
              </ul>

              {envActionError ? <p className="field-error" role="alert">{envActionError}</p> : null}
              {judgeError ? <p className="field-error" role="alert">{judgeError}</p> : null}

              {envJob ? (
                <div className="env-job" data-status={envJob.status}>
                  <div className="env-job__head">
                    <span>{envJob.message}</span>
                  </div>
                  {envJob.log?.length ? (
                    <pre className="env-log">{envJob.log.slice(-4).join('\n')}</pre>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  )
}
