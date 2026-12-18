import { randomUUID } from 'node:crypto'
import { IPC } from '@shared/ipc'
import type {
  ChatMessage,
  ChatSource,
  Emotion,
  Settings,
  SpeakPayload,
  TestResult,
  ToolActivity,
  TwitchIncoming,
  TwitchStatus
} from '@shared/types'
import { PROVIDER_PRESETS } from '@shared/defaults'
import type { ToastPayload, TranscribeResult } from '@shared/api'
import type { UiBridge } from '../ui'
import type { SettingsStore } from '../settings'
import { BrainService, type BrainHistoryItem } from './brain'
import type { ConfirmService } from './confirm'
import type { MemoryService } from './memory'
import type { OpencodeService } from './opencode'
import { buildSystemPrompt, cleanForSpeech, normalizeEmotion, parseAssistantText, TagStreamFilter } from './persona'
import { normalizeAnimationAction, type ToolRuntime } from './tools'
import type { TwitchService } from './twitch'
import type { VoiceService, SynthesizeOptions } from './voice'

interface RespondInput {
  userText: string
  source: 'local' | 'twitch'
  author?: string
  userMessageId: string
}

interface SpeakJob {
  id: string
  text: string
  emotion: Emotion
  source: ChatSource
  gen: number
  precomputed?: { audio: Uint8Array; mime: string }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const EMOTION_VOICE_DELTAS: Record<Emotion, { rate: number; pitch: number }> = {
  neutral: { rate: 0, pitch: 0 },
  joy: { rate: 6, pitch: 8 },
  sarcasm: { rate: -5, pitch: -6 },
  smirk: { rate: 0, pitch: 3 },
  surprised: { rate: 10, pitch: 12 },
  sleepy: { rate: -15, pitch: -8 }
}

function shiftSigned(value: string, delta: number, unit: string, min: number, max: number): string {
  const parsed = parseInt(value.replace(/[^\-+\d]/g, ''), 10)
  const base = Number.isFinite(parsed) ? parsed : 0
  const next = Math.max(min, Math.min(max, base + delta))
  return `${next >= 0 ? '+' : ''}${next}${unit}`
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text
}

export class ChatService {
  private llmChain: Promise<unknown> = Promise.resolve()
  private twitchQueue: TwitchIncoming[] = []
  private twitchProcessing = false
  private twitchUserLast = new Map<string, number>()
  private lastTwitchResponseAt = 0

  private speechGen = 0
  private speechQueue: SpeakJob[] = []
  private speechWorkerRunning = false
  private currentSpeechId: string | null = null
  private speechDone = new Map<string, (interrupted: boolean) => void>()

  constructor(
    private readonly settings: SettingsStore,
    private readonly memory: MemoryService,
    private readonly voice: VoiceService,
    private readonly brain: BrainService,
    private readonly confirm: ConfirmService,
    private readonly opencode: OpencodeService,
    private readonly twitch: TwitchService,
    private readonly ui: UiBridge,
    private readonly log: (line: string) => void = (line) => console.log('[chat]', line)
  ) {}

  private emitToast(kind: ToastPayload['kind'], text: string): void {
    this.ui.toPanel(IPC.evToast, { kind, text, ts: Date.now() } satisfies ToastPayload)
  }

  private emitSystem(text: string): void {
    const msg: ChatMessage = { id: `sys-${randomUUID()}`, role: 'system', text, source: 'system', ts: Date.now() }
    this.ui.toPanel(IPC.evChatMessage, msg)
  }

