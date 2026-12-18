import type { BrainProvider, Settings } from './types'

export interface EdgeVoiceOption {
  id: string
  label: string
  gender: 'female' | 'male'
}

export const EDGE_VOICES: EdgeVoiceOption[] = [
  { id: 'ru-RU-SvetlanaNeural', label: 'Светлана — живая, энергичная', gender: 'female' },
  { id: 'ru-RU-DariyaNeural', label: 'Дарья — мягкая, спокойная', gender: 'female' },
  { id: 'ru-RU-DmitryNeural', label: 'Дмитрий — уверенный', gender: 'male' }
]

export const PIPER_VOICES = [
  { id: 'irina', label: 'Ирина — женский, мягкий (рекомендуется)' },
  { id: 'denis', label: 'Денис — мужской' },
  { id: 'dmitri', label: 'Дмитрий — мужской, низкий' },
  { id: 'ruslan', label: 'Руслан — мужской' }
]

export const SILERO_SPEAKERS = [
  { id: 'baya', label: 'Baya (женский)' },
  { id: 'kseniya', label: 'Kseniya (женский)' },
  { id: 'xenia', label: 'Xenia (женский)' },
  { id: 'eugene', label: 'Eugene (мужской)' },
  { id: 'aidar', label: 'Aidar (мужской)' }
]

export const WHISPER_MODELS = [
  { id: 'tiny', label: 'tiny — самый быстрый (~75 МБ)' },
  { id: 'base', label: 'base — быстрый (~145 МБ)' },
  { id: 'small', label: 'small — баланс для русского (~480 МБ)' },
  { id: 'medium', label: 'medium — точнее, но медленнее (~1.5 ГБ)' }
]

export interface ProviderPreset {
  id: BrainProvider
  label: string
  description: string
  defaults: { baseUrl: string; model: string; apiKey?: string }
  needsKey: boolean
  supportsTools: boolean
}

export const PROVIDER_PRESETS: Record<BrainProvider, ProviderPreset> = {
  demo: {
    id: 'demo',
    label: 'Демо-режим (без API)',
    description: 'Локальные шутливые ответы-заглушки. Позволяет сразу проверить голос, анимации и Twitch-пайплайн.',
    defaults: { baseUrl: '', model: 'demo' },
    needsKey: false,
    supportsTools: false
  },
  openai: {
    id: 'openai',
    label: 'OpenAI / совместимый API',
    description: 'Любой OpenAI-совместимый endpoint: OpenAI, DeepSeek, LM Studio, vLLM, Groq и т.д.',
    defaults: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    needsKey: true,
    supportsTools: true
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (локально)',
    description: 'Локальные модели через Ollama. Ключ не нужен, нужен запущенный ollama serve.',
    defaults: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', apiKey: 'ollama' },
    needsKey: false,
    supportsTools: true
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'Сотни моделей через единый OpenAI-совместимый API OpenRouter.',
    defaults: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
    needsKey: true,
    supportsTools: true
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode CLI (агент)',
    description: 'OpenCode как мозг и исполнитель: отвечает от лица Биджу, а для действий на ПК строит план из инструментов Bijou (Проводник, скриншоты, файлы, PowerShell, opencode_task) с подтверждениями.',
    defaults: { baseUrl: '', model: '' },
    needsKey: false,
    supportsTools: true
  }
}

export const DEFAULT_SETTINGS: Settings = {
  avatar: {
    modelPath: '',
    alwaysOnTop: true,
    clickThrough: true,
    scale: 1,
    chromaMode: false,
    chromaColor: '#00ff00',
    subtitles: true,
    idleAnimations: true,
    proceduralMouth: true
  },
  voice: {
    ttsEnabled: true,
    ttsEngine: 'piper',
    piperVoice: 'irina',
    micDeviceId: 'auto',
    edgeVoice: 'ru-RU-SvetlanaNeural',
    edgeRate: '+0%',
    edgePitch: '+0Hz',
    edgeVolume: '+0%',
    sileroSpeaker: 'baya',
    sileroSampleRate: 48000,
    sttEngine: 'local',
    whisperModel: 'small',
    whisperDevice: 'auto',
    whisperComputeType: 'int8',
    sttLanguage: 'ru',
    pythonPath: '',
    openaiSttBaseUrl: 'https://api.openai.com/v1',
    openaiSttApiKey: '',
    openaiSttModel: 'whisper-1'
  },
  brain: {
    provider: 'demo',
    baseUrl: '',
    apiKey: '',
    model: 'demo',
    temperature: 0.9,
    maxTokens: 420,
    personaName: 'Биджу',
    extraPrompt: '',
    opencodePath: '',
    opencodeModel: '',
    pcEngine: 'builtin',
    toolsEnabled: true,
    autoApproveSafe: true,
    opencodeAutoApprove: false,
    historyTurns: 16
  },
  twitch: {
    enabled: false,
    channel: '',
    minLength: 2,
    maxLength: 220,
    cooldownSec: 6,
    userCooldownSec: 25,
    ignoreCommands: true,
    ignoreBots: true,
    blockedWords: [],
    blockedUsers: [],
    speakReplies: true,
    maxQueue: 4,
    mentionViewer: true
  },
  github: {
    autoSync: false,
    intervalMinutes: 30,
    repoDir: '',
    remote: 'origin',
    branch: 'main',
    commitPrefix: 'chore(autosync)'
  }
}

export function cloneDefaults(): Settings {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings
}
