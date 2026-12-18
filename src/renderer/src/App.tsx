import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { IPC } from '@shared/ipc'
import { PROVIDER_PRESETS } from '@shared/defaults'
import type {
  AvatarState,
  BootstrapData,
  ChatMessage,
  ConfirmRequest,
  DeepPartial,
  Emotion,
  GithubStatus,
  MemoryFact,
  MemoryStats,
  ModelInspection,
  Settings,
  Statuses
} from '@shared/types'
import type { ToastPayload } from '@shared/api'
import { useVoiceRecorder } from './useVoiceRecorder'
import { AvatarTab } from './tabs/AvatarTab'
import { BrainTab } from './tabs/BrainTab'
import { ChatTab } from './tabs/ChatTab'
import { GithubTab } from './tabs/GithubTab'
import { MemoryTab } from './tabs/MemoryTab'
import { ObsTab } from './tabs/ObsTab'
import { TwitchTab } from './tabs/TwitchTab'
import { VoiceTab } from './tabs/VoiceTab'

type TabId = 'chat' | 'avatar' | 'voice' | 'brain' | 'twitch' | 'obs' | 'memory' | 'github'

interface TabMeta {
  id: TabId
  icon: string
  label: string
  title: string
  subtitle: string
}

const TABS: TabMeta[] = [
  { id: 'chat', icon: '💬', label: 'Чат', title: 'Живой чат', subtitle: 'Поболтать с Биджу текстом или голосом — она ответит и озвучит реплику' },
  { id: 'avatar', icon: '◆', label: 'Аватар', title: '3D-аватар и оверлей', subtitle: 'Модель Koseki Bijou SleepSuit, виртуальный риг, прозрачное окно и управление мышью' },
  { id: 'voice', icon: '🎙', label: 'Голос', title: 'Голос: TTS и STT', subtitle: 'Эмоциональный синтез речи и распознавание Whisper на русском' },
  { id: 'brain', icon: '🧠', label: 'Мозг', title: 'Мозг, характер и ПК', subtitle: 'Провайдеры LLM, личность, долговременная память, инструменты управления компьютером и OpenCode' },
  { id: 'twitch', icon: '📺', label: 'Twitch', title: 'Twitch-чат', subtitle: 'Чтение чата, фильтрация спама и голосовые ответы зрителям в реальном времени' },
  { id: 'obs', icon: '🎬', label: 'OBS', title: 'OBS Studio', subtitle: 'Хромакей-режим для захвата аватара и звука в OBS' },
  { id: 'memory', icon: '🧷', label: 'Память', title: 'Долговременная память', subtitle: 'Факты о вас и прошлые разговоры, которые Биджу помнит между запусками' },
  { id: 'github', icon: '☁', label: 'GitHub', title: 'GitHub и автосохранение', subtitle: 'Публикация этапов разработки в репозиторий LaciaMemeFrame/bijou-companion' }
]

