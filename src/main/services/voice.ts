import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Settings, TtsEngine, VoiceStatus } from '@shared/types'
import { getVoiceScriptPath, resolvePythonPath } from '../paths'

const PROTO = '@@JSON@@'

interface PendingRequest {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export interface SynthesizeOptions {
  text: string
  engine: TtsEngine
  voice: string
  piperVoice: string
  rate: string
  pitch: string
  volume: string
  speaker: string
  sampleRate: number
}

export interface SynthesizeResult {
  audio: Uint8Array
  mime: string
  engine: string
}

export class VoiceService {
  private child: ChildProcessWithoutNullStreams | null = null
  private starting: Promise<void> | null = null
  private pending = new Map<number, PendingRequest>()
  private nextId = 1
  private stdoutBuffer = ''
  private state: VoiceStatus['sidecarState'] = 'stopped'
  private engines: VoiceStatus['engines'] = {}
  private lastError: string | null = null
  private onStatus?: (status: VoiceStatus) => void
  private cacheDir: string
  private tmpDir: string

  constructor(
    private readonly userDataDir: string,
    private readonly getSettings: () => Settings,
    private readonly log: (line: string) => void = (line) => console.log('[voice]', line)
  ) {
    this.cacheDir = join(userDataDir, 'cache', 'tts')
    this.tmpDir = join(userDataDir, 'tmp')
    this.cleanupCache()
  }

  /** Removes empty/partial TTS files left by older versions or interrupted Edge-TTS requests. */
  private cleanupCache(): void {
    try {
      if (!existsSync(this.cacheDir)) return
      for (const name of readdirSync(this.cacheDir)) {
        const file = join(this.cacheDir, name)
        try {
          const st = statSync(file)
          if (st.isFile() && st.size === 0) rmSync(file, { force: true })
        } catch {
          /* ignore single file */
        }
      }
    } catch {
      /* ignore cache cleanup errors */
    }
  }

  setStatusListener(listener: (status: VoiceStatus) => void): void {
    this.onStatus = listener
  }

  status(): VoiceStatus {
    const s = this.getSettings()
    const sttReady = s.voice.sttEngine === 'openai' ? Boolean(s.voice.openaiSttApiKey && s.voice.openaiSttBaseUrl) : Boolean(this.engines.fasterWhisper)
    return {
      sidecarState: this.state,
      pythonPath: resolvePythonPath(s.voice.pythonPath),
      engines: { ...this.engines },
      error: this.lastError,
      sttReady
    }
  }

  private emitStatus(): void {
    this.onStatus?.(this.status())
  }

  private setState(state: VoiceStatus['sidecarState'], error: string | null = null): void {
    this.state = state
    this.lastError = error
    this.emitStatus()
  }

