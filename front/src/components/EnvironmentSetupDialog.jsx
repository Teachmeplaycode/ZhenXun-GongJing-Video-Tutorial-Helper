import React, { useEffect, useMemo, useRef, useState } from 'react'
import { apiUrl } from '../api/client'
import { installableMissingItems, missingRequiredItems } from '../lib/envCheck'
import { notifyStudyModelsUpdated } from '../lib/studyPrefs'
import { IconCheck, IconClose, IconDownload } from './Icons'
import '../styles/env-setup-dialog.css'

async function fetchEnvStatus(signal) {
  const resp = await fetch(apiUrl('/api/environment/status'), { signal, cache: 'no-store' })
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  return resp.json()
}

export default function EnvironmentSetupDialog({
  open,
  initialStatus,
  onStatusUpdate,
  onOpenSettings,
  onClose,
}) {
  const dialogRef = useRef(null)
  const aliveRef = useRef(true)
  const [envStatus, setEnvStatus] = useState(initialStatus)
  const [trackedIds, setTrackedIds] = useState(() => missingRequiredItems(initialStatus?.items).map((i) => i.id))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setEnvStatus(initialStatus)
    const missing = missingRequiredItems(initialStatus?.items).map((i) => i.id)
    if (missing.length) {
      setTrackedIds((prev) => Array.from(new Set([...prev, ...missing])))
    }
  }, [initialStatus])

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
  const allReady = remainingMissing.length === 0

  const installSingle = async (targetId) => {
    const resp = await fetch(apiUrl('/api/environment/install'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: targetId }),
    })
    const payload = await resp.json().catch(() => null)
    if (!resp.ok) {
      throw new Error(typeof payload?.detail === 'string' ? payload.detail : `安装启动失败（HTTP ${resp.status}）`)
    }
    if (aliveRef.current && payload?.job) {
      setEnvStatus((prev) => (prev ? { ...prev, job: payload.job } : prev))
    }

    // Poll until background install finishes
    for (let attempt = 0; attempt < 240; attempt += 1) {
      if (!aliveRef.current) return null
      await new Promise((r) => setTimeout(r, 800))
      const fresh = await fetchEnvStatus()
      if (!aliveRef.current) return null
      setEnvStatus(fresh)
      onStatusUpdate?.(fresh)
      const status = fresh?.job?.status
      if (status && status !== 'running') {
        if (targetId === 'study' && status === 'complete') {
          notifyStudyModelsUpdated()
        }
        return fresh.job
      }
    }
    throw new Error('安装等待超时，请前往「设置 → 运行环境」查看详情。')
  }

  const handleInstallOne = async (targetId) => {
    if (busy || jobRunning) return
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
      if (aliveRef.current) setBusy(false)
    }
  }

  const handleInstallAll = async () => {
    if (busy || jobRunning || !remainingInstallable.length) return
    setBusy(true)
    setError('')
    const queue = remainingInstallable.map((item) => item.id)
    try {
      for (const id of queue) {
        const job = await installSingle(id)
        if (!aliveRef.current) return
        if (job?.status === 'failed') {
          setError(job.message || `组件 ${id} 安装失败，已停止后续安装。`)
          break
        }
      }
    } catch (err) {
      if (aliveRef.current) setError(err?.message || '安装过程中出错')
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="env-setup-dialog"
      aria-label="运行环境缺失提醒"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy && !jobRunning) onClose?.()
      }}
    >
      <div className="env-setup-dialog__header">
        <div>
          <h2 className="env-setup-dialog__title">
            {allReady ? '核心运行环境已全部就绪' : '检测到缺失核心运行组件'}
          </h2>
          <p className="env-setup-dialog__sub">
            {allReady
              ? '所有必需组件已安装完成，可以开始分析视频与使用学习工作台。'
              : '为保证多平台解析兜底（Alcedo）、学习工作台与本地能力正常使用，建议一键自动下载安装。'}
          </p>
        </div>
        <button
          type="button"
          className="env-setup-dialog__close"
          aria-label="关闭环境提醒"
          disabled={busy || jobRunning}
          onClick={() => onClose?.()}
        >
          <IconClose size={15} />
        </button>
      </div>

      <div className="env-setup-dialog__body">
        {displayItems.map((item) => {
          const isInstallingThis = (busy || jobRunning) && activeJob?.target === item.id && activeJob?.status === 'running'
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
                  disabled={busy || jobRunning}
                  onClick={() => handleInstallOne(item.id)}
                >
                  <IconDownload size={14} />
                  <span>{isInstallingThis ? '安装中…' : '安装'}</span>
                </button>
              ) : null}
            </div>
          )
        })}

        {activeJob ? (
          <pre className="env-setup-dialog__log">
            {[activeJob.message, ...(activeJob.log || [])].filter(Boolean).join('\n')}
          </pre>
        ) : null}
        {error ? <p className="env-setup-dialog__error" role="alert">{error}</p> : null}
      </div>

      <div className="env-setup-dialog__footer">
        {onOpenSettings ? (
          <button
            type="button"
            className="env-setup-dialog__btn"
            disabled={busy || jobRunning}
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
                disabled={busy || jobRunning}
                onClick={() => onClose?.()}
              >
                稍后再说
              </button>
              {remainingInstallable.length ? (
                <button
                  type="button"
                  className="env-setup-dialog__btn env-setup-dialog__btn--primary"
                  disabled={busy || jobRunning}
                  onClick={handleInstallAll}
                >
                  <IconDownload size={15} />
                  <span>{busy || jobRunning ? '正在自动安装…' : `一键安装全部（${remainingInstallable.length}）`}</span>
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
