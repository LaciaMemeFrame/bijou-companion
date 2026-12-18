import { safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { cloneDefaults } from '@shared/defaults'
import type { DeepPartial, Settings } from '@shared/types'

const SECRET_PATHS = [
  ['brain', 'apiKey'],
  ['voice', 'openaiSttApiKey']
] as const

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function deepMerge<T>(base: T, patch: DeepPartial<T> | Record<string, unknown> | undefined): T {
  if (!isPlainObject(patch)) return base
  const out: Record<string, unknown> = { ...(isPlainObject(base) ? base : {}) }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const current = out[key]
    if (Array.isArray(value)) {
      out[key] = [...value]
    } else if (isPlainObject(value) && isPlainObject(current)) {
      out[key] = deepMerge(current, value)
    } else if (isPlainObject(value) && current === undefined) {
      out[key] = deepMerge({}, value)
    } else {
      out[key] = value
    }
  }
  return out as T
}

function clampNumber(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function normalizeSettings(s: Settings): Settings {
  const def = cloneDefaults()
  s.avatar.scale = clampNumber(s.avatar.scale, def.avatar.scale, 0.35, 3)
  s.avatar.chromaColor = /^#[0-9a-fA-F]{6}$/.test(s.avatar.chromaColor) ? s.avatar.chromaColor.toLowerCase() : '#00ff00'
  s.avatar.modelPath = String(s.avatar.modelPath || '')
  s.voice.piperVoice = String(s.voice.piperVoice || 'irina')
  s.voice.micDeviceId = String(s.voice.micDeviceId || 'auto')
  s.voice.edgeRate = String(s.voice.edgeRate || '+0%')
  s.voice.edgePitch = String(s.voice.edgePitch || '+0Hz')
  s.voice.edgeVolume = String(s.voice.edgeVolume || '+0%')
  s.voice.sileroSampleRate = s.voice.sileroSampleRate === 24000 ? 24000 : 48000
  s.brain.temperature = clampNumber(s.brain.temperature, def.brain.temperature, 0, 2)
  s.brain.maxTokens = Math.round(clampNumber(s.brain.maxTokens, def.brain.maxTokens, 64, 4096))
  s.brain.historyTurns = Math.round(clampNumber(s.brain.historyTurns, def.brain.historyTurns, 0, 60))
  s.twitch.channel = String(s.twitch.channel || '').trim().replace(/^#/, '').toLowerCase()
  s.twitch.minLength = Math.round(clampNumber(s.twitch.minLength, def.twitch.minLength, 0, 1000))
  s.twitch.maxLength = Math.round(clampNumber(s.twitch.maxLength, def.twitch.maxLength, 5, 500))
  s.twitch.cooldownSec = clampNumber(s.twitch.cooldownSec, def.twitch.cooldownSec, 0, 600)
  s.twitch.userCooldownSec = clampNumber(s.twitch.userCooldownSec, def.twitch.userCooldownSec, 0, 3600)
  s.twitch.maxQueue = Math.round(clampNumber(s.twitch.maxQueue, def.twitch.maxQueue, 1, 50))
  s.twitch.blockedWords = (s.twitch.blockedWords || []).map((w) => String(w).trim()).filter(Boolean)
  s.twitch.blockedUsers = (s.twitch.blockedUsers || []).map((w) => String(w).trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
  s.github.intervalMinutes = Math.round(clampNumber(s.github.intervalMinutes, def.github.intervalMinutes, 5, 1440))
  s.github.remote = String(s.github.remote || 'origin').trim() || 'origin'
  s.github.branch = String(s.github.branch || 'main').trim() || 'main'
  return s
}

export class SettingsStore {
  private settings: Settings
  private file: string
  private saveTimer: NodeJS.Timeout | null = null
  private listeners = new Set<(settings: Settings) => void>()

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'settings.json')
    this.settings = this.load()
  }

  private decryptSecret(value: string): string {
    if (!value || !value.startsWith('enc:')) return value
    try {
      if (!safeStorage.isEncryptionAvailable()) return ''
      return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'))
    } catch {
      return ''
    }
  }

  private encryptSecret(value: string): string {
    if (!value) return ''
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return 'enc:' + safeStorage.encryptString(value).toString('base64')
      }
    } catch {
      /* fall back to plain (still outside the repo) */
    }
    return value
  }

  private load(): Settings {
    const defaults = cloneDefaults()
    try {
      if (!existsSync(this.file)) return defaults
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>
      for (const [section, key] of SECRET_PATHS) {
        const sec = raw[section]
        if (isPlainObject(sec) && typeof sec[key] === 'string') {
          sec[key] = this.decryptSecret(sec[key] as string)
        }
      }
      const merged = deepMerge(defaults, raw)
      const rawVoice = isPlainObject(raw.voice) ? raw.voice : null
      // v0.1 defaulted to Edge-TTS, which proved slow/unstable on some networks. Existing profiles that never
      // knew about piperVoice are migrated once to the local Piper engine (the chosen voice is still available in UI).
      if (rawVoice && rawVoice.piperVoice === undefined && merged.voice.ttsEngine === 'edge') {
        merged.voice.ttsEngine = 'piper'
      }
      return normalizeSettings(merged)
    } catch {
      return defaults
    }
  }

  private serialize(): string {
    const copy = structuredClone(this.settings) as unknown as Record<string, Record<string, unknown>>
    for (const [section, key] of SECRET_PATHS) {
      const sec = copy[section]
      if (sec && typeof sec[key] === 'string') sec[key] = this.encryptSecret(sec[key] as string)
    }
    return JSON.stringify(copy, null, 2)
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.saveNow(), 250)
  }

  saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      writeFileSync(tmp, this.serialize(), 'utf8')
      renameSync(tmp, this.file)
    } catch (error) {
      console.error('[settings] save failed:', error)
    }
  }

  get(): Settings {
    return structuredClone(this.settings)
  }

  onChange(listener: (settings: Settings) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  update(patch: DeepPartial<Settings>): Settings {
    const merged = deepMerge(this.settings, patch as Record<string, unknown>)
    this.settings = normalizeSettings(merged)
    this.scheduleSave()
    const snapshot = this.get()
    for (const listener of this.listeners) listener(snapshot)
    return snapshot
  }

  resetSection(section: keyof Settings): Settings {
    const defaults = cloneDefaults()
    const next = { ...this.settings, [section]: defaults[section] }
    this.settings = normalizeSettings(next as Settings)
    this.scheduleSave()
    const snapshot = this.get()
    for (const listener of this.listeners) listener(snapshot)
    return snapshot
  }
}
