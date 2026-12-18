import type {
  AvatarState,
  BootstrapData,
  ChatMessage,
  ConfirmRequest,
  MemoryFact,
  MemoryStats,
  ModelInspection,
  ModelPayload,
  Settings,
  DeepPartial,
  Statuses,
  TestResult,
  ToolActivity,
  VoiceStatus
} from './types'

export interface ConfirmResolution {
  id: string
  approved: boolean
}

export interface ModelUpdateResult {
  settings: Settings
  model?: ModelInspection
  avatarState?: AvatarState
}

export interface TranscribeResult {
  ok: boolean
  text: string
  error?: string
}

export interface SyncResult {
  ok: boolean
  detail: string
  committed?: boolean
  pushed?: boolean
}

export interface ToastPayload {
  kind: 'info' | 'ok' | 'warn' | 'error'
  text: string
  ts: number
}

export interface BijouApi {
  getBootstrap(): Promise<BootstrapData>
  updateSettings(patch: DeepPartial<Settings>): Promise<ModelUpdateResult>
  resetSection(section: keyof Settings): Promise<ModelUpdateResult>
  chooseModelFile(): Promise<string | null>
  resetModelPath(): Promise<ModelUpdateResult>
  inspectModel(): Promise<ModelInspection>

  // Overlay-only helpers
  getModelPayload(): Promise<ModelPayload>
  overlayReady(): void
  overlaySetInteractive(interactive: boolean): void
  overlayBeginDrag(): Promise<{ x: number; y: number }>
  overlaySetPosition(x: number, y: number): void
  overlaySetScale(scale: number): Promise<number>
  overlayFocusPanel(): void
  overlaySpeechEnded(id: string): void
  overlayReportModel(info: Partial<ModelInspection>): void
  setOverlayVisible(visible: boolean): Promise<AvatarState>

  // Chat / voice / brain
  sendChat(text: string): Promise<void>
  stopSpeech(): Promise<void>
  clearHistory(): Promise<void>
  showEmotion(emotion: string): Promise<void>
  /** Plays a procedural avatar animation: wave | dance | stretch | spin | poke. */
  playAction(action: string): Promise<void>
  testTts(text: string): Promise<{ ok: boolean; error?: string }>
  transcribe(audio: Uint8Array, mime: string): Promise<TranscribeResult>
  pingVoice(): Promise<VoiceStatus>
  testBrain(): Promise<TestResult>

  // Twitch / OBS
  twitchConnect(): Promise<void>
  twitchDisconnect(): Promise<void>
  twitchSimulate(text: string, author?: string): Promise<void>

  // Confirmation
  respondConfirm(id: string, approved: boolean): Promise<void>

  // Memory
  addMemory(text: string): Promise<MemoryFact[]>
  deleteMemory(id: string): Promise<MemoryFact[]>
  clearAllMemory(): Promise<{ facts: MemoryFact[]; stats: MemoryStats }>

  // GitHub / OpenCode
  githubStatus(): Promise<Statuses['github']>
  githubSync(message?: string): Promise<SyncResult>
  opencodeStatus(): Promise<Statuses['opencode']>
  opencodeTest(prompt: string): Promise<TestResult>

  // Misc
  quitApp(): void
  openExternal(url: string): Promise<void>

  /** Subscribe to main-process events. Returns an unsubscribe function. */
  on(channel: string, listener: (payload: unknown) => void): () => void
}

export type {
  AvatarState,
  BootstrapData,
  ChatMessage,
  ConfirmRequest,
  MemoryFact,
  MemoryStats,
  ModelInspection,
  ModelPayload,
  Settings,
  Statuses,
  TestResult,
  ToolActivity,
  VoiceStatus
}