  private enqueueLlm<T>(task: () => Promise<T>): Promise<T> {
    const run = this.llmChain.then(task, task)
    this.llmChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  // ───────────────────────────── Local chat ─────────────────────────────

  handleLocalMessage(rawText: string): void {
    const text = rawText.trim()
    if (!text) return
    const settings = this.settings.get()
    const userMessage: ChatMessage = { id: randomUUID(), role: 'user', text, source: 'local', ts: Date.now(), author: settings.brain.personaName }
    this.memory.addMessage(userMessage)
    this.ui.toPanel(IPC.evChatMessage, userMessage)
    this.interruptSpeech()
    if (this.twitchQueue.length) {
      this.twitchQueue = []
      this.twitch.notifyQueueChanged()
    }
    void this.enqueueLlm(() =>
      this.respond({ userText: text, source: 'local', userMessageId: userMessage.id })
    ).catch((error) => this.log(`local response failed: ${String(error)}`))
  }

  private async respond(input: RespondInput): Promise<void> {
    const settings = this.settings.get()
    const id = randomUUID()
    const placeholder: ChatMessage = {
      id,
      role: 'assistant',
      text: '',
      source: input.source,
      ts: Date.now(),
      pending: true
    }
    this.ui.toPanel(IPC.evChatMessage, placeholder)

    const memoryFacts = this.memory.relevantFacts(input.userText)
    const historyMessages = this.memory
      .recentMessagesForPrompt(Math.max(0, settings.brain.historyTurns) * 2)
      .filter((m) => m.id !== input.userMessageId)
    const history: BrainHistoryItem[] = historyMessages.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content:
        m.role === 'user' && m.source === 'twitch'
          ? `${m.author || 'Зритель'} (Twitch): ${m.text}`
          : m.text
    }))

    const toolsAvailable = input.source === 'local' && settings.brain.toolsEnabled
    const systemPrompt = buildSystemPrompt(settings, {
      source: input.source,
      author: input.author,
      channel: settings.twitch.channel,
      memoryFacts,
      toolsAvailable: toolsAvailable && PROVIDER_PRESETS[settings.brain.provider].supportsTools,
      mentionViewer: settings.twitch.mentionViewer
    })

    const streamFilter = new TagStreamFilter()
    let rawText = ''
    let currentEmotion: Emotion = input.source === 'twitch' ? 'smirk' : 'neutral'

    const onDelta = (delta: string): void => {
      rawText += delta
      const out = streamFilter.feed(delta)
      if (out.emotion) {
        currentEmotion = out.emotion
        this.ui.toOverlay(IPC.evEmotion, currentEmotion)
      }
      if (out.text) this.ui.toPanel(IPC.evChatDelta, { id, delta: out.text })
    }

    const runtime: ToolRuntime = {
      settings,
      memory: this.memory,
      confirm: this.confirm,
      opencode: this.opencode,
      notify: (activity: ToolActivity) => {
        this.ui.toPanel(IPC.evToolActivity, activity)
        const icon = activity.phase === 'start' ? '🛠' : activity.phase === 'denied' ? '⛔' : activity.ok ? '✅' : '⚠️'
        this.emitSystem(`${icon} ${activity.tool}: ${truncate(activity.detail, 220)}`)
      },
      onEmotion: (emotion: Emotion) => {
        currentEmotion = emotion
        this.ui.toOverlay(IPC.evEmotion, emotion)
      },
      onAction: (action) => {
        this.ui.toOverlay(IPC.evAction, action)
      }
    }

