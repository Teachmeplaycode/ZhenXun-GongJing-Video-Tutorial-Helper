import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { captureWindowOrigin, useWindowMotion } from '../lib/window-motion'
import { THEME_LABEL } from '../lib/theme'
import { getSettings, probeModel, saveSettings } from '../api/client'
import { AccountsList } from './AccountsDrawer'
import SettingsAsciiBackground from './SettingsAsciiBackground'
import SettingsProvider, { modelService, OLLAMA_PROFILE } from './SettingsProvider'
import FeatureRoutingCard from './FeatureRoutingCard'
import { IconBook, IconCheck, IconClose, IconDownload, IconGlobe, IconRefresh, IconSparkle, IconTerminal, IconTheme, IconUser } from './Icons'

const StudyQuizSettingsPanel = lazy(() => import('./StudyQuizSettingsPanel'))
const EnvironmentModelsPanel = lazy(() => import('./EnvironmentModelsPanel'))

const SOURCE_LABEL = { local: '设置面板', environment: '环境变量', env: 'backend/.env', accounts: '扫码登录', overlay: '本次请求' }
const CHECK_LABELS = { connection: '连接', stream: '流式回复', usage: '用量', vision: '看图', tools: '工具调用', reasoning: '推理字段' }
const SEARCH_LABELS = { deepseek: 'DeepSeek', searxng: 'SearXNG', tavily: 'Tavily', ddgs: 'ddgs' }
const ASR_FIELDS = {
  QWEN_LOCAL_RUNTIME: 'qwen-local',
  QWEN_LOCAL_MODEL: 'qwen-local',
  QWEN_LOCAL_ALIGNER: 'qwen-local',
  QWEN_ASR_MODEL: 'qwen-cloud',
  QWEN_ASR_API_KEY: 'qwen-cloud',
  DASHSCOPE_API_KEY: 'paraformer',
  GROQ_ASR_MODEL: 'groq',
  GROQ_ASR_API_KEY: 'groq',
}
const MODEL_SECTIONS = [
  { id: 'text', label: '文本模型' },
  { id: 'vision', label: '视觉模型' },
  { id: 'asr', label: '语音转写' },
  { id: 'routing', label: '功能分流' },
]
const TABS = [
  { id: 'model', label: '模型与 API', icon: IconGlobe },
  { id: 'quiz', label: '出题与练习', icon: IconSparkle, note: '配置默认题量、题型偏好与学习工作台模型。' },
  { id: 'env', label: '环境与模型', icon: IconDownload, note: '一键下载本机 Ollama 模型，检测并安装运行环境。' },
  { id: 'accounts', label: '平台账号', icon: IconUser, note: '登录后能解析视频号等链接，读到更多评论。' },
  { id: 'runtime', label: '本地运行', icon: IconTerminal, note: '本机推理和浏览器的运行参数。' },
]

function isAsrField({ name }) {
  return name === 'ASR_BACKEND' || Object.hasOwn(ASR_FIELDS, name)
}

