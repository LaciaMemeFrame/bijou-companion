export type Emotion = 'neutral' | 'joy' | 'sarcasm' | 'smirk' | 'surprised' | 'sleepy'

export const EMOTIONS: Emotion[] = ['neutral', 'joy', 'sarcasm', 'smirk', 'surprised', 'sleepy']

export const EMOTION_LABELS: Record<Emotion, string> = {
  neutral: 'Спокойствие',
  joy: 'Радость',
  sarcasm: 'Сарказм',
  smirk: 'Ухмылка',
  surprised: 'Удивление',
  sleepy: 'Сонливость'
}

export const EMOTION_EMOJI: Record<Emotion, string> = {
  neutral: '🙂',
  joy: '😄',
  sarcasm: '😏',
  smirk: '😼',
  surprised: '😲',
  sleepy: '😴'
}

export type TtsEngine = 'piper' | 'edge' | 'silero'
export type SttEngine = 'local' | 'openai'
export type BrainProvider = 'demo' | 'openai' | 'ollama' | 'openrouter' | 'opencode'
export type PcEngine = 'builtin' | 'opencode'
export type ChatSource = 'local' | 'twitch' | 'system'
export type WhisperDevice = 'auto' | 'cpu' | 'cuda'

export interface AvatarSettings {
  /** Absolute or relative path to a .glb/.gltf/.fbx/.vrm. Empty = auto-detect in assets/model. */
  modelPath: string
  alwaysOnTop: boolean
  clickThrough: boolean
  scale: number
  chromaMode: boolean
  chromaColor: string
  subtitles: boolean
  idleAnimations: boolean
  proceduralMouth: boolean
}

export interface VoiceSettings {
  ttsEnabled: boolean
  ttsEngine: TtsEngine
  /** Local Piper voice id: irina | denis | dmitri | ruslan. */
  piperVoice: string
  /** Microphone deviceId or 'auto' (skips silent virtual cables when possible). */
  micDeviceId: string
  edgeVoice: string
  edgeRate: string
  edgePitch: string
  edgeVolume: string
  sileroSpeaker: string
  sileroSampleRate: number
  sttEngine: SttEngine
  whisperModel: string
  whisperDevice: WhisperDevice
  whisperComputeType: string
  sttLanguage: string
  pythonPath: string
  openaiSttBaseUrl: string
  openaiSttApiKey: string
  openaiSttModel: string
}

export interface BrainSettings {
  provider: BrainProvider
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  personaName: string
  extraPrompt: string
  opencodePath: string
  opencodeModel: string
  pcEngine: PcEngine
  toolsEnabled: boolean
  autoApproveSafe: boolean
  opencodeAutoApprove: boolean
  historyTurns: number
}

export interface TwitchSettings {
  enabled: boolean
  channel: string
  minLength: number
  maxLength: number
  cooldownSec: number
  userCooldownSec: number
  ignoreCommands: boolean
  ignoreBots: boolean
  blockedWords: string[]
  blockedUsers: string[]
  speakReplies: boolean
  maxQueue: number
  mentionViewer: boolean
}

export interface GithubSettings {
  autoSync: boolean
  intervalMinutes: number
  repoDir: string
  remote: string
  branch: string
  commitPrefix: string
}

export interface Settings {
  avatar: AvatarSettings
  voice: VoiceSettings
  brain: BrainSettings
  twitch: TwitchSettings
  github: GithubSettings
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U> ? U[] : T[K] extends object ? DeepPartial<T[K]> : T[K]
}

export interface ModelInspection {
  found: boolean
  path: string | null
  fileName: string | null
  format: string | null
  bytes: number
  error: string | null
  nodeCount: number
  meshCount: number
  materialCount: number
  textureCount: number
  triangleCount: number
  vertexCount: number
  skins: { name: string; jointCount: number; joints: string[] }[]
  animations: { name: string; duration: number; channels: number }[]
  morphTargets: { mesh: string; names: string[] }[]
  meshNames: string[]
  rigMode: 'skeletal-morph' | 'procedural-virtual-rig' | 'unknown'
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
  notes: string[]
  license: string | null
  attribution: string | null
}

export interface ModelResource {
  uri: string
  data: Uint8Array
  mime: string
}

export interface ModelPayload {
  ok: boolean
  error?: string
  format?: 'glb' | 'gltf' | 'fbx'
  fileName?: string
  data?: Uint8Array
  /** External buffers/images for .gltf (resolved relative to the model directory by main). */
  resources?: ModelResource[]
  inspection: ModelInspection
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  source: ChatSource
  author?: string
  emotion?: Emotion
  ts: number
  pending?: boolean
  error?: boolean
}

export interface MemoryFact {
  id: string
  text: string
  createdAt: number
  lastUsedAt: number
  source: string
}

export interface MemoryStats {
  facts: number
  messages: number
}

export interface ConfirmRequest {
  id: string
  tool: string
  title: string
  description: string
  args: Record<string, unknown>
  risk: 'safe' | 'confirm'
  danger?: 'low' | 'medium' | 'high'
}

export interface SpeakPayload {
  id: string
  text: string
  emotion: Emotion
  audio: Uint8Array | null
  mime: string
  source: ChatSource
}

export interface AvatarState {
  overlayVisible: boolean
  chromaMode: boolean
  alwaysOnTop: boolean
  clickThrough: boolean
  scale: number
  overlayReady: boolean
  chromaColor: string
  subtitles: boolean
  proceduralMouth: boolean
  idleAnimations: boolean
}

export interface VoiceStatus {
  sidecarState: 'stopped' | 'starting' | 'ready' | 'error'
  pythonPath: string | null
  engines: {
    piper?: boolean
    edge?: boolean
    silero?: boolean
    fasterWhisper?: boolean
  }
  error: string | null
  sttReady: boolean
}

export interface BrainStatus {
  provider: BrainProvider
  ready: boolean
  detail: string
}

export interface TwitchStatus {
  state: 'disconnected' | 'connecting' | 'connected' | 'error'
  channel: string
  detail: string
  queued: number
  lastMessageAt: number | null
}

export interface GithubStatus {
  ghAvailable: boolean
  ghVersion: string | null
  authenticated: boolean
  account: string | null
  repoDir: string
  branch: string | null
  remote: string | null
  lastCommit: string | null
  dirty: number
  ahead: number
  error: string | null
}

export interface OpencodeStatus {
  available: boolean
  path: string | null
  version: string | null
  error: string | null
}

export interface Statuses {
  brain: BrainStatus
  voice: VoiceStatus
  twitch: TwitchStatus
  github: GithubStatus
  opencode: OpencodeStatus
}

export interface BootstrapData {
  settings: Settings
  avatarState: AvatarState
  model: ModelInspection
  statuses: Statuses
  history: ChatMessage[]
  memory: MemoryFact[]
  memoryStats: MemoryStats
  projectRoot: string
  version: string
}

export interface OverlayInit {
  settings: Settings
  avatarState: AvatarState
  model: ModelPayload
}

export interface TestResult {
  ok: boolean
  detail: string
  latencyMs?: number
  models?: string[]
}

export interface TwitchIncoming {
  id: string
  channel: string
  author: string
  text: string
  color: string | null
  mod: boolean
  subscriber: boolean
  broadcaster: boolean
  bot: boolean
  firstMessage: boolean
  ts: number
}

export interface ToolActivity {
  phase: 'start' | 'done' | 'denied' | 'error'
  tool: string
  detail: string
  ok?: boolean
}