    try {
      const result = await this.brain.complete({
        systemPrompt,
        history,
        userText: input.userText,
        allowTools: toolsAvailable,
        onDelta,
        runtime
      })
      const tail = streamFilter.flush()
      if (tail.text) {
        rawText += tail.text
        this.ui.toPanel(IPC.evChatDelta, { id, delta: tail.text })
      }
      const parsed = parseAssistantText(rawText || result.text, currentEmotion)
      const finalEmotion: Emotion = parsed.emotion || currentEmotion
      let text = parsed.text.trim()
      if (!text) text = '…Кажется, я задумалась и забыла, что хотела сказать. Повтори, а?'

      for (const fact of parsed.memories) {
        const saved = this.memory.addFact(fact, `${input.source}:${id}`)
        if (saved && input.source === 'local') this.emitSystem(`🧠 Запомнила: ${saved.text}`)
      }

      const finalMessage: ChatMessage = {
        ...placeholder,
        text,
        emotion: finalEmotion,
        pending: false
      }
      this.memory.addMessage(finalMessage)
      this.ui.toPanel(IPC.evChatDone, { id, text, emotion: finalEmotion, pending: false })
      this.ui.toOverlay(IPC.evEmotion, finalEmotion)

      const shouldSpeak = input.source === 'local' || settings.twitch.speakReplies
      if (shouldSpeak) this.enqueueSpeech({ id: `speech-${id}`, text, emotion: finalEmotion, source: input.source })
      if (input.source === 'twitch') this.twitch.notifyQueueChanged()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`brain error: ${message}`)
      const apology = `Ой-ой… у меня заклинило шестерёнки: ${truncate(message, 360)}. Проверь настройки «Мозг» или попробуй ещё раз.`
      this.ui.toPanel(IPC.evChatDone, { id, text: apology, emotion: 'sleepy', pending: false, error: true })
      this.ui.toOverlay(IPC.evEmotion, 'sleepy')
      this.emitToast('error', `Ошибка мозга: ${truncate(message, 180)}`)
      if (input.source === 'local') {
        this.enqueueSpeech({
          id: `speech-${id}`,
          text: 'Ой-ой, у меня заклинило шестерёнки. Проверь настройки мозга, пожалуйста.',
          emotion: 'sleepy',
          source: 'local'
        })
      } else {
        this.twitch.notifyQueueChanged()
      }
    }
  }

  // ───────────────────────────── Speech queue ─────────────────────────────

  private ttsOptions(settings: Settings, text: string, emotion: Emotion): SynthesizeOptions {
    const deltas = EMOTION_VOICE_DELTAS[emotion] ?? EMOTION_VOICE_DELTAS.neutral
    const voice = settings.voice
    return {
      text,
      engine: voice.ttsEngine,
      voice: voice.edgeVoice,
      piperVoice: voice.piperVoice || 'irina',
      rate: shiftSigned(voice.edgeRate, deltas.rate, '%', -50, 100),
      pitch: shiftSigned(voice.edgePitch, deltas.pitch, 'Hz', -50, 50),
      volume: voice.edgeVolume,
      speaker: voice.sileroSpeaker,
      sampleRate: voice.sileroSampleRate
    }
  }

  private enqueueSpeech(job: Omit<SpeakJob, 'gen'>): void {
    if (job.source === 'twitch' && !this.settings.get().twitch.speakReplies) return
    this.speechQueue.push({ ...job, gen: this.speechGen })
    void this.pumpSpeech()
  }

  /** Barge-in: stops current playback and drops queued utterances. */
  interruptSpeech(): void {
    this.speechGen++
    this.speechQueue = []
    const id = this.currentSpeechId
    this.currentSpeechId = null
    this.ui.toOverlay(IPC.evStopSpeech)
    if (id) {
      const resolve = this.speechDone.get(id)
      if (resolve) resolve(true)
    }
    this.twitch.notifyQueueChanged()
  }

  private async waitForOverlayReady(timeoutMs: number): Promise<boolean> {
    const started = Date.now()
    while (!this.ui.isOverlayReady()) {
      if (Date.now() - started > timeoutMs) return false
      await sleep(150)
    }
    return true
  }

  private waitForSpeechEnd(id: string, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.speechDone.has(id)) return
        this.speechDone.delete(id)
        if (this.currentSpeechId === id) {
          this.currentSpeechId = null
          this.ui.toOverlay(IPC.evStopSpeech)
        }
        resolve(false)
      }, timeoutMs)
      this.speechDone.set(id, (interrupted) => {
        clearTimeout(timer)
        this.speechDone.delete(id)
        resolve(interrupted)
      })
    })
  }

  private async pumpSpeech(): Promise<void> {
    if (this.speechWorkerRunning) return
    this.speechWorkerRunning = true
    try {
      while (this.speechQueue.length) {
        const job = this.speechQueue.shift()
        if (!job || job.gen !== this.speechGen) continue
        const settings = this.settings.get()
        let audio: Uint8Array | null = job.precomputed?.audio ?? null
        let mime = job.precomputed?.mime ?? ''

        if (!job.precomputed && settings.voice.ttsEnabled) {
          const speechText = truncate(cleanForSpeech(job.text) || job.text, 900)
          if (speechText.trim()) {
            try {
              const res = await this.voice.synthesize(this.ttsOptions(settings, speechText, job.emotion))
              if (job.gen !== this.speechGen) continue
              audio = res.audio
              mime = res.mime
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              this.log(`tts failed: ${message}`)
              this.emitToast('warn', `Озвучка недоступна: ${truncate(message, 180)}`)
              if (this.voice.status().sidecarState === 'error') void this.voice.ping()
            }
          }
        }
        if (job.gen !== this.speechGen) continue

        const ready = await this.waitForOverlayReady(20_000)
        if (job.gen !== this.speechGen) continue
        if (!ready) {
          this.log('overlay is not ready, skipping speech playback')
          continue
        }
        this.currentSpeechId = job.id
        const payload: SpeakPayload = {
          id: job.id,
          text: job.text,
          emotion: job.emotion,
          audio,
          mime: mime || 'audio/mpeg',
          source: job.source
        }
        this.ui.toOverlay(IPC.evSpeak, payload)
        const safetyMs = Math.max(15_000, Math.min(180_000, job.text.length * 110 + 12_000))
        await this.waitForSpeechEnd(job.id, safetyMs)
      }
    } finally {
      this.speechWorkerRunning = false
      if (this.speechQueue.length) void this.pumpSpeech()
    }
  }

  handleSpeechEnded(id: string): void {
    const resolve = this.speechDone.get(id)
    if (!resolve) return
    if (this.currentSpeechId === id) this.currentSpeechId = null
    resolve(false)
  }

  stopSpeech(): void {
    this.interruptSpeech()
  }

  clearTwitchQueue(): void {
    this.twitchQueue = []
    this.twitch.notifyQueueChanged()
  }

  async previewVoice(text: string): Promise<{ ok: boolean; error?: string }> {
    const clean = truncate(cleanForSpeech(text) || text, 900)
    if (!clean.trim()) return { ok: false, error: 'Пустой текст' }
    const settings = this.settings.get()
    try {
      const res = await this.voice.synthesize(this.ttsOptions(settings, clean, 'joy'))
      this.interruptSpeech()
      this.enqueueSpeech({
        id: `preview-${randomUUID()}`,
        text,
        emotion: 'joy',
        source: 'local',
        precomputed: { audio: res.audio, mime: res.mime }
      })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async transcribe(audio: Uint8Array, mime: string): Promise<TranscribeResult> {
    return this.voice.transcribe(audio, mime)
  }

  showEmotion(value: unknown): void {
    const emotion = normalizeEmotion(value)
    this.ui.toOverlay(IPC.evEmotion, emotion)
  }

  /** Plays an explicit procedural animation on the avatar (UI buttons or play_animation tool). */
  showAction(value: unknown): void {
    const action = normalizeAnimationAction(value)
    if (!action) return
    this.ui.toOverlay(IPC.evAction, action)
  }

  // ───────────────────────────── Twitch chat ─────────────────────────────

  queueLength(): number {
    return this.twitchQueue.length + (this.twitchProcessing ? 1 : 0)
  }

  handleTwitchIncoming(incoming: TwitchIncoming): void {
    const settings = this.settings.get()
    const t = settings.twitch
    if (!t.enabled) return
    const text = incoming.text.trim()
    const lower = text.toLowerCase()
    if (!text) return
    if (t.ignoreCommands && text.startsWith('!')) return
    if (t.ignoreBots && incoming.bot) return
    if (t.blockedUsers.includes(incoming.author.toLowerCase())) return
    if (t.blockedWords.some((w) => w && lower.includes(w.toLowerCase()))) return
    if (text.length < t.minLength || text.length > t.maxLength) return
    if (/^https?:\/\/\S+$/i.test(text)) return

    const now = Date.now()
    if (this.queueLength() >= t.maxQueue) return
    if (now - this.lastTwitchResponseAt < t.cooldownSec * 1000) return
    const key = incoming.author.toLowerCase()
    const lastUser = this.twitchUserLast.get(key) ?? 0
    if (now - lastUser < t.userCooldownSec * 1000) return
    this.twitchUserLast.set(key, now)
    this.lastTwitchResponseAt = now
    if (this.twitchUserLast.size > 1000) {
      for (const [k, ts] of this.twitchUserLast) if (now - ts > 3_600_000) this.twitchUserLast.delete(k)
    }

    const userMessage: ChatMessage = {
      id: `tw-${incoming.id}`,
      role: 'user',
      text,
      source: 'twitch',
      author: incoming.author,
      ts: now
    }
    this.memory.addMessage(userMessage)
    this.ui.toPanel(IPC.evChatMessage, userMessage)
    this.twitchQueue.push(incoming)
    this.twitch.notifyQueueChanged()
    this.pumpTwitchQueue()
  }

  private pumpTwitchQueue(): void {
    if (this.twitchProcessing) return
    const next = this.twitchQueue.shift()
    if (!next) {
      this.twitch.notifyQueueChanged()
      return
    }
    this.twitchProcessing = true
    this.twitch.notifyQueueChanged()
    const userMessageId = `tw-${next.id}`
    void this.enqueueLlm(() =>
      this.respond({
        userText: next.text,
        source: 'twitch',
        author: next.author,
        userMessageId
      })
    )
      .catch((error) => this.log(`twitch response failed: ${String(error)}`))
      .finally(() => {
        this.twitchProcessing = false
        this.twitch.notifyQueueChanged()
        if (this.twitchQueue.length) setTimeout(() => this.pumpTwitchQueue(), 250)
      })
  }

  async connectTwitch(): Promise<void> {
    const channel = this.settings.get().twitch.channel
    if (!channel) {
      this.emitToast('warn', 'Укажите канал Twitch в настройках')
      return
    }
    await this.twitch.connect(channel)
  }

  disconnectTwitch(): void {
    this.twitch.disconnect()
    this.clearTwitchQueue()
  }

  /** Called by main whenever settings change. */
  applySettings(prev: Settings, next: Settings): void {
    const was = prev.twitch.enabled
    const now = next.twitch.enabled
    if (!now) {
      if (was || this.twitch.status().state !== 'disconnected') this.twitch.disconnect()
      this.clearTwitchQueue()
      return
    }
    if (!next.twitch.channel.trim()) {
      if (this.twitch.status().state !== 'disconnected') this.twitch.disconnect()
      return
    }
    const channelChanged = prev.twitch.channel !== next.twitch.channel
    const st = this.twitch.status()
    if (!was || channelChanged || st.state === 'disconnected' || st.state === 'error') {
      void this.twitch.connect(next.twitch.channel)
    }
  }

  twitchStatus(): TwitchStatus {
    return this.twitch.status()
  }

  simulateTwitch(text: string, author = 'ТестовыйЗритель'): void {
    this.twitch.simulate(text, author)
  }

  // ───────────────────────────── Brain test ─────────────────────────────

  async testBrain(): Promise<TestResult> {
    return this.brain.test()
  }

  dispose(): void {
    this.interruptSpeech()
    this.clearTwitchQueue()
  }
}
