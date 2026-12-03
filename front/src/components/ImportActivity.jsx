import React from 'react'
import { IconAlert, IconCheck, IconFilm, IconImage, IconLink } from './Icons'
import { linkPlatform, platformName } from '../lib/platforms'
import { screenStep, speechStep } from '../stages/AnalyzeHud'
import '../styles/import-activity.css'

function readStatus(source) {
  if (source.status === 'failed') return '解析未完成'
  if (source.status === 'resolving') return '解析链接'
  if (source.status === 'uploading') return source.upload ? `正在上传 ${Math.round(source.upload * 100)}%` : '正在上传'
  if (source.status === 'done') return '解析完成'
  if (source.detail) return source.detail
  if (!source.framesDone) return source.kind === 'images' ? '读取图片' : '读取关键帧'
  if (['running', 'pending'].includes(source.transcript?.status)) return '转写语音'
  if (['running', 'pending'].includes(source.screentext?.status)) return '识别画面文字'
  return '整理素材'
}

export default function ImportActivity({ sources, primaryId, onOpen, onShowAccounts, onRetry, retrying }) {
  return (
    <section className="import-activity" aria-label="来源和解析进度">
      <ul>
        {sources.map((source) => {
          const link = linkPlatform(source.url)
          const platform = source.platform ? platformName(source.platform) : link?.name
          const account = /元宝|视频号/.test(source.error || '') ? 'yuanbao' : source.platform || link?.id
          const Icon = source.url ? IconLink : source.kind === 'images' ? IconImage : IconFilm
          const speechFailed = ['failed', 'unavailable'].includes(source.transcript?.status)
          const speechError = speechFailed ? source.transcript.message : ''
          const speechNotice = !speechFailed && /已跳过|已回退/.test(source.transcript?.message || '') ? source.transcript.message : ''
          const error = source.error || speechError
          const speech = speechError ? '' : speechStep(source.transcript).value
          const screen = screenStep(source.screentext).value
          const stats = [
            source.total > 0 && `${source.kind === 'images' ? '图片' : '画面'} ${source.ok}/${source.total}${source.missing ? ` · 缺失 ${source.missing}` : ''}`,
            source.kind !== 'images' && speech && `语音 ${speech}`,
            screen && `画面文字 ${screen}`,
          ].filter(Boolean).join(' · ')
          const hasGaps = source.missing > 0 || speechFailed || source.screentext?.status === 'failed'
          return (
            <li key={source.url || 'local'} className="import-activity__source" data-status={source.status}>
              <Icon size={16} />
              <div className="import-activity__source-content">
                <strong title={source.title}>{source.title}</strong>
                {platform || stats ? <span className="import-activity__details">{[platform, stats].filter(Boolean).join(' · ')}</span> : null}
                {error ? <span className="import-activity__error" role="alert">{error}</span> : null}
                {speechNotice ? <span className="import-activity__details">{speechNotice}</span> : null}
                {source.error?.includes('「账号」') && onShowAccounts
                  ? <button type="button" className="link-btn" onClick={(event) => onShowAccounts(account, event.currentTarget)}>去扫码登录</button> : null}
              </div>
              <span className="import-activity__status" role="status">
                {source.status === 'done' ? <IconCheck size={14} />
                  : source.status === 'failed' ? <IconAlert size={14} /> : <span className="spinner-dot" />}
                {readStatus(source)}
              </span>
              {onRetry && source.id && source.id === primaryId && (source.status === 'done' && hasGaps || retrying)
                ? <button type="button" className="link-btn import-activity__retry" onClick={onRetry} disabled={retrying}>重试未完成内容</button> : null}
              {source.id && primaryId !== source.id && source.status === 'done' && onOpen
                ? <button type="button" className="link-btn" onClick={() => onOpen(source.id)}>打开来源</button> : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
