import React, { useLayoutEffect, useRef, useState } from 'react'
import { IconArrowRight, IconClose, IconFilm, IconImage, IconLink, IconPlus, IconSettings } from '../components/Icons'
import { linkFrameUrl } from '../api/client'
import { extractLinks, withoutLinks, MAX_IMPORT_LINKS } from '../lib/links'
import { normalizeOcrMode } from '../lib/ocrMode'
import { fmtBytes, fmtClock } from '../lib/format'
import { animateWindowFrom, captureWindowOrigin } from '../lib/window-motion'
import { linkPlatform, platformName } from '../lib/platforms'
import { BRAND, WORKSPACE_CONTENT } from '../config/workspace'
import Wordmark from '../components/Wordmark'
import HomeMotifs from '../components/HomeMotifs'
import HomePointerScan from '../components/HomePointerScan'
import SamplingOptions, { DEFAULT_SAMPLING, customized, presetLabel, samplingSpec } from '../components/SamplingOptions'

const MAX_PICTURES = 60
const SAMPLING_KEY = 'import.sampling'
export function loadSampling() {
  try {
    const saved = JSON.parse(localStorage.getItem(SAMPLING_KEY) || '{}')
    return { ...DEFAULT_SAMPLING, ...saved, ocr_mode: normalizeOcrMode(saved?.ocr_mode) }
  } catch {
    return DEFAULT_SAMPLING
  }
}

function isImage(file) {
  return file.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif)$/i.test(file.name)
}

