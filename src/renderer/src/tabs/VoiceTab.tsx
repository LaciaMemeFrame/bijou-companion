import { useState, type JSX } from 'react'
import { EDGE_VOICES, SILERO_SPEAKERS, WHISPER_MODELS } from '@shared/defaults'
import type { DeepPartial, Settings, VoiceStatus } from '@shared/types'
import { Badge, Button, Card, Field, Toggle } from '../components/ui'

interface VoiceTabProps {
  settings: Settings
  voiceStatus: VoiceStatus | null
  onPatch: (patch: DeepPartial<Settings>) => void
  onResetSection: () => void
  onToast: (kind: 'info' | 'ok' | 'warn' | 'error', text: string) => void
}

export function VoiceTab(props: VoiceTabProps): JSX.Element {
  const v = props.settings.voice
  const status = props.voiceStatus
  const [testText, setTestText] = useState('Привет! Это Биджу. Слышишь, как я ожила? Ну, почти ожила — сначала подключи мозги в настройках.')
  const [testing, setTesting] = useState(false)
  const [testMessage, setTestMessage] = useState<string | null>(null)
  const [pinging, setPinging] = useState(false)

  const testVoice = async (): Promise<void> => {
    if (!testText.trim()) return
    setTesting(true)
    setTestMessage('Синтезирую и отправляю в окно аватара…')
    try {
      const res = await window.bijou.testTts(testText.trim())
      if (res.ok) {
        setTestMessage('Готово! Фраза должна прозвучать в окне аватара — смотри на губы и наклон головы.')
        props.onToast('ok', 'Тестовая фраза отправлена в оверлей')
      } else {
        setTestMessage(`Ошибка: ${res.error || 'не удалось синтезировать голос'}`)
        props.onToast('error', res.error || 'Озвучка не удалась')
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setTestMessage(`Ошибка: ${msg}`)
      props.onToast('error', msg)
    } finally {
      setTesting(false)
    }
  }

  const ping = async (): Promise<void> => {
    setPinging(true)
    try {
      const res = await window.bijou.pingVoice()
      props.onToast(res.sidecarState === 'ready' ? 'ok' : 'warn', res.sidecarState === 'ready' ? 'Голосовой sidecar готов' : res.error || 'Sidecar не ответил')
    } finally {
      setPinging(false)
    }
  }

  const stateLabel =
    status?.sidecarState === 'ready'
      ? 'готов'
      : status?.sidecarState === 'starting'
        ? 'запускается…'
        : status?.sidecarState === 'error'
          ? 'ошибка'
          : 'остановлен'

  return (
    <div className="tab-grid">
      <Card
        title="Голосовой движок"
        subtitle="Python-sidecar: Edge-TTS (онлайн, живо) и Silero TTS (локально, опционально); распознавание — faster-whisper"
        tone={status?.sidecarState === 'error' ? 'warn' : 'default'}
        actions={
          <Button variant="secondary" small disabled={pinging} onClick={() => void ping()}>
            {pinging ? 'Проверяю…' : '↻ Проверить sidecar'}
          </Button>
        }
      >
        <div className="status-row">
          <Badge tone={status?.sidecarState === 'ready' ? 'ok' : status?.sidecarState === 'error' ? 'error' : 'warn'}>
            Sidecar: {stateLabel}
          </Badge>
          <Badge tone={status?.engines.edge ? 'ok' : 'muted'}>edge-tts {status?.engines.edge ? '✓' : '—'}</Badge>
          <Badge tone={status?.engines.silero ? 'ok' : 'muted'}>silero/pytorch {status?.engines.silero ? '✓' : '—'}</Badge>
          <Badge tone={status?.engines.fasterWhisper ? 'ok' : 'muted'}>faster-whisper {status?.engines.fasterWhisper ? '✓' : '—'}</Badge>
          <Badge tone={status?.sttReady ? 'ok' : 'warn'}>STT {status?.sttReady ? 'готов' : 'не настроен'}</Badge>
        </div>
        <div className="mono-line">Python: {status?.pythonPath || '—'}</div>
        {status?.error && <div className="error-box">{status.error}</div>}
        <p className="muted-text">
          Sidecar запускается автоматически при первом синтезе или проверке. Для установки зависимостей: <code>python -m venv .venv</code>, затем{' '}
          <code>.venv\Scripts\pip install -r voice/requirements.txt</code>. Для Silero: <code>pip install -r voice/requirements-silero.txt</code> (тянет PyTorch и модель
          при первом синтезе; при ошибке автоматически используется Edge-TTS).
        </p>
      </Card>

      <Card title="Синтез речи (TTS)" subtitle="Эмоциональная окраска голоса подстраивается под эмоцию ответа">
        <Toggle
          label="Озвучивать ответы Биджу"
          hint="Если выключено, аватар всё равно шевелит губами и показывает субтитры (симуляция речи)."
          checked={v.ttsEnabled}
          onChange={(on) => props.onPatch({ voice: { ttsEnabled: on } })}
        />
        <div className="form-grid two">
          <Field label="Движок TTS">
            <select className="select" value={v.ttsEngine} onChange={(e) => props.onPatch({ voice: { ttsEngine: e.target.value as 'edge' | 'silero' } })}>
              <option value="edge">Edge-TTS — живо, быстро, нужен интернет</option>
              <option value="silero">Silero TTS — локально (нужен PyTorch)</option>
            </select>
          </Field>
          {v.ttsEngine === 'edge' ? (
            <Field label="Голос Edge-TTS">
              <select className="select" value={v.edgeVoice} onChange={(e) => props.onPatch({ voice: { edgeVoice: e.target.value } })}>
                {EDGE_VOICES.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.label}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label="Диктор Silero">
              <select className="select" value={v.sileroSpeaker} onChange={(e) => props.onPatch({ voice: { sileroSpeaker: e.target.value } })}>
                {SILERO_SPEAKERS.map((speaker) => (
                  <option key={speaker.id} value={speaker.id}>
                    {speaker.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        {v.ttsEngine === 'edge' ? (
          <div className="form-grid three">
            <Field label="Темп (rate)" hint="Например, +0% или -10%">
              <input className="input" value={v.edgeRate} onChange={(e) => props.onPatch({ voice: { edgeRate: e.target.value } })} placeholder="+0%" />
            </Field>
            <Field label="Тон (pitch)" hint="Например, +0Hz или +12Hz">
              <input className="input" value={v.edgePitch} onChange={(e) => props.onPatch({ voice: { edgePitch: e.target.value } })} placeholder="+0Hz" />
            </Field>
            <Field label="Громкость (volume)" hint="Например, +0% или -10%">
              <input className="input" value={v.edgeVolume} onChange={(e) => props.onPatch({ voice: { edgeVolume: e.target.value } })} placeholder="+0%" />
            </Field>
          </div>
        ) : (
          <div className="form-grid two">
            <Field label="Частота дискретизации Silero">
              <select
                className="select"
                value={v.sileroSampleRate}
                onChange={(e) => props.onPatch({ voice: { sileroSampleRate: Number(e.target.value) } })}
              >
                <option value={48000}>48 кГц — лучшее качество</option>
                <option value={24000}>24 кГц — легче</option>
              </select>
            </Field>
          </div>
        )}
        <div className="form-grid">
          <Field label="Тестовая фраза" hint="Фраза синтезируется с эмоцией joy и проигрывается в окне аватара.">
            <textarea className="textarea" rows={2} value={testText} onChange={(e) => setTestText(e.target.value)} />
          </Field>
          <div className="button-row">
            <Button variant="primary" onClick={() => void testVoice()} disabled={testing || !testText.trim()}>
              {testing ? 'Синтезирую…' : '🔊 Проверить голос'}
            </Button>
            {testMessage && <span className="inline-status">{testMessage}</span>}
          </div>
        </div>
      </Card>

      <Card title="Распознавание речи (STT)" subtitle="Локальный faster-whisper или OpenAI-совместимый /audio/transcriptions">
        <div className="form-grid two">
          <Field label="Движок STT">
            <select className="select" value={v.sttEngine} onChange={(e) => props.onPatch({ voice: { sttEngine: e.target.value as 'local' | 'openai' } })}>
              <option value="local">Локально: faster-whisper (Whisper)</option>
              <option value="openai">API: OpenAI-совместимый Whisper</option>
            </select>
          </Field>
          <Field label="Язык распознавания" hint="Код языка: ru, en, auto → оставьте пустым для автоопределения.">
            <input className="input" value={v.sttLanguage} onChange={(e) => props.onPatch({ voice: { sttLanguage: e.target.value } })} placeholder="ru" />
          </Field>
        </div>

        {v.sttEngine === 'local' ? (
          <>
            <div className="form-grid three">
              <Field label="Модель Whisper">
                <select className="select" value={v.whisperModel} onChange={(e) => props.onPatch({ voice: { whisperModel: e.target.value } })}>
                  {WHISPER_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  {!WHISPER_MODELS.some((m) => m.id === v.whisperModel) && <option value={v.whisperModel}>{v.whisperModel}</option>}
                </select>
              </Field>
              <Field label="Устройство" hint="auto = CPU int8 (надёжно). CUDA — если установлены cuBLAS/cuDNN; при ошибке будет откат на CPU.">
                <select className="select" value={v.whisperDevice} onChange={(e) => props.onPatch({ voice: { whisperDevice: e.target.value as 'auto' | 'cpu' | 'cuda' } })}>
                  <option value="auto">auto (CPU по умолчанию)</option>
                  <option value="cpu">cpu</option>
                  <option value="cuda">cuda</option>
                </select>
              </Field>
              <Field label="Тип вычислений">
                <select className="select" value={v.whisperComputeType} onChange={(e) => props.onPatch({ voice: { whisperComputeType: e.target.value } })}>
                  <option value="int8">int8 — быстро и экономно</option>
                  <option value="float16">float16</option>
                  <option value="float32">float32 — точнее, медленнее</option>
                </select>
              </Field>
            </div>
            <p className="muted-text">
              Модель скачается автоматически при первом распознавании (~480 МБ для small) в папку данных приложения. Запись с микрофона идёт в 16 кГц WAV и
              отправляется в sidecar. Горячая клавиша <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> запускает и останавливает запись из любого окна.
            </p>
          </>
        ) : (
          <div className="form-grid two">
            <Field label="Base URL STT API" hint="Например, https://api.openai.com/v1 или ваш прокси.">
              <input className="input" value={v.openaiSttBaseUrl} onChange={(e) => props.onPatch({ voice: { openaiSttBaseUrl: e.target.value } })} placeholder="https://api.openai.com/v1" />
            </Field>
            <Field label="Модель STT">
              <input className="input" value={v.openaiSttModel} onChange={(e) => props.onPatch({ voice: { openaiSttModel: e.target.value } })} placeholder="whisper-1" />
            </Field>
            <Field label="API-ключ STT" hint="Хранится зашифрованным через safeStorage в папке данных приложения и не попадает в git." className="span-2">
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={v.openaiSttApiKey}
                onChange={(e) => props.onPatch({ voice: { openaiSttApiKey: e.target.value } })}
                placeholder="sk-…"
              />
            </Field>
          </div>
        )}

        <div className="form-grid two">
          <Field label="Путь к Python (необязательно)" hint="Оставьте пустым, чтобы использовать .venv проекта или системный python. Для упакованной сборки укажите интерпретатор с установленными зависимостями.">
            <input className="input" value={v.pythonPath} onChange={(e) => props.onPatch({ voice: { pythonPath: e.target.value } })} placeholder="например, C:\Python311\python.exe" />
          </Field>
          <div className="align-end">
            <Button
              variant="ghost"
              small
              onClick={() => {
                if (window.confirm('Сбросить настройки раздела «Голос»?')) props.onResetSection()
              }}
            >
              Сбросить раздел
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
