import { app, dialog, globalShortcut, ipcMain, Menu, nativeImage, session, shell, Tray } from 'electron'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { IPC } from '@shared/ipc'
import { cloneDefaults, PROVIDER_PRESETS } from '@shared/defaults'
import type {
  AvatarState,
  BootstrapData,
  ModelInspection,
  OpencodeStatus,
  Settings,
  Statuses,
  TestResult,
  VoiceStatus
} from '@shared/types'
import type { ModelUpdateResult, SyncResult } from '@shared/api'
import { buildModelPayload, inspectConfiguredModel } from './model'
import { getDevRoot, getOpencodeDefaultPath } from './paths'
import { SettingsStore } from './settings'
import { WindowManager } from './windows'
import { BrainService } from './services/brain'
import { ChatService } from './services/chat'
import { ConfirmService } from './services/confirm'
import { GithubService } from './services/github'
import { MemoryService } from './services/memory'
import { OpencodeService } from './services/opencode'
import { TwitchService } from './services/twitch'
import { VoiceService } from './services/voice'
import { runSmokeTest } from './smoke'

const log = (scope: string, line: unknown): void => {
  console.log(`[${scope}]`, line)
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.setName('Bijou Companion')
const userDataDir = process.env.BIJOU_USER_DATA ? resolve(process.env.BIJOU_USER_DATA) : join(app.getPath('appData'), 'bijou-companion')
app.setPath('userData', userDataDir)

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

let settingsStore: SettingsStore
let memory: MemoryService
let windows: WindowManager
let voice: VoiceService
let opencode: OpencodeService
let brain: BrainService
let confirm: ConfirmService
let twitch: TwitchService
let chat: ChatService
let github: GithubService
let tray: Tray | null = null
let lastModel: ModelInspection
let lastOverlayReport: Record<string, unknown> = {}
let quitting = false

let previousSettings: Settings

function brainStatus(): Statuses['brain'] {
  const b = settingsStore.get().brain
  if (b.provider === 'demo') return { provider: 'demo', ready: true, detail: 'Демо-режим: ответы без API' }
  if (b.provider === 'opencode') {
    return { provider: 'opencode', ready: opencode.statusCache?.available ?? false, detail: opencode.statusCache?.version || 'Проверьте OpenCode CLI' }
  }
  const needsKey = PROVIDER_PRESETS[b.provider].needsKey
  const ready = Boolean(b.baseUrl.trim() && b.model.trim() && (!needsKey || b.apiKey.trim()))
  const detail = !b.baseUrl.trim()
    ? 'Не указан base URL'
    : !b.model.trim()
      ? 'Не указана модель'
      : needsKey && !b.apiKey.trim()
        ? 'Не указан API-ключ'
        : `${b.model} @ ${b.baseUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '')}`
  return { provider: b.provider, ready, detail }
}

async function collectStatuses(): Promise<Statuses> {
  const [githubStatus, opencodeStatus] = await Promise.all([github.status(), opencode.status()])
  opencode.statusCache = opencodeStatus
  return {
    brain: brainStatus(),
    voice: voice.status(),
    twitch: twitch.status(),
    github: githubStatus,
    opencode: opencodeStatus
  }
}

function emitVoiceStatus(status: VoiceStatus): void {
  log('voice-status', `state=${status.sidecarState} engines=${JSON.stringify(status.engines)} sttReady=${status.sttReady}`)
  if (windows) windows.toPanel(IPC.evStatus, { voice: status })
}

function emitTwitchStatus(status: ReturnType<TwitchService['status']>): void {
  if (windows) windows.toPanel(IPC.evTwitchStatus, status)
}

function modelUpdateResult(settings: Settings): ModelUpdateResult {
  return {
    settings,
    model: lastModel,
    avatarState: windows.avatarState()
  }
}

function refreshModel(): ModelInspection {
  const settings = settingsStore.get()
  lastModel = inspectConfiguredModel(settings.avatar.modelPath)
  return lastModel
}

function registerIpc(): void {
  ipcMain.handle(IPC.bootstrap, async (): Promise<BootstrapData> => {
    const settings = settingsStore.get()
    return {
      settings,
      avatarState: windows.avatarState(),
      model: lastModel,
      statuses: await collectStatuses(),
      history: memory.getMessages(200),
      memory: memory.getFacts(),
      memoryStats: memory.stats(),
      projectRoot: getDevRoot(),
      version: app.getVersion()
    }
  })

  ipcMain.handle(IPC.settingsUpdate, (_event, patch: Record<string, unknown>): ModelUpdateResult => {
    const next = settingsStore.update(patch)
    return modelUpdateResult(next)
  })

  ipcMain.handle(IPC.settingsResetSection, (_event, section: keyof Settings): ModelUpdateResult => {
    const allowed: (keyof Settings)[] = ['avatar', 'voice', 'brain', 'twitch', 'github']
    const key = allowed.includes(section) ? section : 'brain'
    const next = settingsStore.resetSection(key)
    return modelUpdateResult(next)
  })

  ipcMain.handle(IPC.chooseModelFile, async (): Promise<string | null> => {
    const result = await dialog.showOpenDialog(windows.panel ?? undefined!, {
      title: 'Выберите 3D-модель',
      properties: ['openFile'],
      filters: [{ name: '3D-модели', extensions: ['glb', 'gltf', 'fbx', 'vrm'] }]
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  ipcMain.handle(IPC.modelResetPath, (): ModelUpdateResult => {
    const next = settingsStore.update({ avatar: { modelPath: '' } })
    return modelUpdateResult(next)
  })

  ipcMain.handle(IPC.modelInspect, (): ModelInspection => refreshModel())

  ipcMain.handle(IPC.getModelPayload, () => {
    return buildModelPayload(settingsStore.get().avatar.modelPath)
  })

  ipcMain.on(IPC.overlayReady, (): void => {
    windows.markOverlayReady()
  })

  ipcMain.on(IPC.overlaySetInteractive, (_event, interactive: unknown): void => {
    windows.setInteractive(interactive === true)
  })

  ipcMain.handle(IPC.overlayBeginDrag, (): { x: number; y: number } => windows.overlayBeginDrag())

  ipcMain.on(IPC.overlaySetPosition, (_event, x: unknown, y: unknown): void => {
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) windows.overlaySetPosition(x, y)
  })

  ipcMain.handle(IPC.overlaySetScale, (_event, scale: unknown): number => {
    const value = typeof scale === 'number' && Number.isFinite(scale) ? scale : 1
    const clamped = Math.max(0.35, Math.min(3, value))
    settingsStore.update({ avatar: { scale: Number(clamped.toFixed(3)) } })
    return clamped
  })

  ipcMain.on(IPC.overlayFocusPanel, (): void => windows.focusPanel())

  ipcMain.on(IPC.overlaySpeechEnded, (_event, id: unknown): void => {
    if (typeof id === 'string') chat.handleSpeechEnded(id)
  })

  ipcMain.on(IPC.overlayReportModel, (_event, info: Record<string, unknown>): void => {
    lastOverlayReport = info && typeof info === 'object' ? info : {}
    log('overlay', `model report: ${JSON.stringify({ loaded: info?.loaded, format: info?.format, error: info?.error })}`)
    if (lastModel && lastModel.format === 'fbx' && info?.loaded && !info?.error) {
      lastModel = {
        ...lastModel,
        rigMode: info.rigMode === 'skeletal-morph' ? 'skeletal-morph' : 'procedural-virtual-rig',
        meshCount: Number(info.meshCount ?? lastModel.meshCount),
        morphTargets: Array.isArray(info.morphTargets) ? (info.morphTargets as ModelInspection['morphTargets']) : lastModel.morphTargets,
        animations: Array.isArray(info.animations) ? (info.animations as ModelInspection['animations']) : lastModel.animations,
        skins: Array.isArray(info.skins) ? (info.skins as ModelInspection['skins']) : lastModel.skins
      }
      windows.toPanel(IPC.evModelChanged, lastModel)
    }
  })

  ipcMain.handle(IPC.overlaySetVisibility, (_event, visible: unknown): AvatarState => {
    return windows.setOverlayVisible(visible === true)
  })

  ipcMain.handle(IPC.chatSend, (_event, text: unknown): void => {
    if (typeof text === 'string') chat.handleLocalMessage(text)
  })

  ipcMain.handle(IPC.chatStopSpeech, (): void => chat.stopSpeech())

  ipcMain.handle(IPC.chatClearHistory, (): void => {
    memory.clearMessages()
    chat.stopSpeech()
    windows.toPanel(IPC.evToast, { kind: 'ok', text: 'История чата очищена', ts: Date.now() })
  })

  ipcMain.handle(IPC.chatEmotion, (_event, emotion: unknown): void => chat.showEmotion(emotion))

  ipcMain.handle(IPC.chatAction, (_event, action: unknown): void => chat.showAction(action))

  ipcMain.handle(IPC.voiceTestTts, (_event, text: unknown) => chat.previewVoice(typeof text === 'string' ? text : 'Привет! Это тест моего голоса.'))

  ipcMain.handle(IPC.voiceTranscribe, (_event, audio: unknown, mime: unknown) => {
    const bytes = audio instanceof Uint8Array ? audio : audio instanceof ArrayBuffer ? new Uint8Array(audio) : new Uint8Array(0)
    return chat.transcribe(bytes, typeof mime === 'string' ? mime : 'audio/wav')
  })

  ipcMain.handle(IPC.voiceStatus, () => voice.status())

  ipcMain.handle(IPC.voicePing, async () => {
    const status = await voice.ping()
    emitVoiceStatus(status)
    return status
  })

  ipcMain.handle(IPC.brainTest, async (): Promise<TestResult> => {
    const result = await chat.testBrain()
    windows.toPanel(IPC.evStatus, { brain: brainStatus() })
    return result
  })

  ipcMain.handle(IPC.twitchConnect, async (): Promise<void> => {
    const s = settingsStore.get()
    if (!s.twitch.channel.trim()) {
      windows.toPanel(IPC.evToast, { kind: 'warn', text: 'Сначала укажите канал Twitch', ts: Date.now() })
      return
    }
    if (!s.twitch.enabled) settingsStore.update({ twitch: { enabled: true } })
    else await chat.connectTwitch()
  })

  ipcMain.handle(IPC.twitchDisconnect, (): void => {
    const s = settingsStore.get()
    if (s.twitch.enabled) settingsStore.update({ twitch: { enabled: false } })
    else chat.disconnectTwitch()
  })

  ipcMain.handle(IPC.twitchSimulate, (_event, text: unknown, author: unknown): void => {
    const clean = typeof text === 'string' ? text.trim() : ''
    if (!clean) return
    chat.simulateTwitch(clean, typeof author === 'string' && author.trim() ? author.trim() : 'ТестовыйЗритель')
  })

  ipcMain.handle(IPC.confirmRespond, (_event, id: unknown, approved: unknown): void => {
    if (typeof id === 'string') confirm.resolve(id, approved === true)
  })

  ipcMain.handle(IPC.memoryAdd, (_event, text: unknown) => {
    if (typeof text === 'string') memory.addFact(text, 'manual')
    return memory.getFacts()
  })

  ipcMain.handle(IPC.memoryDelete, (_event, id: unknown) => {
    if (typeof id === 'string') memory.deleteFact(id)
    return memory.getFacts()
  })

  ipcMain.handle(IPC.memoryClearAll, () => {
    const stats = memory.clearAll()
    return { facts: memory.getFacts(), stats }
  })

  ipcMain.handle(IPC.githubStatus, () => github.status())

  ipcMain.handle(IPC.githubSync, async (_event, message: unknown): Promise<SyncResult> => {
    const result = await github.sync(typeof message === 'string' ? message : undefined)
    windows.toPanel(IPC.evToast, {
      kind: result.ok ? 'ok' : 'error',
      text: result.ok ? `GitHub: ${result.detail}` : `GitHub: ${result.detail}`,
      ts: Date.now()
    })
    return result
  })

  ipcMain.handle(IPC.opencodeStatus, async (): Promise<OpencodeStatus> => {
    const status = await opencode.status()
    opencode.statusCache = status
    windows.toPanel(IPC.evStatus, { opencode: status, brain: brainStatus() })
    return status
  })

  ipcMain.handle(IPC.opencodeTest, async (_event, prompt: unknown): Promise<TestResult> => {
    const text = typeof prompt === 'string' && prompt.trim() ? prompt.trim() : 'Ответь одним словом: работает'
    const started = Date.now()
    const res = await opencode.run(text, { title: 'Bijou OpenCode test', autoApprove: false, timeoutMs: 120_000 })
    return {
      ok: res.ok,
      detail: res.ok ? `OpenCode ответил за ${((Date.now() - started) / 1000).toFixed(1)} с: «${res.text.slice(0, 160)}»` : res.error || 'OpenCode не ответил',
      latencyMs: Date.now() - started
    }
  })

  ipcMain.on(IPC.appQuit, (): void => quitApp())

  ipcMain.handle(IPC.appOpenExternal, async (_event, url: unknown): Promise<void> => {
    if (typeof url === 'string') {
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') await shell.openExternal(parsed.toString())
      } catch {
        /* ignore */
      }
    }
  })
}

function trayIconPath(): string {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'tray.png'), join(process.resourcesPath, 'icon.png')]
    : [join(getDevRoot(), 'build', 'tray.png'), join(getDevRoot(), 'build', 'icon.png')]
  return candidates.find((c) => existsSync(c)) ?? candidates[0]
}

function setupTray(): void {
  try {
    let image = nativeImage.createFromPath(trayIconPath())
    if (image.isEmpty()) return
    image = image.resize({ width: 16, height: 16 })
    tray = new Tray(image)
    tray.setToolTip('Bijou Companion')
    const rebuild = (): void => {
      if (!tray) return
      const state = windows.avatarState()
      const menu = Menu.buildFromTemplate([
        { label: 'Открыть панель Bijou', click: () => windows.focusPanel() },
        { type: 'separator' },
        {
          label: 'Показывать аватар на рабочем столе',
          type: 'checkbox',
          checked: state.overlayVisible,
          click: (item) => {
            windows.setOverlayVisible(item.checked)
            rebuild()
          }
        },
        {
          label: 'OBS-режим (хромакей)',
          type: 'checkbox',
          checked: state.chromaMode,
          click: (item) => settingsStore.update({ avatar: { chromaMode: item.checked } })
        },
        { type: 'separator' },
        {
          label: 'Поздороваться голосом',
          click: () => {
            windows.setOverlayVisible(true)
            chat.handleLocalMessage('Привет, Биджу! Как дела?')
          }
        },
        { type: 'separator' },
        { label: 'Выход', click: () => quitApp() }
      ])
      tray.setContextMenu(menu)
    }
    tray.on('click', () => windows.focusPanel())
    tray.on('double-click', () => windows.focusPanel())
    settingsStore.onChange(() => rebuild())
    rebuild()
  } catch (error) {
    log('tray', `failed: ${String(error)}`)
  }
}

function quitApp(): void {
  if (quitting) return
  quitting = true
  try {
    windows?.prepareQuit()
    settingsStore?.saveNow()
    memory?.saveNow()
    chat?.dispose()
    voice?.stop()
    twitch?.stop()
    github?.stop()
    confirm?.dispose()
    globalShortcut.unregisterAll()
    tray?.destroy()
    tray = null
  } catch (error) {
    log('quit', error)
  }
  app.quit()
}

async function init(): Promise<void> {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media')
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media')

  settingsStore = new SettingsStore(userDataDir)
  previousSettings = settingsStore.get()
  lastModel = refreshModel()
  memory = new MemoryService(userDataDir)
  windows = new WindowManager(() => settingsStore.get(), (line) => log('windows', line))

  confirm = new ConfirmService(windows)
  voice = new VoiceService(userDataDir, () => settingsStore.get(), (line) => log('voice', line))
  voice.setStatusListener(emitVoiceStatus)
  opencode = new OpencodeService(() => settingsStore.get(), (line) => log('opencode', line))
  brain = new BrainService(() => settingsStore.get(), opencode, (line) => log('brain', line))

  let chatRef: ChatService | null = null
  twitch = new TwitchService(
    (incoming) => chatRef?.handleTwitchIncoming(incoming),
    (status) => emitTwitchStatus(status),
    () => chatRef?.queueLength() ?? 0
  )
  github = new GithubService(
    () => settingsStore.get(),
    (line) => log('github', line),
    (result) => windows.toPanel(IPC.evToast, { kind: result.ok ? 'ok' : 'error', text: `Автосинхронизация GitHub: ${result.detail}`, ts: Date.now() })
  )
  chat = new ChatService(settingsStore, memory, voice, brain, confirm, opencode, twitch, windows, (line) => log('chat', line))
  chatRef = chat

  registerIpc()

  settingsStore.onChange((next) => {
    const prev = previousSettings
    previousSettings = next
    windows.toPanel(IPC.evSettingsChanged, next)
    windows.toOverlay(IPC.evSettingsChanged, next)
    const modelPathChanged = prev.avatar.modelPath !== next.avatar.modelPath
    if (modelPathChanged) {
      const model = refreshModel()
      windows.both(IPC.evModelChanged, model)
    }
    windows.applyOverlaySettings(prev, next)
    windows.broadcastAvatarState()
    windows.toOverlay(IPC.evAvatarState, windows.avatarState())
    if (modelPathChanged) windows.toOverlay(IPC.evReloadAvatar)
    chat.applySettings(prev, next)
    github.refreshAutoSync()
    windows.toPanel(IPC.evStatus, { brain: brainStatus(), voice: voice.status() })
  })

  windows.createPanel()
  windows.createOverlay()
  setupTray()

  const accel = 'CommandOrControl+Alt+Space'
  if (!process.env.BIJOU_SMOKE) {
    // Automated smoke runs must not steal the push-to-talk hotkey from a real running instance.
    try {
      const ok = globalShortcut.register(accel, () => {
        windows.focusPanel()
        windows.toPanel(IPC.evPttToggle)
      })
      if (!ok) log('shortcut', `failed to register ${accel}`)
    } catch (error) {
      log('shortcut', error)
    }
  }

  // Auto-connect Twitch if it was enabled in the previous session.
  const initial = settingsStore.get()
  if (initial.twitch.enabled && initial.twitch.channel) {
    chat.applySettings({ ...initial, twitch: { ...initial.twitch, enabled: false } }, initial)
  }
  github.refreshAutoSync()

  if (process.env.BIJOU_SMOKE) {
    await runSmokeTest({
      app,
      windows,
      chat,
      settingsStore,
      getOverlayReport: () => lastOverlayReport,
      outDir: process.env.BIJOU_SMOKE_OUT || join(getDevRoot(), 'smoke-out'),
      userDataDir,
      opencode,
      github
    })
    return
  }

  // Warm up the Python voice sidecar in the background (does not block startup).
  setTimeout(() => {
    void voice.ping().catch(() => undefined)
  }, 1200)
  void opencode.status().then((status) => {
    opencode.statusCache = status
    windows.toPanel(IPC.evStatus, { opencode: status, brain: brainStatus() })
  })
  void github.status()
}

if (gotLock) {
  app.on('second-instance', () => {
    windows?.focusPanel()
  })

  app.whenReady().then(async () => {
    try {
      await init()
    } catch (error) {
      log('startup', error)
      dialog.showErrorBox('Bijou Companion — ошибка запуска', error instanceof Error ? error.stack || error.message : String(error))
      app.quit()
    }
  })

  app.on('activate', () => {
    windows?.focusPanel()
  })

  app.on('before-quit', () => {
    quitting = true
    windows?.prepareQuit()
    settingsStore?.saveNow()
    memory?.saveNow()
  })

  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
  })

  app.on('window-all-closed', () => {
    if (quitting) app.quit()
  })

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault())
  })
}
