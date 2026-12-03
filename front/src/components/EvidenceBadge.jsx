import React, { useState } from 'react'

const TEXT = { cache: '仅缓存证据', none: '无可回看证据' }

// Show playback limitations and the delete action for a retained upload.
export default function EvidenceBadge({ source, upload = false, onDelete }) {
  const [confirming, setConfirming] = useState(false)
  const state = source?.state || 'cache'
  const canDeleteOriginal = upload && state === 'original' && onDelete
  if (state === 'original' && !canDeleteOriginal) return null

  return (
    <div className="evidence-badge" data-state={state} title={source?.message || ''}>
      {state !== 'original' ? (
        <>
          <span className="evidence-badge__dot" aria-hidden="true" />
          <span>{TEXT[state]}</span>
        </>
      ) : null}
      {canDeleteOriginal ? (
        confirming ? (
          <span className="evidence-badge__confirm">
            删除后只能看缓存画面
            <button type="button" onClick={() => { setConfirming(false); onDelete() }}>确认删除</button>
            <button type="button" onClick={() => setConfirming(false)}>取消</button>
          </span>
        ) : (
          <button type="button" className="evidence-badge__action" onClick={() => setConfirming(true)}>删除原视频</button>
        )
      ) : null}
    </div>
  )
}
