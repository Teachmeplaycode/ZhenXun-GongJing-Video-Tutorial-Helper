import React, { useEffect, useRef, useState } from 'react'
import { IconArrowRight, IconClose, IconFilm, IconImage, IconLink, IconUpload, IconChevron } from '../components/Icons'
import { checkCompare, linkFrameUrl, looksLikeLink } from '../api/client'
import { extractLinks } from '../lib/links'
import { normalizeOcrMode } from '../lib/ocrMode'
import { fmtBytes, fmtClock } from '../lib/format'
import { linkPlatform, platformName } from '../lib/platforms'
import { BRAND, WORKSPACE_CONTENT } from '../config/workspace'
import Wordmark from '../components/Wordmark'
import HomepageMascot from '../components/HomepageMascot'
import SamplingOptions, { DEFAULT_SAMPLING, customized, presetLabel, samplingSpec } from '../components/SamplingOptions'

const SOURCES = '支持 B 站、视频号、抖音、小红书、YouTube 等平台的分享链接'
const DEMO_SOURCES = '支持 B 站、抖音、小红书、快手、视频号等平台的分享链接；视频号需先在「平台账号」绑定腾讯元宝'
const MAX_PICTURES = 60
const MAX_LINKS = 5 // several links at once: tutorials of the same task, compared (stages/CompareStage.jsx)
const SAMPLING_KEY = 'import.sampling'
const loadSampling = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(SAMPLING_KEY) || '{}')
    return { ...DEFAULT_SAMPLING, ...saved, ocr_mode: normalizeOcrMode(saved?.ocr_mode) }
  } catch {
    return DEFAULT_SAMPLING
  }
}

// Three ways in, each said plainly: one tutorial; one with a question that is asked as soon as it's read;
// several tutorials of the same task, compared step by step — checked first that they are the same task
// (backend modules/compare_check.py), since a table of two unrelated videos says nothing.
const USAGES = [
  { key: 'one', title: '看一个教程', note: '导入后随时提问、看步骤、做笔记' },
  { key: 'ask', title: '带着问题看', note: '先写问题，导入完直接回答并标出处' },
  { key: 'compare', title: '对比同类教程', note: '2–5 个讲同一件事的教程逐步对照' },
]
const LABELS = '甲乙丙丁戊'

