import React, { useEffect, useMemo, useState } from 'react'
import { apiUrl } from '../api/client'

const LOCAL_ASR_BACKENDS = new Set(['local', 'mlx', 'faster-whisper', 'whisper', 'qwen-local'])

const OVERVIEW_TASKS = [
  { key: 'chat', field: 'ROUTE_CHAT', label: '对话' },
  { key: 'notes', field: 'ROUTE_NOTES', label: '笔记' },
  { key: 'quiz', field: 'ROUTE_QUIZ', label: '出题' },
  { key: 'vision', field: 'ROUTE_VISION', label: '视觉' },
  { key: 'light', field: 'ROUTE_LIGHT', label: '轻量' },
]

const TARGET_LABELS = { cloud: '云端', local: '本地', off: '关闭' }

const PRESETS = [
  {
    id: 'cloud',
    label: '全走云端（千问一站式 · 推荐）',
    desc: '对话、视觉、整理出题与语音转写全部走云端 API（推荐千问 AI 平台 qianwenai.com），无需下载本地模型与重型运行环境',
    patch: {
      ROUTE_CHAT: 'cloud',
      ROUTE_NOTES: 'cloud',
      ROUTE_QUIZ: 'cloud',
      ROUTE_VISION: 'cloud',
      ROUTE_LIGHT: 'cloud',
      ASR_BACKEND: 'qwen-cloud',
    },
  },
  {
    id: 'hybrid',
    label: '混合省流',
    desc: '核心问答与视觉走云端，笔记/出题/辅助走本机省额度；语音转写自动优先千问或本机',
    patch: {
      ROUTE_CHAT: 'cloud',
      ROUTE_VISION: 'cloud',
      ROUTE_NOTES: 'local',
      ROUTE_QUIZ: 'local',
      ROUTE_LIGHT: 'local',
      ASR_BACKEND: 'auto',
      ROUTE_FALLBACK_CLOUD: 'on',
    },
  },
  {
    id: 'local',
    label: '全走本地（免 Key）',
    desc: '文本、视觉、出题与语音转写全部在本机 Ollama 运行，需自行下载本地模型',
    patch: {
      ROUTE_CHAT: 'local',
      ROUTE_NOTES: 'local',
      ROUTE_QUIZ: 'local',
      ROUTE_VISION: 'local',
      ROUTE_LIGHT: 'local',
      ASR_BACKEND: 'local',
      ROUTE_FALLBACK_CLOUD: 'off',
    },
  },
]

const ROWS = [
  { field: 'ROUTE_CHAT', title: '视频问答与核查', desc: '对话提问、工具查证与信息核对' },
  { field: 'ROUTE_NOTES', title: '笔记与步骤整理', desc: '生成/修正操作步骤、对比分析、学习笔记' },
  { field: 'ROUTE_QUIZ', title: '出题与练习', desc: '视频出题与学习工作台卡片出题' },
  { field: 'ROUTE_VISION', title: '画面视觉理解', desc: '关键帧、上传截图与演示框画面识别' },
  { field: 'ROUTE_LIGHT', title: '轻量辅助', desc: '章节划分、问题补全与推荐问题' },
  { field: 'ASR_BACKEND', title: '语音转写（ASR）', desc: '默认本机自动（免 Key），或切换上方云端转写' },
]