interface ToastItem extends ToastPayload {
  id: string
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function mergeSettings(base: Settings, patch: DeepPartial<Settings>): Settings {
  const merge = (a: unknown, b: unknown): unknown => {
    if (!isPlainObject(b)) return b
    const out: Record<string, unknown> = { ...(isPlainObject(a) ? a : {}) }
    for (const [k, v] of Object.entries(b)) {
      if (v === undefined) continue
      if (Array.isArray(v)) out[k] = [...v]
      else if (isPlainObject(v)) out[k] = merge(out[k], v)
      else out[k] = v
    }
    return out
  }
  return merge(base, patch) as Settings
}

function voiceStateLabel(state: string | undefined): string {
  switch (state) {
    case 'ready':
      return 'голос готов'
    case 'starting':
      return 'голос запускается'
    case 'error':
      return 'голос: ошибка'
    default:
      return 'голос: ожидает'
  }
}

export function App(): JSX.Element {
  const [booted, setBooted] = useState(false)
  const [bootError, setBootError] = useState<string | null>(null)
  const [tab, setTab] = useState<TabId>('chat')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [avatarState, setAvatarState] = useState<AvatarState | null>(null)
  const [model, setModel] = useState<ModelInspection | null>(null)
  const [statuses, setStatuses] = useState<Statuses | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [memory, setMemory] = useState<MemoryFact[]>([])
  const [memoryStats, setMemoryStats] = useState<MemoryStats>({ facts: 0, messages: 0 })
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [projectRoot, setProjectRoot] = useState('')
  const [version, setVersion] = useState('0.1.0')

  const pushToast = useCallback((kind: ToastPayload['kind'], text: string, durationMs = 5400): void => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setToasts((prev) => [...prev.slice(-4), { id, kind, text, ts: Date.now() }])
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), durationMs)
  }, [])

  const sendChat = useCallback((text: string): void => {
    const clean = text.trim()
    if (!clean) return
    void window.bijou.sendChat(clean).catch((error: unknown) => pushToast('error', error instanceof Error ? error.message : String(error)))
  }, [pushToast])

  const recorder = useVoiceRecorder({
    onTranscribed: (text) => sendChat(text),
    onError: (message) => pushToast('warn', message, 7500),
    getMicDeviceId: () => settings?.voice.micDeviceId || 'auto'
  })
  const recorderToggleRef = useRef(recorder.toggle)
  recorderToggleRef.current = recorder.toggle

  useEffect(() => {
    let alive = true
    const api = window.bijou
    const unsubs: (() => void)[] = []

    void api
      .getBootstrap()
      .then((data: BootstrapData) => {
        if (!alive) return
        setSettings(data.settings)
        setAvatarState(data.avatarState)
        setModel(data.model)
        setStatuses(data.statuses)
        setMessages(data.history)
        setMemory(data.memory)
        setMemoryStats(data.memoryStats)
        setProjectRoot(data.projectRoot)
        setVersion(data.version)
        setBooted(true)
      })
      .catch((error: unknown) => {
        if (!alive) return
        setBootError(error instanceof Error ? error.message : String(error))
      })

    unsubs.push(
      api.on(IPC.evSettingsChanged, (payload) => {
        setSettings(payload as Settings)
      })
    )
    unsubs.push(
      api.on(IPC.evAvatarState, (payload) => {
        setAvatarState(payload as AvatarState)
      })
    )
    unsubs.push(
      api.on(IPC.evModelChanged, (payload) => {
        setModel(payload as ModelInspection)
      })
    )
    unsubs.push(
      api.on(IPC.evChatMessage, (payload) => {
        const msg = payload as ChatMessage
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === msg.id)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = msg
            return copy
          }
          return [...prev, msg]
        })
        if (msg.role === 'user') setMemoryStats((s) => ({ ...s, messages: s.messages + 1 }))
      })
    )
    unsubs.push(
      api.on(IPC.evChatDelta, (payload) => {
        const { id, delta } = payload as { id: string; delta: string }
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === id)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = { ...copy[idx], text: copy[idx].text + delta, pending: true }
            return copy
          }
          return [...prev, { id, role: 'assistant', text: delta, source: 'local', ts: Date.now(), pending: true }]
        })
      })
    )
    unsubs.push(
      api.on(IPC.evChatDone, (payload) => {
        const done = payload as { id: string; text: string; emotion?: Emotion; pending: boolean; error?: boolean }
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === done.id)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = { ...copy[idx], text: done.text, emotion: done.emotion, pending: false, error: Boolean(done.error) }
            return copy
          }
          return [...prev, { id: done.id, role: 'assistant', text: done.text, source: 'local', ts: Date.now(), emotion: done.emotion, pending: false, error: Boolean(done.error) }]
        })
        if (!done.error) setMemoryStats((s) => ({ ...s, messages: s.messages + 1 }))
      })
    )
    unsubs.push(
      api.on(IPC.evConfirmRequest, (payload) => {
        setConfirm(payload as ConfirmRequest)
      })
    )
    unsubs.push(
      api.on(IPC.evConfirmResolved, (payload) => {
        const resolved = payload as { id: string }
        setConfirm((prev) => (prev && prev.id === resolved.id ? null : prev))
      })
    )
    unsubs.push(
      api.on(IPC.evToast, (payload) => {
        const toast = payload as ToastPayload
        pushToast(toast.kind, toast.text)
      })
    )
    unsubs.push(
      api.on(IPC.evStatus, (payload) => {
        setStatuses((prev) => (prev ? { ...prev, ...(payload as Partial<Statuses>) } : prev))
      })
    )
    unsubs.push(
      api.on(IPC.evTwitchStatus, (payload) => {
        setStatuses((prev) => (prev ? { ...prev, twitch: payload as Statuses['twitch'] } : prev))
      })
    )
    unsubs.push(
      api.on(IPC.evPttToggle, () => {
        recorderToggleRef.current()
      })
    )

    return () => {
      alive = false
      for (const unsub of unsubs) unsub()
    }
  }, [pushToast])

  const patchSettings = useCallback(
    (patch: DeepPartial<Settings>): void => {
      setSettings((prev) => (prev ? mergeSettings(prev, patch) : prev))
      void window.bijou
        .updateSettings(patch)
        .then((res) => {
          setSettings(res.settings)
          if (res.avatarState) setAvatarState(res.avatarState)
          if (res.model) setModel(res.model)
        })
        .catch((error: unknown) => pushToast('error', `Не удалось сохранить настройки: ${error instanceof Error ? error.message : String(error)}`))
    },
    [pushToast]
  )

  const resetSection = useCallback(
    (section: keyof Settings): void => {
      void window.bijou
        .resetSection(section)
        .then((res) => {
          setSettings(res.settings)
          if (res.avatarState) setAvatarState(res.avatarState)
          if (res.model) setModel(res.model)
          pushToast('ok', 'Настройки раздела сброшены')
        })
        .catch((error: unknown) => pushToast('error', String(error)))
    },
    [pushToast]
  )

  const chooseModel = useCallback(async (): Promise<void> => {
    try {
      const file = await window.bijou.chooseModelFile()
      if (!file) return
      const patch: DeepPartial<Settings> = { avatar: { modelPath: file } }
      setSettings((prev) => (prev ? mergeSettings(prev, patch) : prev))
      const res = await window.bijou.updateSettings(patch)
      setSettings(res.settings)
      if (res.model) setModel(res.model)
      if (res.avatarState) setAvatarState(res.avatarState)
      pushToast('ok', 'Модель выбрана — аватар перезагружается')
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    }
  }, [pushToast])

  const resetModelPath = useCallback(async (): Promise<void> => {
    try {
      const res = await window.bijou.resetModelPath()
      setSettings(res.settings)
      if (res.model) setModel(res.model)
      if (res.avatarState) setAvatarState(res.avatarState)
      pushToast('ok', 'Путь сброшен: модель ищется в assets/model/')
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    }
  }, [pushToast])

  const inspectModel = useCallback(async (): Promise<void> => {
    try {
      const res = await window.bijou.inspectModel()
      setModel(res)
      pushToast(res.found ? 'ok' : 'warn', res.found ? 'Анализ модели обновлён' : res.error || 'Модель не найдена')
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    }
  }, [pushToast])

  const setOverlayVisible = useCallback(
    (visible: boolean): void => {
      void window.bijou
        .setOverlayVisible(visible)
        .then((state) => setAvatarState(state))
        .catch((error: unknown) => pushToast('error', String(error)))
    },
    [pushToast]
  )

  const addMemory = useCallback(
    async (text: string): Promise<void> => {
      const facts = await window.bijou.addMemory(text)
      setMemory(facts)
      setMemoryStats((s) => ({ ...s, facts: facts.length }))
      pushToast('ok', 'Факт добавлен в долговременную память')
    },
    [pushToast]
  )

  const deleteMemory = useCallback(async (id: string): Promise<void> => {
    const facts = await window.bijou.deleteMemory(id)
    setMemory(facts)
    setMemoryStats((s) => ({ ...s, facts: facts.length }))
  }, [])

  const clearAllMemory = useCallback(async (): Promise<void> => {
    const res = await window.bijou.clearAllMemory()
    setMemory(res.facts)
    setMemoryStats(res.stats)
    setMessages([])
    pushToast('ok', 'Память и история чата очищены')
  }, [pushToast])

  const clearHistory = useCallback(async (): Promise<void> => {
    await window.bijou.clearHistory()
    setMessages([])
    setMemoryStats((s) => ({ ...s, messages: 0 }))
  }, [])

  const refreshGithubStatus = useCallback(async (): Promise<GithubStatus> => {
    const st = await window.bijou.githubStatus()
    setStatuses((prev) => (prev ? { ...prev, github: st } : prev))
    return st
  }, [])

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-card error">
          <div className="brand-gem large">◆</div>
          <h1>Bijou Companion не запустилась</h1>
          <p>{bootError}</p>
          <p className="muted-text">Попробуйте перезапустить приложение. Если ошибка повторяется, проверьте логи в консоли.</p>
        </div>
      </div>
    )
  }

  if (!booted || !settings || !model || !avatarState) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <div className="brand-gem large pulse">◆</div>
          <h1>Запускаю Биджу…</h1>
          <p>Поднимаю 3D-оверлей, память и голосовые модули.</p>
          <div className="boot-bar">
            <span />
          </div>
        </div>
      </div>
    )
  }

  const activeTab = TABS.find((t) => t.id === tab) ?? TABS[0]
  const brainStatus = statuses?.brain
  const voiceStatus = statuses?.voice
  const twitchStatus = statuses?.twitch

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-gem">◆</div>
          <div>
            <div className="brand-name">Bijou Companion</div>
            <div className="brand-sub">3D ИИ-компаньон · v{version}</div>
          </div>
        </div>

        <nav className="nav">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`nav-item${tab === t.id ? ' active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              <span className="nav-icon">{t.icon}</span>
              <span className="nav-label">{t.label}</span>
              {t.id === 'twitch' && twitchStatus?.state === 'connected' && <span className="nav-dot online" title="Twitch-чат подключён" />}
              {t.id === 'brain' && <span className={`nav-dot ${brainStatus?.ready ? 'online' : 'idle'}`} title={brainStatus?.detail} />}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="presence-card">
            <div className="presence-title">Аватар на рабочем столе</div>
            <label className="presence-toggle">
              <input type="checkbox" checked={avatarState.overlayVisible} onChange={(e) => setOverlayVisible(e.target.checked)} />
              <span className="presence-track"><span className="presence-thumb" /></span>
              <span>{avatarState.overlayVisible ? 'Показан' : 'Скрыт'}</span>
            </label>
            <div className="presence-meta">
              {avatarState.chromaMode ? 'OBS-режим (хромакей)' : avatarState.overlayReady ? 'Оверлей готов' : 'Оверлей загружается…'}
            </div>
          </div>
          <div className="shortcut-hint">
            <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> — микрофон
          </div>
          <button type="button" className="quit-button" onClick={() => window.bijou.quitApp()}>
            Завершить работу
          </button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-title">
            <h1>{activeTab.title}</h1>
            <p>{activeTab.subtitle}</p>
          </div>
          <div className="topbar-status">
            <span className={`status-pill ${brainStatus?.ready ? 'ok' : 'warn'}`} title={brainStatus?.detail || ''}>
              <span className="pill-dot" />
              {PROVIDER_PRESETS[settings.brain.provider].label.split(' ')[0]}
            </span>
            <span className={`status-pill ${voiceStatus?.sidecarState === 'ready' ? 'ok' : voiceStatus?.sidecarState === 'error' ? 'error' : 'warn'}`} title={voiceStatus?.error || ''}>
              <span className="pill-dot" />
              {voiceStateLabel(voiceStatus?.sidecarState)}
            </span>
            {recorder.recording && <span className="status-pill rec">● запись</span>}
            {recorder.transcribing && <span className="status-pill warn">распознаю…</span>}
          </div>
        </header>

        <div className={`tab-content${tab === 'chat' ? ' chat-mode' : ''}`}>
          {tab === 'chat' && (
            <ChatTab
              messages={messages}
              avatarState={avatarState}
              recording={recorder.recording}
              transcribing={recorder.transcribing}
              elapsedMs={recorder.elapsedMs}
              micLevel={recorder.level}
              micDeviceLabel={recorder.deviceLabel}
              onToggleMic={recorder.toggle}
              onSend={sendChat}
              onStopSpeech={() => void window.bijou.stopSpeech()}
              onClearHistory={() => void clearHistory()}
              onEmotion={(emotion) => void window.bijou.showEmotion(emotion)}
              onAction={(action) => void window.bijou.playAction(action)}
            />
          )}
          {tab === 'avatar' && (
            <AvatarTab
              model={model}
              settings={settings}
              avatarState={avatarState}
              onPatch={patchSettings}
              onChooseModel={chooseModel}
              onResetModelPath={resetModelPath}
              onInspectModel={inspectModel}
              onResetSection={() => resetSection('avatar')}
              onSetOverlayVisible={setOverlayVisible}
            />
          )}
          {tab === 'voice' && (
            <VoiceTab
              settings={settings}
              voiceStatus={voiceStatus ?? null}
              onPatch={patchSettings}
              onResetSection={() => resetSection('voice')}
              onToast={pushToast}
            />
          )}
          {tab === 'brain' && (
            <BrainTab
              settings={settings}
              brainStatus={brainStatus ?? null}
              opencodeStatus={statuses?.opencode ?? null}
              onPatch={patchSettings}
              onResetSection={() => resetSection('brain')}
              onToast={pushToast}
            />
          )}
          {tab === 'twitch' && (
            <TwitchTab
              settings={settings}
              twitchStatus={twitchStatus ?? null}
              onPatch={patchSettings}
              onResetSection={() => resetSection('twitch')}
              onToast={pushToast}
            />
          )}
          {tab === 'obs' && <ObsTab settings={settings} onPatch={patchSettings} onToast={pushToast} />}
          {tab === 'memory' && (
            <MemoryTab
              memory={memory}
              stats={memoryStats}
              onAdd={addMemory}
              onDelete={deleteMemory}
              onClearAll={clearAllMemory}
              onClearHistory={clearHistory}
            />
          )}
          {tab === 'github' && (
            <GithubTab
              settings={settings}
              status={statuses?.github ?? null}
              projectRoot={projectRoot}
              onPatch={patchSettings}
              onRefreshStatus={refreshGithubStatus}
              onResetSection={() => resetSection('github')}
              onToast={pushToast}
            />
          )}
        </div>
      </main>

      {confirm && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className={`modal${confirm.danger === 'high' ? ' danger' : ''}`}>
            <div className="modal-head">
              <div className="modal-icon">{confirm.danger === 'high' ? '⚠️' : '🛡️'}</div>
              <div>
                <div className="modal-tool">{confirm.tool}</div>
                <h2>{confirm.title}</h2>
              </div>
            </div>
            <pre className="modal-description">{confirm.description}</pre>
            <details className="modal-args">
              <summary>Аргументы вызова</summary>
              <pre>{JSON.stringify(confirm.args, null, 2)}</pre>
            </details>
            <div className="modal-actions">
              <button type="button" data-action="deny" className="btn btn-secondary" onClick={() => void window.bijou.respondConfirm(confirm.id, false)}>
                Отклонить
              </button>
              <button
                type="button"
                data-action="approve"
                className={`btn ${confirm.danger === 'high' ? 'btn-danger' : 'btn-primary'}`}
                onClick={() => void window.bijou.respondConfirm(confirm.id, true)}
              >
                {confirm.danger === 'high' ? 'Понимаю риск — разрешить' : 'Разрешить'}
              </button>
            </div>
            <div className="modal-note">Через 3 минуты запрос автоматически будет отклонён. Биджу не сможет выполнить действие без вашего согласия.</div>
          </div>
        </div>
      )}

      <div className="toast-stack">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.kind}`}>
            <span className="toast-icon">{toast.kind === 'ok' ? '✓' : toast.kind === 'error' ? '✕' : toast.kind === 'warn' ? '!' : 'i'}</span>
            <span>{toast.text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