// slideRef: the glass slide; the sculpture refracts through it and the upload screen grows out of it.
// externalError: a failure reported by App after the import screen was left (e.g. link resolution).
export default function ImportPanel({ showMascot = false, active = true, onStart, slideRef, externalError = '', onClearError, onShowAccounts, publicDemo = false, samples = [], onOpenSample = null }) {
  const [picking, setPicking] = useState(false) // the list of finished samples, open
  const [entry, setEntry] = useState('link')
  const [file, setFile] = useState(null)
  const [link, setLink] = useState('')
  const [task, setTask] = useState('')
  const [usage, setUsage] = useState('one') // USAGES
  const [check, setCheck] = useState(null) // checkCompare() answer for the links pasted to compare
  const [checking, setChecking] = useState(false)
  const [override, setOverride] = useState(false) // compare anyway, though they aren't the same task
  const [sampling, setSamplingState] = useState(loadSampling) // preset + overrides, remembered for next time
  const [panel, setPanel] = useState(null) // the one open option under the slide: 'task' | 'sampling'
  const setSampling = (next) => {
    setSamplingState(next)
    try {
      localStorage.setItem(SAMPLING_KEY, JSON.stringify(next))
    } catch {
      // private mode: the choice holds for this import
    }
  }
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef(null)
  const linkRef = useRef(null)
  const questionRef = useRef(null)
  const taskButtonRef = useRef(null)
  const samplingButtonRef = useRef(null)

  useEffect(() => {
    if (panel === 'task') questionRef.current?.focus({ preventScroll: true })
  }, [panel])

  const [pics, setPics] = useState([]) // pictures picked or dropped: analysed as a picture set, not a video
  const isImage = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif)$/i.test(f.name)
  const accept = (picked) => {
    const files = [...(picked || [])]
    if (!files.length) return
    if (files.some(isImage) && !files.every(isImage)) {
      setError('视频和图片请分开导入，一次选择一个视频或一组图片')
      return
    }
    if (files.every(isImage)) {
      if (files.length > MAX_PICTURES) {
        setError(`一次最多 ${MAX_PICTURES} 张图片`)
        return
      }
      setError('')
      onClearError?.()
      setLink('')
      setFile(null)
      setPics(files)
      setEntry('upload')
      return
    }
    if (files.length > 1) {
      setError('一次只能导入一个视频，请重新选择')
      return
    }
    const nextFile = files[0]
    if (!nextFile.type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|m4v)$/i.test(nextFile.name)) {
      setError('请选择 MP4、MOV、WEBM 等视频文件，或者几张图片')
      return
    }
    setPics([])
    setError('')
    onClearError?.()
    setLink('')
    setFile(nextFile)
    setEntry('upload')
  }

  // Typing a link by hand passes through "h", "ht", "http…": not links yet, but not mistakes either.
  // The warning waits until the typing pauses.
  const [typing, setTyping] = useState(false)
  useEffect(() => {
    if (!typing) return undefined
    const t = setTimeout(() => setTyping(false), 700)
    return () => clearTimeout(t)
  }, [link, typing])
  const isLink = entry === 'link' && looksLikeLink(link)
  const links = entry === 'link' ? extractLinks(link) : []
  const linksKey = links.join('\n')
  useEffect(() => { setCheck(null); setOverride(false) }, [linksKey])
  useEffect(() => { // compare: titles and the same-task check, once the pasting pauses
    if (usage !== 'compare' || links.length < 2 || links.length > MAX_LINKS) return undefined
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setChecking(true)
      checkCompare(links, { signal: ctrl.signal }).then(setCheck).catch(() => {}).finally(() => setChecking(false))
    }, 800)
    return () => { clearTimeout(t); ctrl.abort(); setChecking(false) }
  }, [usage, linksKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (usage === 'ask') setPanel('task') }, [usage])
  const pickUsage = (key) => {
    setUsage(key)
    setError('')
    onClearError?.()
    if (key === 'compare') setEntry('link')
    if (key !== 'ask' && panel === 'task') setPanel(null)
  }
  const mode = entry === 'upload' ? (pics.length ? 'images' : file ? 'file' : 'empty') : links.length > 1 ? 'links' : isLink ? 'link' : 'empty'
  const source = mode === 'link' ? linkPlatform(link) : null
  const hint = mode === 'links'
    ? (links.length > MAX_LINKS ? `识别到 ${links.length} 个链接，一次最多对照 ${MAX_LINKS} 个` : `识别到 ${links.length} 个链接 · 分别解析，再把同一个操作对成一行`)
    : mode === 'link'
      ? `${source?.name || '链接'} · 已识别，导入后即可提问；贴多个讲同一操作的教程链接可以对照`
      : link.trim() && !typing ? '没有识别到链接，请粘贴完整的分享链接或分享文案' : publicDemo ? DEMO_SOURCES : SOURCES
  const submit = () => {
    if (usage === 'ask' && !task.trim()) {
      setError('先写下你想问的问题，导入完会自动回答')
      setPanel('task')
      return
    }
    if (usage === 'compare') {
      if (links.length < 2) {
        setError('对比要贴至少两个讲同一件事的教程链接，每行一个')
        linkRef.current?.focus()
        return
      }
      if (check?.same === false && !override) {
        setError('这几个视频讲的不是同一个任务，确定要对比请点「仍然对比」')
        return
      }
    }
    const autoAsk = usage === 'ask' ? { autoAsk: true } : {}
    if (mode === 'images') onStart({ images: pics, task, ...autoAsk })
    else if (mode === 'file') onStart({ file, task, sampling: samplingSpec(sampling), ...autoAsk })
    else if (mode === 'link') onStart({ link: link.trim(), task, sampling: samplingSpec(sampling), ...autoAsk })
    else if (mode === 'links') {
      if (links.length > MAX_LINKS) setError(`一次最多对照 ${MAX_LINKS} 个教程，请删掉几个链接`)
      else onStart({ links, sampling: samplingSpec(sampling), topic: check?.same === true ? check.topic : '' })
    }
    else if (entry === 'upload') inputRef.current?.click()
    else {
      setError('请先粘贴视频或图文的分享链接')
      linkRef.current?.focus()
    }
  }
  const shownError = error || externalError
  const open = (panel) => setPanel((p) => (p === panel ? null : panel))
  const closeQuestion = () => {
    setPanel(null)
    taskButtonRef.current?.focus({ preventScroll: true })
  }

  return (
    <section className="magazine-hero" onKeyDown={(event) => {
      if (event.key === 'Escape' && panel) {
        const control = event.currentTarget.querySelector(`[aria-controls="import-${panel === 'task' ? 'task' : 'sampling'}"]`)
        setPanel(null)
        control?.focus({ preventScroll: true })
      }
    }}>
      <div className="home-intro" data-exit>
        <p className="magazine-hero__gloss"><span>{BRAND.gloss}</span><span className="magazine-hero__tag">{BRAND.tag}</span></p>
        <div className="magazine-hero__brand" aria-hidden="true"><Wordmark /></div>
        <h1 className="magazine-hero__title">{WORKSPACE_CONTENT.title.map((line) => <span key={line}>{line}</span>)}</h1>
        <p className="magazine-hero__description">{WORKSPACE_CONTENT.description}</p>
      </div>
      {showMascot ? <HomepageMascot placement="hero" active={active} state={shownError ? 'think' : mode !== 'empty' || dragging ? 'focus' : 'idle'} /> : null}
      <div className="import-entry">
        <div
          ref={slideRef}
          className={`import-slide ${dragging ? 'is-dragging' : ''} ${mode !== 'empty' ? 'has-file' : ''}`}
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false) }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); accept(event.dataTransfer.files) }}
        >
          <div className="import-usage" role="radiogroup" aria-label="怎么用" data-exit>
            {USAGES.map((u) => (
              <button key={u.key} type="button" role="radio" aria-checked={usage === u.key} className="import-usage__option"
                onClick={() => pickUsage(u.key)}>
                <strong>{u.title}</strong><span>{u.note}</span>
              </button>
            ))}
          </div>
          <div className="import-tabs" role="tablist" aria-label="导入方式" data-exit hidden={usage === 'compare'}>
            <button type="button" id="import-tab-link" role="tab" aria-selected={entry === 'link'} aria-controls="import-source" tabIndex={entry === 'link' ? 0 : -1}
              onClick={() => { setEntry('link'); setError(''); onClearError?.() }}
              onKeyDown={(e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setEntry('upload'); document.getElementById('import-tab-upload')?.focus() } }}>
              <IconLink size={16} /> 粘贴链接
            </button>
            <button type="button" id="import-tab-upload" role="tab" aria-selected={entry === 'upload'} aria-controls="import-source" tabIndex={entry === 'upload' ? 0 : -1}
              onClick={() => { setEntry('upload'); setError(''); onClearError?.() }}
              onKeyDown={(e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setEntry('link'); document.getElementById('import-tab-link')?.focus() } }}>
              <IconUpload size={16} /> 上传文件
            </button>
            <span className="import-tabs__note">视频 / 图片 / 图文笔记</span>
          </div>
          <input ref={inputRef} type="file" accept="video/*,.mkv,.m4v,image/*" multiple hidden onChange={(event) => { accept(event.target.files); event.target.value = '' }} />
          <div id="import-source" role="tabpanel" aria-labelledby={`import-tab-${entry}`} className={`import-slide__body${entry === 'upload' && mode === 'empty' ? ' import-slide__body--upload' : ''}`}>
            {mode === 'images' ? (
              <>
                <button type="button" className="import-control__file" onClick={() => inputRef.current?.click()} aria-label={`更换图片：${pics.length} 张`}>
                  <IconImage size={22} />
                  <span><strong>{pics.length === 1 ? pics[0].name : `${pics.length} 张图片`}</strong><small>{`${fmtBytes(pics.reduce((n, f) => n + f.size, 0))} · 点击更换`}</small></span>
                </button>
                <button type="button" className="import-control__clear" onClick={() => setPics([])} aria-label="移除图片"><IconClose size={14} /></button>
              </>
            ) : mode === 'file' ? (
              <>
                <button type="button" className="import-control__file" onClick={() => inputRef.current?.click()} aria-label={`更换视频：${file.name}`}>
                  <IconFilm size={22} />
                  <span><strong>{file.name}</strong><small>{`${fmtBytes(file.size)} · 点击更换`}</small></span>
                </button>
                <button type="button" className="import-control__clear" onClick={() => setFile(null)} aria-label="移除文件"><IconClose size={14} /></button>
              </>
            ) : entry === 'upload' ? (
              <button type="button" className="import-dropzone" onClick={() => inputRef.current?.click()}>
                <span className="import-dropzone__icon"><IconUpload size={24} /></span>
                <strong>{dragging ? '松开即可添加文件' : '点击选择，或把文件拖到这里'}</strong>
                <span>一个视频，或最多 60 张图片</span>
                <small>MP4、MOV、WEBM · JPG、PNG、WEBP 等</small>
              </button>
            ) : (
              <div className="import-control__field">
                <span>
                  <span className="import-control__address">
                    <IconLink size={18} />
                    {usage === 'compare' ? (
                      <textarea
                        ref={linkRef} rows={3} autoCapitalize="off" spellCheck={false}
                        className="import-control__link import-control__links"
                        value={link}
                        placeholder={'每行一个链接，贴 2–5 个讲同一件事的教程\n例如几个都在讲 Blender 甜甜圈建模'}
                        aria-label="要对比的教程链接"
                        aria-describedby="import-link-hint"
                        onChange={(event) => { setLink(event.target.value); setTyping(true); setError(''); onClearError?.() }}
                      />
                    ) : (
                      <input
                        type="url" inputMode="url" autoComplete="url" autoCapitalize="off" spellCheck={false}
                        ref={linkRef}
                        className="import-control__link"
                        value={link}
                        placeholder={usage === 'ask' ? '粘贴要看的教程链接' : '粘贴视频或图文链接'}
                        aria-label="内容链接"
                        aria-describedby="import-link-hint" aria-invalid={Boolean(link.trim() && !isLink && !typing) || links.length > MAX_LINKS}
                        onChange={(event) => { setLink(event.target.value); setTyping(true); setError(''); onClearError?.() }}
                        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && (mode === 'link' || mode === 'links')) { event.preventDefault(); submit() } }}
                      />
                    )}
                  </span>
                  <small id="import-link-hint" className={(link.trim() && !typing && mode !== 'link' && mode !== 'links') || links.length > MAX_LINKS ? 'is-warn' : ''}>
                    {usage === 'compare' && links.length < 2 ? `已识别 ${links.length} 个链接 · 对比至少要两个` : usage === 'one' && mode === 'links' ? `${hint}；想先确认是不是讲同一件事，可以切到「对比同类教程」` : hint}
                  </small>
                  {usage === 'compare' && links.length >= 2 && links.length <= MAX_LINKS ? (
                    <div className="compare-check" aria-live="polite">
                      {checking && !check ? <p className="caption muted">正在读取每个链接的标题，判断是不是讲同一件事…</p> : null}
                      {check ? (
                        <>
                          <ol>
                            {check.items.map((item, i) => (
                              <li key={item.url} data-ok={item.ok || undefined}>
                                <span className="compare-check__label mono-sm">{LABELS[i]}</span>
                                <span>{item.ok ? item.title : `没解析出来：${item.error}`}{item.about ? <small className="muted"> · {item.about}</small> : null}</span>
                              </li>
                            ))}
                          </ol>
                          <p className="compare-check__verdict" data-same={check.same === true ? 'yes' : check.same === false ? 'no' : 'unsure'}>{check.message}</p>
                          {check.same === false ? (
                            <div className="compare-check__actions">
                              <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setOverride(true); setError('') }} aria-pressed={override}>{override ? '已确认仍然对比' : '仍然对比'}</button>
                              <button type="button" className="btn btn--ghost btn--sm" onClick={() => linkRef.current?.focus()}>改链接</button>
                            </div>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </span>
              </div>
            )}
          </div>
          <div className="import-slide__bar" data-exit>
            <button ref={taskButtonRef} type="button" className="import-chip" data-on={panel === 'task' || task ? true : undefined}
              onClick={() => open('task')} aria-expanded={panel === 'task'} aria-controls="import-task">
              <span aria-hidden="true">{task ? '✓' : '+'}</span> {task ? '已添加问题' : '添加问题'}<span className="import-chip__optional">（可选）</span>
            </button>
            <span className="import-slide__gap" />
            {mode !== 'images' ? (
              <button ref={samplingButtonRef} type="button" className="import-chip import-entry__sampling" data-on={panel === 'sampling' || undefined}
                onClick={() => open('sampling')} aria-expanded={panel === 'sampling'} aria-controls="import-sampling">
                解析设置 <span className="import-chip__value">{presetLabel(sampling)}{customized(sampling) ? ' · 自定义' : ''}</span><IconChevron size={12} />
              </button>
            ) : <span className="import-slide__drop">图片无需额外设置</span>}
          </div>
          <div className="import-disclosure" data-open={panel === 'task' || undefined}
            aria-hidden={panel !== 'task'} inert={panel === 'task' ? undefined : ''}>
            <div className="import-disclosure__clip">
              <div id="import-task" className="import-options import-question" data-exit>
                <label htmlFor="import-question">你想了解什么？</label>
                <textarea ref={questionRef} rows={3} id="import-question" className="field__input import-options__task" value={task} placeholder="例如：列出操作步骤，或者我做到哪一步卡住了" aria-describedby="import-question-hint"
                  onChange={(event) => setTask(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); closeQuestion() } }} />
                <div className="import-question__footer">
                  <small id="import-question-hint">{usage === 'ask' ? '导入完成后自动发出这个问题，回答里会标出视频里的出处。' : '导入后会填入对话框，可修改后发送。'}</small>
                  <button type="button" className="import-settings__done" onClick={closeQuestion}>完成</button>
                </div>
                <div className="import-options__presets">
                  {WORKSPACE_CONTENT.capabilities.map((item) => <button type="button" key={item.mark} onClick={() => setTask(item.task)}>{item.title}</button>)}
                  {task ? <button type="button" onClick={() => setTask('')}>清空问题</button> : null}
                </div>
              </div>
            </div>
          </div>
          {mode !== 'images' ? (
            <div className="import-disclosure" data-open={panel === 'sampling' || undefined}
              aria-hidden={panel !== 'sampling'} inert={panel === 'sampling' ? undefined : ''}>
              <div className="import-disclosure__clip">
                <SamplingOptions value={sampling} onChange={setSampling} onClose={() => { setPanel(null); samplingButtonRef.current?.focus({ preventScroll: true }) }} />
              </div>
            </div>
          ) : null}
          <div className="import-actions" data-exit>
            <span>{usage === 'ask' && task.trim() && mode !== 'empty' ? '导入完自动提问' : mode === 'images' ? `已选择 ${pics.length} 张图片` : mode === 'file' ? '视频已就绪' : mode === 'link' ? '链接已就绪，支持回车导入' : mode === 'links' ? `${links.length} 个教程，导入后自动对照` : '卡住了就发截图问'}</span>
            <button type="button" className="import-control__submit" data-idle={mode === 'empty' || undefined} onClick={submit}>
              {mode === 'images' ? '读取图片' : mode === 'link' ? '解析链接' : mode === 'links' ? `对照 ${links.length} 个教程` : entry === 'upload' && mode === 'empty' ? '选择文件' : '开始解析'} <IconArrowRight size={16} />
            </button>
          </div>
        </div>
        {shownError ? (
          <p className="field-error" role="alert">
            {shownError}
            {/「账号」/.test(shownError) && onShowAccounts ? (
              <button type="button" className="field-error__action" onClick={() => onShowAccounts(/元宝|视频号/.test(shownError) ? 'yuanbao' : /小红书/.test(shownError) ? 'xiaohongshu' : 'bilibili')}>去扫码登录</button>
            ) : null}
          </p>
        ) : null}
        <div className="import-entry__footer" data-exit>
          <button type="button" className="import-entry__sample" aria-expanded={samples.length ? picking : undefined}
            onClick={() => (samples.length && onOpenSample ? setPicking((v) => !v) : onStart({ file: null, task }))}>
            先用示例视频体验 <i aria-hidden="true" /><IconArrowRight size={14} />
          </button>
          <a className="import-entry__ref" href="https://ynvan.com/?ref=zhenxun" target="_blank" rel="noopener noreferrer"
            title="「求原图」：免登录下载无水印视频、原图，转 GIF 和实况照片">只想下载视频、原图或做 GIF？去「求原图」↗</a>
        </div>
        {picking && samples.length ? (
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