export default function FeatureRoutingCard({
  routingGroup,
  form,
  values,
  secrets,
  disabled,
  publicDemo,
  onField,
  onBatchFields,
  onOpenEnv,
}) {
  const [ollamaState, setOllamaState] = useState({ checked: false, ok: false, models: [] })
  const [healthRouting, setHealthRouting] = useState(null)

  const savedOllamaUrl = useMemo(() => {
    const configured = (values?.LOCAL_LLM_URL?.value || '').trim()
    if (configured) return configured.replace(/\/+$/, '')
    const baseIsLocal = (values?.LLM_PROVIDER?.value || 'deepseek').trim().toLowerCase() === 'ollama'
    const inherited = baseIsLocal ? (values?.LLM_BASE_URL?.value || '').trim() : ''
    return (inherited || 'http://127.0.0.1:11434').replace(/\/+$/, '')
  }, [values])

  useEffect(() => {
    if (publicDemo) return undefined
    const abort = new AbortController()
    const probePath = `/api/study/recall/api/ai/ollama?url=${encodeURIComponent(savedOllamaUrl)}`
    fetch(apiUrl(probePath), { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || abort.signal.aborted) return
        const models = Array.isArray(data.models)
          ? data.models.map((item) => (typeof item === 'string' ? item : item?.name)).filter(Boolean)
          : []
        setOllamaState({ checked: true, ok: Boolean(data.running ?? data.ok ?? models.length), models })
      })
      .catch(() => {
        if (!abort.signal.aborted) setOllamaState({ checked: true, ok: false, models: [] })
      })
    return () => abort.abort()
  }, [publicDemo, savedOllamaUrl])

  useEffect(() => {
    if (publicDemo) {
      setHealthRouting(null)
      return undefined
    }
    const abort = new AbortController()
    fetch(apiUrl('/api/health'), { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (abort.signal.aborted) return
        setHealthRouting(data?.routing && typeof data.routing === 'object' ? data.routing : null)
      })
      .catch(() => {
        if (!abort.signal.aborted) setHealthRouting(null)
      })
    return () => abort.abort()
  }, [publicDemo, values])

  const fieldValue = (name, fallback = '') => form[name] || values[name]?.value || fallback
  const baseTextLocal = (fieldValue('LLM_PROVIDER', 'openai')).toLowerCase() === 'ollama'
  const visionMode = (fieldValue('VISION_MODE', 'same')).toLowerCase()
  const baseVisionLocal = visionMode === 'separate'
    ? (fieldValue('VISION_PROVIDER', 'openai')).toLowerCase() === 'ollama'
    : baseTextLocal
  const hasCloudKey = Boolean(secrets?.LLM_API_KEY || values?.LLM_API_KEY?.configured || values?.DEEPSEEK_API_KEY?.configured)

  const effectiveFor = (fieldName) => {
    if (fieldName === 'ASR_BACKEND') {
      const asr = fieldValue('ASR_BACKEND', 'auto').toLowerCase()
      if (asr === 'auto') {
        const isQwenHost = (fieldValue('LLM_PRESET', 'qwen').toLowerCase() === 'qwen'
          || fieldValue('LLM_BASE_URL', '').includes('qianwenaiapi.com'))
        return isQwenHost && hasCloudKey ? 'cloud' : 'local'
      }
      return LOCAL_ASR_BACKENDS.has(asr) ? 'local' : 'cloud'
    }
    const raw = fieldValue(fieldName, 'auto').toLowerCase()
    if (raw === 'cloud' || raw === 'local') return raw
    if (fieldName === 'ROUTE_VISION') {
      if (visionMode === 'off') return 'off'
      return baseVisionLocal ? 'local' : 'cloud'
    }
    return baseTextLocal ? 'local' : 'cloud'
  }

  const effectiveMap = useMemo(() => ({
    ROUTE_CHAT: effectiveFor('ROUTE_CHAT'),
    ROUTE_NOTES: effectiveFor('ROUTE_NOTES'),
    ROUTE_QUIZ: effectiveFor('ROUTE_QUIZ'),
    ROUTE_VISION: effectiveFor('ROUTE_VISION'),
    ROUTE_LIGHT: effectiveFor('ROUTE_LIGHT'),
    ASR_BACKEND: effectiveFor('ASR_BACKEND'),
  }), [form, values, secrets])

  const activePresetObj = PRESETS.find((preset) => (
    preset.patch.ROUTE_CHAT === effectiveMap.ROUTE_CHAT
    && preset.patch.ROUTE_NOTES === effectiveMap.ROUTE_NOTES
    && preset.patch.ROUTE_QUIZ === effectiveMap.ROUTE_QUIZ
    && preset.patch.ROUTE_VISION === effectiveMap.ROUTE_VISION
    && preset.patch.ROUTE_LIGHT === effectiveMap.ROUTE_LIGHT
    && ((preset.id === 'cloud') === (effectiveMap.ASR_BACKEND === 'cloud'))
  ))
  const activePreset = activePresetObj?.id || ''

  const usesLocal = Object.entries(effectiveMap).some(([k, v]) => k !== 'ASR_BACKEND' && v === 'local')
  const usesCloud = Object.entries(effectiveMap).some(([k, v]) => k !== 'ASR_BACKEND' && v === 'cloud')
  const localModel = fieldValue('LOCAL_LLM_MODEL', '')
  const fallbackOn = fieldValue('ROUTE_FALLBACK_CLOUD', 'on') !== 'off'
  const effectiveFallback = healthRouting && typeof healthRouting.fallback_cloud === 'boolean'
    ? healthRouting.fallback_cloud
    : fallbackOn
  const hasPendingRouting = Boolean(
    healthRouting && (
      OVERVIEW_TASKS.some((item) => (healthRouting[item.key] || effectiveMap[item.field]) !== effectiveMap[item.field])
      || (typeof healthRouting.fallback_cloud === 'boolean' && healthRouting.fallback_cloud !== fallbackOn)
    ),
  )

  const toggleRow = (fieldName, target) => {
    if (fieldName === 'ASR_BACKEND') {
      const currentAsr = fieldValue('ASR_BACKEND', 'auto').toLowerCase()
      if (target === 'local') {
        onField('ASR_BACKEND', LOCAL_ASR_BACKENDS.has(currentAsr) ? currentAsr : 'local')
      } else {
        onField('ASR_BACKEND', LOCAL_ASR_BACKENDS.has(currentAsr) || currentAsr === 'auto' ? 'qwen-cloud' : currentAsr)
      }
      return
    }
    onField(fieldName, target)
  }

  if (!routingGroup?.fields?.length) return null

  return (
    <section id="settings-role-routing" className="settings-model" aria-labelledby="settings-routing-title" tabIndex={-1}>
      <h3 id="settings-routing-title" className="settings-model__title">视频与全局功能分配</h3>
      <div className="settings-model__card routing-card">
        {!publicDemo ? (
          <div className="routing-overview" role="region" aria-label="当前生效路由总览">
            <div className="routing-overview__head">
              <span
                className={`routing-ollama-badge routing-ollama-badge--${!ollamaState.checked ? 'checking' : ollamaState.ok ? 'ok' : 'down'}`}
              >
                本机 Ollama：{!ollamaState.checked ? '检测中…' : ollamaState.ok ? `已连接（${ollamaState.models.length} 个模型）` : '未检测到'}
              </span>
              <span className="routing-overview__fallback">
                自动回退云端：{effectiveFallback ? '已开启' : '已关闭'}
              </span>
              {hasPendingRouting ? <span className="routing-overview__pending">有未保存更改</span> : null}
            </div>
            <div className="routing-overview__pills">
              {OVERVIEW_TASKS.map((item) => {
                const target = healthRouting?.[item.key] || effectiveMap[item.field]
                return (
                  <span
                    key={item.key}
                    className={`routing-pill routing-pill--${target}`}
                    data-task={item.key}
                    data-target={target}
                  >
                    {item.label}：{TARGET_LABELS[target] || target}
                  </span>
                )
              })}
            </div>
          </div>
        ) : null}

        <div className="routing-presets" role="group" aria-label="快速分流预设">
          <div className="study-presets">
            {PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                aria-pressed={activePreset === preset.id}
                disabled={disabled}
                onClick={() => onBatchFields(preset.patch)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {onOpenEnv ? (
            <button type="button" className="btn btn--ghost routing-env-link" onClick={onOpenEnv}>
              去一键安装/下载本地模型 →
            </button>
          ) : null}
        </div>

        <p className="routing-summary">
          {activePresetObj
            ? activePresetObj.desc
            : '当前为自定义分流：可点上方一键预设快速切换，或在下方按模块逐项指定。'}
        </p>

        <div className="routing-local-bar">
          <label className="routing-local-field">
            <span>本地 Ollama 模型</span>
            <input
              type="text"
              list="routing-ollama-models"
              value={localModel}
              placeholder={ollamaState.models[0] || 'qwen3.5:9b'}
              disabled={disabled}
              onChange={(e) => onField('LOCAL_LLM_MODEL', e.target.value)}
            />
            <datalist id="routing-ollama-models">
              {ollamaState.models.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>

          <label className="study-pref-check">
            <input
              type="checkbox"
              checked={fallbackOn}
              disabled={disabled}
              onChange={(e) => onField('ROUTE_FALLBACK_CLOUD', e.target.checked ? 'on' : 'off')}
            />
            <span>本地不可用时自动回退云端</span>
          </label>
        </div>

        <ul className="study-roles">
          {ROWS.map((row) => {
            const eff = effectiveMap[row.field]
            return (
              <li key={row.field} className="study-role">
                <div className="study-role__info">
                  <strong>{row.title}</strong>
                  <span>
                    {row.desc}
                    {eff === 'off' ? ' · 当前已关闭视觉' : ''}
                  </span>
                </div>
                <div className="study-role-toggle" role="group" aria-label={`${row.title} 模型来源`}>
                  <button
                    type="button"
                    aria-pressed={eff === 'cloud'}
                    disabled={disabled}
                    onClick={() => toggleRow(row.field, 'cloud')}
                  >
                    云端
                  </button>
                  <button
                    type="button"
                    aria-pressed={eff === 'local'}
                    disabled={disabled}
                    onClick={() => toggleRow(row.field, 'local')}
                  >
                    本地
                  </button>
                </div>
              </li>
            )
          })}
        </ul>

        {usesCloud && !hasCloudKey ? (
          <p className="routing-warn" role="status">
            尚未填写云端 API Key；推荐前往「云端 API」填入千问 AI 平台（qianwenai.com）密钥即可一站式启用全部功能。
          </p>
        ) : null}
        {usesLocal && ollamaState.checked && !ollamaState.ok ? (
          <p className="routing-warn" role="status">
            未检测到运行中的本机 Ollama 服务；点击右上角「去一键安装/下载本地模型 →」即可全自动装好并启动。
          </p>
        ) : null}
      </div>
    </section>
  )
}