export default function ImportPanel({ compact = false, showDesktopDetails = true, active = true, onStart, slideRef, externalError = '', onClearError, onShowAccounts, publicDemo = false, samples = [], onOpenSample = null }) {
  const [picking, setPicking] = useState(false)
  const [file, setFile] = useState(null)
  const [pics, setPics] = useState([])
  const [draft, setDraft] = useState('')
  const [attachedLinks, setAttachedLinks] = useState([])
  const [sampling, setSamplingState] = useState(loadSampling)
  const [samplingOpen, setSamplingOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef(null)
  const draftRef = useRef(null)
  const samplingButtonRef = useRef(null)
  const samplingDialogRef = useRef(null)
  const samplingOrigin = useRef(null)

  const links = [...new Set([...attachedLinks, ...extractLinks(draft)])]
  const task = withoutLinks(draft)
  const mode = pics.length ? 'images' : file ? 'file' : links.length > 1 ? 'links' : links.length ? 'link' : 'empty'
  const shownError = error || externalError
  const sendLabel = mode === 'images' ? '读取图片' : mode === 'link' ? '解析链接'
    : mode === 'links' ? `解析 ${links.length} 个链接` : '开始解析'
  const hint = links.length > MAX_IMPORT_LINKS ? `一次最多解析 ${MAX_IMPORT_LINKS} 个链接，请移除多余链接`
    : publicDemo && mode === 'empty' ? '支持 B 站、抖音、小红书、快手、视频号等平台的分享链接' : ''

  useLayoutEffect(() => {
    if (!samplingOpen) return
    const dialog = samplingDialogRef.current
    if (!active) {
      dialog.close()
      setSamplingOpen(false)
      return
    }
    dialog.showModal()
    return animateWindowFrom(dialog, samplingOrigin.current)
  }, [active, samplingOpen])

  const clearError = () => {
    setError('')
    onClearError?.()
  }
  const clearMedia = () => {
    setFile(null)
    setPics([])
  }
  const setSampling = (next) => {
    setSamplingState(next)
    try {
      localStorage.setItem(SAMPLING_KEY, JSON.stringify(next))
    } catch {
      // Private mode can prevent saving the setting across visits.
    }
  }
  const closeSampling = () => {
    samplingDialogRef.current?.close()
    setSamplingOpen(false)
    samplingButtonRef.current?.focus({ preventScroll: true })
  }
  const accept = (picked) => {
    const files = [...(picked || [])]
    if (!files.length) return
    const images = files.every(isImage)
    if (!images && files.some(isImage)) {
      setError('视频和图片请分开导入，一次选择一个视频或一组图片')
      return
    }
    if (images && files.length > MAX_PICTURES) {
      setError(`一次最多 ${MAX_PICTURES} 张图片`)
      return
    }
    if (!images && files.length > 1) {
      setError('一次只能导入一个视频，请重新选择')
      return
    }
    if (!images && !files[0].type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|m4v)$/i.test(files[0].name)) {
      setError('请选择 MP4、MOV、WEBM 等视频文件，或者几张图片')
      return
    }
    clearError()
    setAttachedLinks([])
    setDraft(task)
    setFile(images ? null : files[0])
    setPics(images ? files : [])
    draftRef.current?.focus({ preventScroll: true })
  }
  const paste = (event) => {
    const pastedLinks = extractLinks(event.clipboardData.getData('text/plain'))
    if (!pastedLinks.length) return
    event.preventDefault()
    clearError()
    clearMedia()
    setAttachedLinks([...new Set([...links, ...pastedLinks])])
    setDraft(task)
  }
  const removeLink = (url) => {
    clearError()
    setAttachedLinks(links.filter(link => link !== url))
    setDraft(task)
    draftRef.current?.focus({ preventScroll: true })
  }
  const changeDraft = (text) => {
    setDraft(text)
    clearError()
    if ((file || pics.length) && extractLinks(text).length) clearMedia()
  }
  const submit = (event) => {
    if (links.length > MAX_IMPORT_LINKS) {
      setError(`一次最多解析 ${MAX_IMPORT_LINKS} 个链接，请移除多余链接`)
      return
    }
    const trigger = event?.currentTarget
    if (mode === 'images') onStart({ images: pics, task, trigger })
    else if (mode === 'file') onStart({ file, task, sampling: samplingSpec(sampling), trigger })
    else if (links.length) onStart({ links, task, sampling: samplingSpec(sampling), trigger })
    else {
      setError('请先粘贴教程链接，或用「＋」上传视频或图片')
      draftRef.current?.focus()
    }
  }

  return (
    <section className={compact ? 'chat-lobby__import' : 'magazine-hero'} aria-label={compact ? '新会话素材' : undefined}>
      {!compact ? <>
      {showDesktopDetails ? <><HomeMotifs active={active} /><HomePointerScan active={active} /></> : null}
      <div className="magazine-hero__brand" data-exit>
        <div className="magazine-hero__brand-layout">
          <div className="magazine-hero__imprint">
            <strong>{BRAND.product}</strong>
            <p>{WORKSPACE_CONTENT.evidence.map(line => <span key={line}>{line}</span>)}</p>
          </div>
          <div className="magazine-hero__lettering" aria-hidden="true"><Wordmark /></div>
        </div>
      </div>
      <div className="home-intro" data-exit>
        <div>
          <h1 className="magazine-hero__title">{WORKSPACE_CONTENT.title.map((line) => <span key={line}>{line}</span>)}</h1>
          <p className="magazine-hero__description">
            {WORKSPACE_CONTENT.description}
            <span className="magazine-hero__evidence-inline">{WORKSPACE_CONTENT.evidence.join('')}</span>
          </p>
        </div>
      </div>
      </> : null}
      <div className="import-entry">
        <div
          ref={slideRef}
          className={`import-slide home-composer__box${dragging ? ' is-dragging' : ''}${mode !== 'empty' ? ' has-file' : ''}`}
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false) }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); accept(event.dataTransfer.files) }}
        >
          <div className="home-composer__header" data-exit>
            <span className="home-composer__window-marks" aria-hidden="true"><i /><i /><i /></span>
            <span>导入素材</span>
          </div>
          <input ref={inputRef} type="file" accept="video/*,.mkv,.m4v,image/*" multiple hidden
            onChange={(event) => { accept(event.target.files); event.target.value = '' }} />
          <div className="import-slide__body home-composer__body">
            {links.length || file || pics.length ? (
              <ul className="home-composer__attachments" aria-label="已添加内容">
                {links.map((url, i) => {
                  const source = linkPlatform(url)
                  const label = source?.id ? `${source.name}链接` : '网页链接'
                  return (
                    <li key={url} className="home-composer__attachment" title={url} data-platform={source?.id || undefined}>
                      <IconLink size={15} />
                      <span>{links.length > 1 ? `${i + 1}. ` : ''}{label}</span>
                      <button type="button" aria-label={`移除${label}${links.length > 1 ? ` ${i + 1}` : ''}`} onClick={() => removeLink(url)}><IconClose size={14} /></button>
                    </li>
                  )
                })}
                {file || pics.length ? (
                  <li className="home-composer__attachment">
                    {file ? <IconFilm size={15} /> : <IconImage size={15} />}
                    <span>{file ? `${file.name} · ${fmtBytes(file.size)}` : `${pics.length} 张图片`}</span>
                    <button type="button" aria-label={file ? '移除视频' : '移除图片'} onClick={() => { clearMedia(); clearError(); draftRef.current?.focus() }}><IconClose size={14} /></button>
                  </li>
                ) : null}
              </ul>
            ) : null}
            <div className="home-composer__prompt">
              <span aria-hidden="true">›</span>
              <textarea ref={draftRef} id="import-question" className="import-control__link home-composer__input" rows={2}
                value={draft} aria-label="教程链接或问题" aria-describedby="import-link-hint" autoCapitalize="off"
                placeholder={mode !== 'empty' ? '写下你想问的问题' : '粘贴教程链接，或写下你的问题'}
                onChange={(event) => changeDraft(event.target.value)} onPaste={paste}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                    event.preventDefault()
                    submit(event)
                  }
                }} />
            </div>
            <small id="import-link-hint" aria-live="polite" hidden={!hint}>{hint}</small>
          </div>
          <div className="home-composer__toolbar" data-exit>
            <button type="button" className="home-composer__tool home-composer__upload" aria-label="上传文件" title="上传视频或图片" onClick={() => inputRef.current?.click()}>
              <IconPlus size={18} /><span>上传</span>
            </button>
            {mode !== 'images' ? (
              <button ref={samplingButtonRef} type="button" className="home-composer__tool import-entry__sampling"
                onClick={(event) => {
                  samplingOrigin.current = captureWindowOrigin(event.currentTarget)
                  setSamplingOpen(true)
                }} aria-haspopup="dialog" aria-expanded={samplingOpen} aria-controls="import-sampling-dialog">
                <IconSettings size={16} /> <span>解析设置 <span className="import-chip__value">{presetLabel(sampling)}{customized(sampling) ? ' · 自定义' : ''}</span></span>
              </button>
            ) : null}
            <button type="button" className="import-control__submit home-composer__send" data-idle={mode === 'empty' || undefined}
              aria-label={sendLabel} title={sendLabel} onClick={submit}>
              <span>{sendLabel}</span><IconArrowRight size={16} />
            </button>
          </div>
        </div>
        {samplingOpen ? (
          <dialog ref={samplingDialogRef} id="import-sampling-dialog" className="sampling-dialog" aria-labelledby="import-sampling-title"
            onCancel={(event) => { event.preventDefault(); closeSampling() }}
            onClick={(event) => { if (event.target === event.currentTarget) closeSampling() }}>
            <SamplingOptions value={sampling} onChange={setSampling} onClose={closeSampling} />
          </dialog>
        ) : null}
        {shownError ? (
          <p className="field-error" role="alert">
            {shownError}
            {/「账号」/.test(shownError) && onShowAccounts ? (
              <button type="button" className="field-error__action" onClick={(event) => onShowAccounts(/元宝|视频号/.test(shownError) ? 'yuanbao' : /小红书/.test(shownError) ? 'xiaohongshu' : 'bilibili', event.currentTarget)}>去扫码登录</button>
            ) : null}
          </p>
        ) : null}
        {!compact ? <div className="import-entry__footer" data-exit>
          <button type="button" className="import-entry__sample" aria-expanded={samples.length ? picking : undefined}
            onClick={(event) => (samples.length && onOpenSample ? setPicking((v) => !v) : onStart({ file: null, task, trigger: event.currentTarget }))}>
            先用示例视频体验 <i aria-hidden="true" /><IconArrowRight size={14} />
          </button>
          <a className="import-entry__ref" href="https://ynvan.com/?ref=zhenxun" target="_blank" rel="noopener noreferrer"
            title="「求原图」：免登录下载无水印视频、原图，转 GIF 和实况照片">只想下载视频、原图或做 GIF？去「求原图」↗</a>
        </div> : null}
        {!compact && picking && samples.length ? (
          <ul className="sample-list" aria-label="示例视频">
            {samples.map((s) => (
              <li key={s.id}>
                <button type="button" className="sample-card" onClick={() => onOpenSample(s.id)}>
                  {s.cover_index != null ? <img src={linkFrameUrl(s.id, s.cover_index)} alt="" loading="lazy" /> : <span className="sample-card__blank" />}
                  <span className="sample-card__body">
                    <span className="sample-card__title">{s.title}</span>
                    <span className="mono-sm muted">{platformName(s.platform)} · {fmtClock(s.duration || 0)} · 已分析好，直接提问</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  )
}