function FieldRow({ field, value, formValue, secretInput, cleared, onField, onSecret, onClearSecret,
  disabled, inputDisabled, placeholder, models, changedOrigin, action, compact, showHint }) {
  const isSecret = field.type === 'secret'
  const source = value?.source
  const overridden = value?.overridden_by_env
  const configured = isSecret ? (value?.configured && !cleared && !changedOrigin) : Boolean(formValue)
  const hint = changedOrigin
    ? '服务地址已更换，请使用这个服务的密钥。'
    : value?.redacted ? '当前地址已隐藏，留空保留。' : compact && isSecret && !showHint ? '' : field.hint
  const fieldId = `set-${field.name}`
  const inputProps = { id: fieldId, disabled: disabled || inputDisabled, 'aria-describedby': hint ? `${fieldId}-hint` : undefined }
  return (
    <li className={`settings-field${compact ? ' settings-field--compact' : ''}`}>
      <div className="settings-field__head">
        <label className="settings-field__label" htmlFor={fieldId}>{field.label}</label>
        {compact ? null : <span className="settings-field__code">{field.name}</span>}
      </div>
      <div className="settings-field__value">
        {isSecret ? (
          <div className="settings-field__control">
            <input {...inputProps} type="password" value={secretInput}
              onChange={(e) => onSecret(field.name, e.target.value)}
              placeholder={placeholder || (cleared ? '将清除' : configured ? '已配置（留空保留）' : '未配置')}
              autoComplete="off" spellCheck={false} />
            {!disabled && (value?.local_configured || source === 'local' || cleared) ? (
              <button type="button" className="account-card__link" onClick={() => onClearSecret(field.name)}>
                {cleared ? '撤销清除' : '清除本地值'}
              </button>
            ) : null}
          </div>
        ) : field.type === 'select' ? (
          <select {...inputProps} value={formValue || field.default || field.options[0]?.value || ''}
            onChange={(e) => onField(field.name, e.target.value)}>
            {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        ) : (
          <div className={`settings-field__control${action ? ' settings-field__control--action' : ''}`}>
            <input {...inputProps} type={field.type === 'number' ? 'number' : 'text'} min={field.min} max={field.max}
              step={field.step} value={formValue} list={models?.length ? `choices-${field.name}` : undefined}
              onChange={(e) => onField(field.name, e.target.value)}
              autoComplete="off" spellCheck={false} placeholder={placeholder} />
            {models?.length ? <datalist id={`choices-${field.name}`}>{models.map((item) => <option key={item} value={item} />)}</datalist> : null}
            {action}
          </div>
        )}
        {hint ? <p id={`${fieldId}-hint`} className="settings-field__hint">{hint}</p> : null}
        {overridden || (!compact && configured && source) ? (
          <p className="settings-field__source">
            {overridden ? '当前由环境变量覆盖' : `来自 ${SOURCE_LABEL[source] || source}`}
          </p>
        ) : null}
      </div>
    </li>
  )
}

function ProbeResults({ diagnostics, title }) {
  if (!diagnostics?.checks) return null
  return (
    <ul className="settings-probe-results" aria-label={title + '测试结果'} aria-live="polite">
      {Object.entries(diagnostics.checks).filter(([name]) => CHECK_LABELS[name]).map(([name, result]) => {
        const ResultIcon = result.ok ? IconCheck : IconClose
        const connectionOk = name === 'connection' && result.ok
        return (
          <li key={name} data-passed={Boolean(result.ok)}>
            <ResultIcon size={14} />
            <span>{connectionOk ? '连接正常' : `${CHECK_LABELS[name]} · ${result.ok ? '通过' : '未通过'}`}</span>
            {!connectionOk && result.message && result.message !== '通过' ? <small>{result.message}</small> : null}
          </li>
        )
      })}
    </ul>
  )
}

function ModelChoices({ models, model, disabled, onChoose }) {
  if (!models?.length) return null
  const id = model?.trim()
  const choices = models.includes(id) ? [id, ...models.filter((name) => name !== id)] : models
  return (
    <div className="settings-models">
      <p>可选模型</p>
      <div className="settings-models__choices" role="group" aria-label="可选模型">
        {choices.slice(0, 6).map((name) => (
          <button key={name} type="button" disabled={disabled} aria-pressed={name === id} onClick={() => onChoose(name)}>
            <span>{name}</span>
            {name === id ? <IconCheck size={15} /> : null}
          </button>
        ))}
      </div>
      {choices.length > 6 ? <p className="settings-models__hint">在模型名中输入可查找其余 {choices.length - 6} 个模型。</p> : null}
    </div>
  )
}

export default function SettingsPage({
  tab, onTabChange, accountFocus, entranceOrigin, onClose, publicDemo, onModelChange,
  themeChoice = 'system', onCycleTheme, onOpenDocs,
}) {
  const dialogRef = useRef(null)
  const closeButtonRef = useRef(null)
  const bodyRef = useRef(null)
  const quizPanelRef = useRef(null)
  const startedOnBackdrop = useRef(false)
  const closing = useRef(false)
  const close = () => {
    if (closing.current) return
    closing.current = true
    onClose()
  }
  // The native dialog must be open before the entrance animation measures the panel.
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    dialog.showModal()
    closeButtonRef.current.focus({ preventScroll: true })
    return () => dialog.close()
  }, [])
  const frame = useWindowMotion(entranceOrigin)
  useLayoutEffect(() => {
    bodyRef.current.scrollTop = 0
    setError('')
    setSaved(false)
  }, [tab])
  const [groups, setGroups] = useState([])
  const [values, setValues] = useState({})
  const [readonly, setReadonly] = useState(false)
  const [form, setForm] = useState({})
  const [secrets, setSecrets] = useState({})
  const [clearSecrets, setClearSecrets] = useState({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [diagnostics, setDiagnostics] = useState({})
  const [searchProviders, setSearchProviders] = useState([])
  const [probing, setProbing] = useState('')
  const probeRequest = useRef(null)

  const alive = useRef(true)
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; probeRequest.current?.abort() }
  }, [])
  const apply = useCallback((data) => {
    if (data.groups) setGroups(data.groups)
    setValues(data.values || {})
    setSearchProviders(data.search_providers || [])
    const initial = {}
    for (const [name, meta] of Object.entries(data.values || {})) if ('value' in meta) initial[name] = meta.value ?? ''
    setForm(initial)
    setSecrets({}); setClearSecrets({}); setDiagnostics({})
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    setLoading(true); setError('')
    getSettings(abort.signal).then((data) => {
      if (abort.signal.aborted) return
      apply(data); setReadonly(Boolean(data.readonly)); setLoading(false)
    }).catch((err) => {
      if (!abort.signal.aborted) { setError(err.message); setLoading(false) }
    })
    return () => abort.abort()
  }, [apply, retry])

  const modelFields = groups.find((group) => group.id === 'model')?.fields || []
  const routingGroup = groups.find((group) => group.id === 'routing')
  const visionModeField = modelFields.find((field) => field.name === 'VISION_MODE')
  const visionMode = form.VISION_MODE || visionModeField?.default || 'same'
  const asrFields = modelFields.filter(isAsrField)
  const searchFields = modelFields.filter((field) => !/^(LLM|VISION)_/.test(field.name) && !field.internal && !isAsrField(field))
  const clearProbe = () => { setDiagnostics({}); setSaved(false) }
  const updateConnection = (prefix, updates) => {
    const next = { ...form, ...updates }
    if (modelService(prefix, form, modelFields, values).origin !== modelService(prefix, next, modelFields, values).origin) {
      setSecrets((old) => ({ ...old, [`${prefix}_API_KEY`]: '', [`${prefix}_EXTRA_HEADERS`]: '' }))
    }
    setForm(next)
    clearProbe()
  }
  const onBatchFields = (patch) => {
    setForm((old) => ({ ...old, ...patch }))
    clearProbe()
  }
  const onField = (name, value) => {
    if (/^(LLM|VISION)_(PROVIDER|PRESET|BASE_URL)$/.test(name)) {
      updateConnection(name.split('_')[0], { [name]: value })
      return
    }
    setForm((old) => ({ ...old, [name]: value }))
    const modelRole = { LLM_MODEL: 'text', VISION_MODEL: 'vision' }[name]
    if (modelRole) {
      // A model name invalidates connection/capability results. The service's list is still current.
      setDiagnostics((old) => ({ ...old, [modelRole]: { models: old[modelRole]?.models } }))
      setSaved(false)
    } else {
      clearProbe()
    }
  }
  const chooseProvider = (prefix, service, id) => {
    const native = id === 'ollama'
    const profile = native ? OLLAMA_PROFILE : service.preset?.presets?.[id]
    updateConnection(prefix, {
      ...(service.provider ? { [service.provider.name]: native ? 'ollama' : 'openai' } : {}),
      ...(!native && service.preset ? { [service.preset.name]: id } : {}),
      [`${prefix}_BASE_URL`]: profile?.url || '',
      [`${prefix}_MODEL`]: profile?.model || '',
    })
  }
  const onSecret = (name, value) => {
    setSecrets((old) => ({ ...old, [name]: value }))
    setClearSecrets((old) => ({ ...old, [name]: false }))
    clearProbe()
  }
  const onClearSecret = (name) => {
    setSecrets((old) => ({ ...old, [name]: '' }))
    setClearSecrets((old) => ({ ...old, [name]: !old[name] }))
    clearProbe()
  }

  const fieldApplies = ({ name }) => {
    if (name.startsWith('VISION_') && name !== 'VISION_MODE') return visionMode === 'separate'
    return !ASR_FIELDS[name] || ASR_FIELDS[name] === form.ASR_BACKEND
  }
  const edits = (includes = () => true) => {
    const result = { values: {}, clear: [] }
    for (const group of groups) for (const field of group.fields) {
      const name = field.name
      if (!fieldApplies(field) || !includes(name)) continue
      if (field.type === 'secret') {
        if (secrets[name]) result.values[name] = secrets[name]
        else if (clearSecrets[name]) result.clear.push(name)
      } else if (!field.internal && (form[name] ?? '') !== (values[name]?.value || '')) {
        result.values[name] = form[name] ?? ''
      }
    }
    return result
  }

  const runProbe = async (role, action) => {
    const controller = new AbortController()
    probeRequest.current = controller
    setProbing(role + action)
    setError('')
    try {
      const usesText = role === 'text' || form.VISION_REUSE_KEY === 'on'
      const scope = (name) => name === 'VISION_MODE' || (usesText && name.startsWith('LLM_'))
        || (role === 'vision' && name.startsWith('VISION_'))
      const data = await probeModel(action, role, edits(scope), controller.signal)
      const result = action === 'models' ? { models: data.models, modelListMessage: data.message } : data
      if (alive.current) setDiagnostics((old) => ({ ...old, [role]: { ...old[role], ...result } }))
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setError(err.message)
    } finally {
      if (alive.current) setProbing('')
    }
  }

  const save = async () => {
    setBusy(true); setError(''); setSaved(false)
    try {
      if (tab === 'quiz') {
        await quizPanelRef.current?.save()
        if (alive.current) setSaved(true)
        return
      }
      const { values: changed, clear } = edits()
      for (const [role, prefix] of [['text', 'LLM'], ['vision', 'VISION']]) {
        if (diagnostics[role]?.capabilities) changed[`${prefix}_CAPABILITIES`] = diagnostics[role].capabilities
      }
      const data = await saveSettings(changed, clear)
      if (!alive.current) return
      if (tab === 'model' && !publicDemo && (changed.ROUTE_QUIZ === 'cloud' || changed.ROUTE_QUIZ === 'local')) {
        const provider = changed.ROUTE_QUIZ === 'local' ? 'ollama' : 'api'
        fetch('/api/study/recall/api/ai/settings')
          .then((res) => (res.ok ? res.json() : null))
          .then((current) => {
            if (!current) return null
            return fetch('/api/study/recall/api/ai/settings', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...current,
                generator: provider,
                codeReviewer: provider,
                assistProvider: provider,
              }),
            })
          })
          .catch(() => {})
      }
      apply(data)
      onModelChange?.(data.vision !== false)
      setSaved(true)
    } catch (err) {
      if (alive.current) setError(err.message)
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const disabled = readonly || busy || loading || Boolean(probing)
  const activeGroup = groups.find((g) => g.id === tab)
  const visibleSections = MODEL_SECTIONS.filter(({ id }) => (
    (id !== 'asr' || asrFields.length)
    && (id !== 'routing' || Boolean(routingGroup?.fields?.length))
  ))

  const jumpToModelSection = (id) => {
    const section = bodyRef.current.querySelector(`#settings-role-${id}`)
    section?.scrollIntoView({ block: 'start' })
    section?.focus({ preventScroll: true })
  }

  const drawField = (field, options) => field ? (
    <FieldRow key={field.name} field={field} value={values[field.name]} formValue={form[field.name] ?? ''}
      secretInput={secrets[field.name] || ''} cleared={Boolean(clearSecrets[field.name])}
      onField={onField} onSecret={onSecret} onClearSecret={onClearSecret} disabled={disabled} {...options} />
  ) : null
  const modelSection = (prefix, role, title) => {
    const fields = modelFields.filter((f) => f.name.startsWith(prefix + '_') && !f.internal && f.name !== 'VISION_MODE')
    if (!fields.length) return null
    const isVision = role === 'vision'
    const hasConnection = !isVision || visionMode === 'separate'
    const service = modelService(prefix, form, fields, values)
    const savedService = modelService(prefix, Object.fromEntries(fields.map((field) => [field.name, values[field.name]?.value])), fields, values)
    const changedOrigin = service.origin !== savedService.origin
    const field = (suffix) => fields.find((item) => item.name === `${prefix}_${suffix}`)
    const advanced = fields.filter((item) => !['PRESET', 'BASE_URL', 'MODEL', 'API_KEY', 'REUSE_KEY'].includes(item.name.slice(prefix.length + 1)))
    const result = diagnostics[role]
    const native = service.id === 'ollama'
    return (
      <section id={`settings-role-${role}`} className="settings-model" aria-label={title} tabIndex={-1}>
        <h3 className="settings-model__title">{title}</h3>
        <div className="settings-model__card">
          <ul className="settings-fields settings-fields--rows">
            {isVision ? drawField(visionModeField, { compact: true }) : null}
            {hasConnection ? (
              <>
                <SettingsProvider service={service} title={title} disabled={disabled} onChoose={(id) => chooseProvider(prefix, service, id)} />
                {drawField(field('BASE_URL'), { compact: true, placeholder: service.profile?.url || 'https://…/v1' })}
                {drawField(field('API_KEY'), { compact: true, inputDisabled: native,
                  changedOrigin: !native && changedOrigin && Boolean(values[field('API_KEY')?.name]?.configured),
                  placeholder: native ? '本机 Ollama 无需 API Key' : undefined })}
                {drawField(field('REUSE_KEY'), { compact: true, disabled: disabled || native })}
                {drawField(field('MODEL'), {
                  compact: true,
                  placeholder: service.profile?.model || '输入模型名',
                  models: result?.models,
                  action: service.preset ? (
                    <button type="button" className="settings-control-button" disabled={disabled} onClick={() => runProbe(role, 'models')}>
                      <IconRefresh size={14} />
                      读取模型列表
                    </button>
                  ) : null,
                })}
              </>
            ) : null}
          </ul>
          {hasConnection ? <ModelChoices models={result?.models} model={form[field('MODEL')?.name]} disabled={disabled}
            onChoose={(name) => onField(`${prefix}_MODEL`, name)} /> : null}
          {hasConnection && service.preset ? (
            <div className="settings-model__verification">
              <div className="settings-model__controls">
                <button type="button" className="settings-control-button" disabled={disabled} onClick={() => runProbe(role, 'test')}>
                  测试连接
                </button>
                {probing.startsWith(role) ? <p role="status">正在请求模型服务…</p>
                  : result?.modelListMessage ? <p role="status">{result.modelListMessage}</p>
                  : result?.models?.length ? <p role="status">已读取 {result.models.length} 个模型</p>
                  : !result?.checks ? <p>测试后显示模型能力</p> : null}
              </div>
              <ProbeResults diagnostics={result} title={title} />
            </div>
          ) : null}
        </div>
        {hasConnection && advanced.length ? (
          <details className="settings-advanced">
            <summary>协议选项</summary>
            <ul className="settings-fields settings-fields--rows">{advanced.map((item) => drawField(item))}</ul>
          </details>
        ) : null}
        {isVision && visionMode === 'off'
          ? <p className="settings-model__note">问答只使用语音转写和画面文字。</p> : null}
        {isVision && visionMode === 'same' && diagnostics.text?.checks?.vision?.ok === false
          ? <p className="settings-model__note" role="status">请选择独立视觉模型，或使用仅文字模式。</p> : null}
        {!isVision && diagnostics.text?.checks?.tools?.ok === false
          ? <p className="settings-model__note" role="status">保存测试结果后，问答会关闭这个模型的工具调用。</p> : null}
      </section>
    )
  }
  const activeTab = TABS.find((item) => item.id === tab)

  return (
      <dialog ref={dialogRef} className="settings-page" aria-labelledby="settings-title"
        onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation() }}
        onCancel={(event) => { event.preventDefault(); close() }}
        onPointerDown={(event) => { startedOnBackdrop.current = event.target === event.currentTarget }}
        onClick={(event) => {
          if (event.target === event.currentTarget && startedOnBackdrop.current) close()
          startedOnBackdrop.current = false
        }}>
        <SettingsAsciiBackground />
        <div ref={frame} className="settings-frame">
        <aside className="settings-rail">
          <h1 id="settings-title">设置</h1>
          <nav className="settings-tabs" role="tablist" aria-label="设置分类" onKeyDown={(e) => {
          const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
          if (!delta && !['Home', 'End'].includes(e.key)) return
          e.preventDefault()
          const index = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (TABS.findIndex((t) => t.id === tab) + delta + TABS.length) % TABS.length
          onTabChange(TABS[index].id)
          e.currentTarget.children[index].focus()
        }}>
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" id={`settings-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="settings-content" tabIndex={tab === t.id ? 0 : -1} className={`settings-tab${tab === t.id ? ' is-active' : ''}`} onClick={() => onTabChange(t.id)}>
              <span className="settings-tab__icon"><t.icon size={16} /></span><span>{t.label}</span>
            </button>
          ))}
          </nav>
          <div className="settings-rail__footer">
            {onCycleTheme ? (
              <button type="button" className="settings-rail__tool btn--theme" onClick={(e) => onCycleTheme(e.currentTarget)}
                title={`主题：${THEME_LABEL[themeChoice] || '跟随系统'}（点击切换）`}
                aria-label={`主题：${THEME_LABEL[themeChoice] || '跟随系统'}`}>
                <IconTheme size={14} />
                <span className="btn--theme__label">主题：{THEME_LABEL[themeChoice] || '跟随系统'}</span>
              </button>
            ) : null}
            {onOpenDocs ? (
              <button type="button" className="settings-rail__tool" onClick={(e) => {
                const origin = captureWindowOrigin(e.currentTarget)
                close()
                onOpenDocs(origin)
              }}>
                <IconBook size={14} />
                <span>使用文档</span>
              </button>
            ) : null}
          </div>
        </aside>
        <section className="settings-surface" aria-labelledby="settings-section-title">
          <header className="settings-page__head">
            <div className="settings-page__heading">
              <h2 id="settings-section-title">{activeTab?.label}</h2>
              {activeTab?.note ? <p>{activeTab.note}</p> : null}
            </div>
            <button ref={closeButtonRef} type="button" className="btn btn--ghost settings-close"
              aria-label="关闭设置" title="关闭设置" onClick={close}>
              <IconClose size={18} />
            </button>
            {tab === 'model' && modelFields.length ? (
              <nav className="settings-model-nav" aria-label="模型配置">
                {visibleSections.map(({ id, label }) => (
                  <button key={id} type="button" aria-controls={`settings-role-${id}`} onClick={() => jumpToModelSection(id)}>
                    {label}
                  </button>
                ))}
              </nav>
            ) : null}
          </header>
        <div ref={bodyRef} className="settings-body" role="tabpanel" id="settings-content" aria-labelledby={`settings-tab-${tab}`} aria-busy={!['quiz', 'env'].includes(tab) && loading}>
          {loading && !['quiz', 'env'].includes(tab) ? <p role="status">正在读取设置…</p> : null}
          {error && !groups.length && !['quiz', 'env'].includes(tab) ? <button type="button" onClick={() => setRetry((n) => n + 1)}>重试</button> : null}
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          {saved ? <p className="settings-saved" role="status">已保存。{tab === 'model' ? '问答设置用于下一次提问，转写设置用于新导入的视频。' : tab === 'quiz' ? '出题偏好与学习模型设置已更新。' : null}</p> : null}
          {readonly && !['quiz', 'env'].includes(tab) ? <p className="mono-sm muted settings-readonly">模型由站点管理，本地启动后可以配置自己的 API</p> : null}
          {tab === 'quiz' ? (
            <Suspense fallback={<p role="status">正在加载出题设置…</p>}>
              <StudyQuizSettingsPanel ref={quizPanelRef} publicDemo={publicDemo} disabled={busy} />
            </Suspense>
          ) : tab === 'env' ? (
            <Suspense fallback={<p role="status">正在加载环境与模型管理…</p>}>
              <EnvironmentModelsPanel publicDemo={publicDemo} />
            </Suspense>
          ) : tab === 'accounts' ? (
            <>
              {publicDemo ? <p className="mono-sm muted">绑定你自己的平台账号后，登录凭证加密保存，只用于你自己导入的视频，随时可以解除绑定</p> : null}
              <AccountsList focus={accountFocus} mine={publicDemo} />
            </>
          ) : activeGroup && tab === 'model' ? (
            <>
              {modelSection('LLM', 'text', MODEL_SECTIONS[0].label)}
              {modelSection('VISION', 'vision', MODEL_SECTIONS[1].label)}
              {asrFields.length ? (
                <section id="settings-role-asr" className="settings-model" aria-labelledby="settings-asr-title" tabIndex={-1}>
                  <h3 id="settings-asr-title" className="settings-model__title">语音转写</h3>
                  <ul className="settings-fields settings-fields--rows">
                    {asrFields.filter(fieldApplies).map((field) => drawField(
                      field.name === 'ASR_BACKEND' ? { ...field, label: '服务商' } : field,
                      { compact: true, showHint: true },
                    ))}
                  </ul>
                </section>
              ) : null}
              <FeatureRoutingCard
                routingGroup={routingGroup}
                form={form}
                values={values}
                secrets={secrets}
                disabled={disabled}
                publicDemo={publicDemo}
                onField={onField}
                onBatchFields={onBatchFields}
                onOpenEnv={() => onTabChange('env')}
              />
              {searchFields.length ? (
                <details className="settings-advanced">
                  <summary>搜索与代理</summary>
                  {searchProviders.length ? <p className="mono-sm muted">联网搜索顺序 {searchProviders.map((id) => SEARCH_LABELS[id] || id).join(' → ')}</p> : null}
                  <ul className="settings-fields settings-fields--rows">{searchFields.map((f) => drawField(f))}</ul>
                </details>
              ) : null}
            </>
          ) : activeGroup ? <ul className="settings-fields settings-fields--rows">{activeGroup.fields.filter(fieldApplies).map((f) => drawField(f))}</ul> : null}
        </div>
          {tab === 'quiz' || (!['accounts', 'env'].includes(tab) && activeGroup) ? (
            <div className="settings-actions">
              <button type="button" className="btn btn--dark" onClick={save} disabled={tab === 'quiz' ? busy : disabled}>
                {busy ? '保存中…' : '保存'}
              </button>
            </div>
          ) : null}
        </section>
        </div>
      </dialog>
  )
}