  private handleLine(line: string): void {
    if (!line.startsWith(PROTO)) return
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line.slice(PROTO.length)) as Record<string, unknown>
    } catch {
      return
    }
    if (msg.event === 'ready') {
      this.log(`sidecar ready (python ${String(msg.python ?? '?')})`)
      return
    }
    const id = typeof msg.id === 'number' ? msg.id : null
    if (id == null) return
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (msg.ok) pending.resolve(msg)
    else pending.reject(new Error(String(msg.error || 'Ошибка голосового sidecar')))
  }

  private failAll(message: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
      this.pending.delete(id)
    }
  }

  private async start(): Promise<void> {
    if (this.child && !this.child.killed) return
    if (this.starting) return this.starting
    this.starting = new Promise<void>((resolve, reject) => {
      const s = this.getSettings()
      const python = resolvePythonPath(s.voice.pythonPath)
      const script = getVoiceScriptPath()
      if (!existsSync(script)) {
        this.starting = null
        this.setState('error', `Не найден voice/server.py: ${script}`)
        reject(new Error(this.lastError || 'voice/server.py not found'))
        return
      }
      this.setState('starting')
      this.log(`spawning ${python} ${script}`)
      let settled = false
      let child: ChildProcessWithoutNullStreams
      try {
        child = spawn(python, [script], {
          cwd: dirname(script),
          env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        })
      } catch (error) {
        this.starting = null
        const msg = error instanceof Error ? error.message : String(error)
        this.setState('error', msg)
        reject(error instanceof Error ? error : new Error(msg))
        return
      }
      this.child = child
      this.stdoutBuffer = ''

      const startupTimer = setTimeout(() => {
        if (settled) return
        settled = true
        this.starting = null
        this.setState('error', 'Голосовой sidecar не ответил за 25 секунд')
        reject(new Error('Voice sidecar startup timeout'))
      }, 25_000)

      const finish = (ok: boolean, err?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(startupTimer)
        this.starting = null
        if (ok) resolve()
        else reject(err ?? new Error('Voice sidecar failed'))
      }

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        this.stdoutBuffer += chunk
        let idx: number
        while ((idx = this.stdoutBuffer.indexOf('\n')) >= 0) {
          const line = this.stdoutBuffer.slice(0, idx).replace(/\r$/, '')
          this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1)
          if (line.startsWith(PROTO)) {
            try {
              const parsed = JSON.parse(line.slice(PROTO.length)) as Record<string, unknown>
              if (parsed.event === 'ready') finish(true)
            } catch {
              /* ignore */
            }
          }
          this.handleLine(line)
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        const text = chunk.trim()
        if (text) this.log(text)
      })
      child.on('error', (error) => {
        const msg = `Не удалось запустить Python (${python}): ${error.message}`
        this.log(msg)
        this.child = null
        this.setState('error', msg)
        this.failAll(msg)
        finish(false, new Error(msg))
      })
      child.on('exit', (code) => {
        this.log(`sidecar exited with code ${code}`)
        this.child = null
        this.failAll('Голосовой sidecar остановлен')
        finish(false, new Error('Голосовой sidecar остановлен'))
        if (this.state !== 'stopped') this.setState('error', `Голосовой sidecar завершился (код ${code})`)
      })
    })
    return this.starting
  }

  private async request(cmd: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    await this.start()
    const child = this.child
    if (!child || child.killed) throw new Error('Голосовой sidecar не запущен')
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Таймаут голосовой команды ${cmd} (${Math.round(timeoutMs / 1000)} с)`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(JSON.stringify({ id, cmd, ...payload }) + '\n')
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async ping(): Promise<VoiceStatus> {
    try {
      const res = await this.request('ping', {}, 15_000)
      const engines = (res.engines ?? {}) as VoiceStatus['engines']
      this.engines = engines
      this.setState('ready')
      return this.status()
    } catch (error) {
      this.setState('error', error instanceof Error ? error.message : String(error))
      return this.status()
    }
  }

  private async synthesizeOnce(opts: SynthesizeOptions, engine: TtsEngine, outPath: string): Promise<{ audio: Uint8Array; mime: string }> {
    let payload: Record<string, unknown>
    if (engine === 'piper') {
      payload = {
        engine: 'piper',
        text: opts.text,
        out: outPath,
        voice: opts.piperVoice || 'irina',
        rate: opts.rate,
        modelDir: join(this.userDataDir, 'models', 'piper')
      }
    } else if (engine === 'silero') {
      payload = { engine: 'silero', text: opts.text, out: outPath, speaker: opts.speaker, sampleRate: opts.sampleRate }
    } else {
      payload = {
        engine: 'edge',
        text: opts.text,
        out: outPath,
        voice: opts.voice,
        rate: opts.rate,
        pitch: opts.pitch,
        volume: opts.volume
      }
    }
    const res = await this.request('tts', payload, 150_000)
    const mime = String(res.mime || (engine === 'edge' ? 'audio/mpeg' : 'audio/wav'))
    const audio = new Uint8Array(readFileSync(outPath))
    try {
      rmSync(outPath, { force: true })
    } catch {
      /* ignore */
    }
    if (!audio.byteLength) throw new Error('TTS вернул пустой аудиофайл')
    return { audio, mime }
  }

  /** After a lazy start caused by TTS/STT, fetch engine capabilities for the UI. */
  private refreshCapabilitiesIfNeeded(): void {
    if (Object.keys(this.engines).length === 0) {
      void this.ping().catch(() => undefined)
    }
  }

  private async synthesizeWithEngine(opts: SynthesizeOptions, engine: TtsEngine): Promise<{ audio: Uint8Array; mime: string }> {
    mkdirSync(this.cacheDir, { recursive: true })
    const ext = engine === 'edge' ? 'mp3' : 'wav'
    const outPath = join(this.cacheDir, `tts-${randomUUID()}.${ext}`)
    try {
      return await this.synthesizeOnce(opts, engine, outPath)
    } catch (error) {
      // Remove failed/empty output so no 0-byte files accumulate in cache/tts.
      try {
        rmSync(outPath, { force: true })
      } catch {
        /* ignore */
      }
      throw error
    }
  }

  /**
   * Engine fallback chain:
   *   piper  → edge           (offline first, online fallback)
   *   edge   → piper          (online request falls back to the local voice on failure)
   *   silero → piper → edge   (optional PyTorch engine falls back to Piper, then Edge)
   */
  async synthesize(opts: SynthesizeOptions): Promise<SynthesizeResult> {
    const order: TtsEngine[] = opts.engine === 'piper' ? ['piper', 'edge'] : opts.engine === 'edge' ? ['edge', 'piper'] : ['silero', 'piper', 'edge']
    const errors: string[] = []
    for (const engine of order) {
      try {
        const res = await this.synthesizeWithEngine(opts, engine)
        if (engine !== opts.engine) this.log(`TTS fallback: ${opts.engine} → ${engine} (${errors.join('; ')})`)
        if (this.state !== 'ready') this.setState('ready')
        this.refreshCapabilitiesIfNeeded()
        return { ...res, engine }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        errors.push(`${engine}: ${message}`)
        this.log(`TTS engine ${engine} failed: ${message}`)
      }
    }
    throw new Error(`Не удалось озвучить текст (${errors.join('; ')})`)
  }

  /** Local faster-whisper through the sidecar. */
  async transcribeLocal(audioPath: string): Promise<{ text: string; language?: string; elapsed?: number }> {
    const s = this.getSettings()
    const downloadRoot = join(this.userDataDir, 'models', 'whisper')
    const res = await this.request(
      'stt',
      {
        path: audioPath,
        model: s.voice.whisperModel,
        device: s.voice.whisperDevice,
        computeType: s.voice.whisperComputeType,
        language: s.voice.sttLanguage || 'ru',
        downloadRoot
      },
      15 * 60 * 1000
    )
    this.refreshCapabilitiesIfNeeded()
    return { text: String(res.text || '').trim(), language: res.language ? String(res.language) : undefined, elapsed: Number(res.elapsed ?? 0) }
  }

  /** OpenAI-compatible /audio/transcriptions request. */
  async transcribeOpenAi(audio: Uint8Array, mime: string): Promise<string> {
    const s = this.getSettings().voice
    if (!s.openaiSttApiKey.trim()) throw new Error('Не указан API-ключ для OpenAI-совместимого STT')
    if (!s.openaiSttBaseUrl.trim()) throw new Error('Не указан base URL для STT')
    const base = s.openaiSttBaseUrl.trim().replace(/\/+$/, '')
    const form = new FormData()
    const ext = mime.includes('mpeg') || mime.includes('mp3') ? 'mp3' : mime.includes('webm') ? 'webm' : 'wav'
    const copy = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer
    form.append('file', new Blob([copy], { type: mime || 'audio/wav' }), `audio.${ext}`)
    form.append('model', s.openaiSttModel || 'whisper-1')
    if (s.sttLanguage) form.append('language', s.sttLanguage)
    const res = await fetch(`${base}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${s.openaiSttApiKey.trim()}` },
      body: form,
      signal: AbortSignal.timeout(90_000)
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`STT API ${res.status}: ${text.slice(0, 400)}`)
    let json: { text?: string }
    try {
      json = JSON.parse(text) as { text?: string }
    } catch {
      throw new Error(`STT API вернул не JSON: ${text.slice(0, 200)}`)
    }
    return String(json.text || '').trim()
  }

  async transcribe(audio: Uint8Array, mime: string): Promise<{ ok: boolean; text: string; error?: string }> {
    const settings = this.getSettings()
    mkdirSync(this.tmpDir, { recursive: true })
    const tmpPath = join(this.tmpDir, `stt-${randomUUID()}.wav`)
    try {
      if (settings.voice.sttEngine === 'openai') {
        const text = await this.transcribeOpenAi(audio, mime)
        return { ok: true, text }
      }
      writeFileSync(tmpPath, audio)
      const res = await this.transcribeLocal(tmpPath)
      return { ok: true, text: res.text }
    } catch (error) {
      return { ok: false, text: '', error: error instanceof Error ? error.message : String(error) }
    } finally {
      try {
        rmSync(tmpPath, { force: true })
      } catch {
        /* ignore */
      }
    }
  }

  stop(): void {
    this.setState('stopped')
    this.failAll('Приложение закрывается')
    const child = this.child
    this.child = null
    if (child && !child.killed) {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
    }
  }
}
