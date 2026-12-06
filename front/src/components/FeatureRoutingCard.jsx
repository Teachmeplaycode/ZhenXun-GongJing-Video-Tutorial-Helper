import React, { useEffect, useMemo, useState } from 'react'

const LOCAL_ASR_BACKENDS = new Set(['faster-whisper', 'whisper', 'qwen-local', 'local'])

const PRESETS = [
  {
    id: 'cloud',
    label: '全走云端',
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
    label: '混合省流（推荐）',
    patch: {
      ROUTE_CHAT: 'cloud',
      ROUTE_VISION: 'cloud',
      ROUTE_NOTES: 'local',
      ROUTE_QUIZ: 'local',
      ROUTE_LIGHT: 'local',
      ASR_BACKEND: 'faster-whisper',
      ROUTE_FALLBACK_CLOUD: 'on',
    },
  },
  {
    id: 'local',
    label: '全走本地',
    patch: {
      ROUTE_CHAT: 'local',
      ROUTE_NOTES: 'local',
      ROUTE_QUIZ: 'local',
      ROUTE_VISION: 'local',
      ROUTE_LIGHT: 'local',
      ASR_BACKEND: 'faster-whisper',
      ROUTE_FALLBACK_CLOUD: 'off',
    },
  },
]

const ROWS = [
  { field: 'ROUTE_CHAT', title: '视频问答与核查', desc: '对话提问、工具查证、反诈与信息核对' },
  { field: 'ROUTE_NOTES', title: '笔记与步骤整理', desc: '生成/修正操作步骤、对比分析、学习笔记' },
  { field: 'ROUTE_QUIZ', title: '出题与练习', desc: '视频出题与学习工作台卡片出题' },
  { field: 'ROUTE_VISION', title: '画面视觉理解', desc: '关键帧、上传截图与演示框画面识别' },
  { field: 'ROUTE_LIGHT', title: '轻量辅助', desc: '章节划分、问题补全与推荐问题' },
  { field: 'ASR_BACKEND', title: '语音转写（ASR）', desc: '云端百炼 / Groq 或本机 Whisper 转写' },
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

  useEffect(() => {
    if (publicDemo) return undefined
    const abort = new AbortController()
    fetch('/api/study/recall/api/ai/ollama', { signal: abort.signal })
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
  }, [publicDemo])

  const fieldValue = (name, fallback = '') => form[name] || values[name]?.value || fallback
  const baseTextLocal = (fieldValue('LLM_PROVIDER', 'deepseek')).toLowerCase() === 'ollama'
  const visionMode = (fieldValue('VISION_MODE', 'same')).toLowerCase()
  const baseVisionLocal = visionMode === 'separate'
    ? (fieldValue('VISION_PROVIDER', 'openai')).toLowerCase() === 'ollama'
    : baseTextLocal

  const effectiveFor = (fieldName) => {
    if (fieldName === 'ASR_BACKEND') {
      const asr = fieldValue('ASR_BACKEND', 'faster-whisper').toLowerCase()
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
  }), [form, values])

  const activePreset = PRESETS.find((preset) => (
    preset.patch.ROUTE_CHAT === effectiveMap.ROUTE_CHAT
    && preset.patch.ROUTE_NOTES === effectiveMap.ROUTE_NOTES
    && preset.patch.ROUTE_QUIZ === effectiveMap.ROUTE_QUIZ
    && preset.patch.ROUTE_VISION === effectiveMap.ROUTE_VISION
    && preset.patch.ROUTE_LIGHT === effectiveMap.ROUTE_LIGHT
    && ((preset.id === 'cloud') === (effectiveMap.ASR_BACKEND === 'cloud'))
  ))?.id || ''

  const usesLocal = Object.entries(effectiveMap).some(([k, v]) => k !== 'ASR_BACKEND' && v === 'local')
  const usesCloud = Object.entries(effectiveMap).some(([k, v]) => k !== 'ASR_BACKEND' && v === 'cloud')
  const hasCloudKey = Boolean(secrets?.LLM_API_KEY || values?.LLM_API_KEY?.configured || values?.DEEPSEEK_API_KEY?.configured)
  const localModel = fieldValue('LOCAL_LLM_MODEL', '')
  const fallbackOn = fieldValue('ROUTE_FALLBACK_CLOUD', 'on') !== 'off'

  const toggleRow = (fieldName, target) => {
    if (fieldName === 'ASR_BACKEND') {
      const currentAsr = fieldValue('ASR_BACKEND', 'faster-whisper').toLowerCase()
      if (target === 'local') {
        onField('ASR_BACKEND', LOCAL_ASR_BACKENDS.has(currentAsr) ? currentAsr : 'faster-whisper')
      } else {
        onField('ASR_BACKEND', LOCAL_ASR_BACKENDS.has(currentAsr) ? 'qwen-cloud' : currentAsr)
      }
      return
    }
    onField(fieldName, target)
  }

  if (!routingGroup?.fields?.length) return null

  return (
    <section id="settings-role-routing" className="settings-model" aria-labelledby="settings-routing-title" tabIndex={-1}>
      <h3 id="settings-routing-title" className="settings-model__title">功能分流</h3>
      <div className="settings-model__card routing-card">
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
              去下载模型 →
            </button>
          ) : null}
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

        {usesCloud && !hasCloudKey ? (
          <p className="routing-warn" role="status">
            部分功能选择了云端，但尚未填写云端 API Key；请在上方「文本模型」中填写。
          </p>
        ) : null}
        {usesLocal && ollamaState.checked && !ollamaState.ok ? (
          <p className="routing-warn" role="status">
            未检测到运行中的本机 Ollama 服务；请先在「环境与模型」启动或安装后再使用本地分流。
          </p>
        ) : null}
      </div>
    </section>
  )
}
