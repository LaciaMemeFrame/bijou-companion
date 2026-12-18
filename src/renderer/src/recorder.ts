export interface RecorderResult {
  wav: Uint8Array
  sampleRate: number
  durationMs: number
  /** Peak absolute sample value (0..1) — used to detect digital silence from virtual cables. */
  peak: number
  rms: number
}

const TARGET_RATE = 16000
const MAX_SECONDS = 30
/** Virtual/loopback inputs that usually carry silence or stream audio instead of a live voice. */
const VIRTUAL_MIC_RE = /cable|vb-audio|voicemeeter|steam streaming|virtual|nvidia broadcast|wave link|obs virtual|soundflower|loopback|dante via/i

export function formatMicError(error: unknown): string {
  const e = error as { name?: string; message?: string }
  const name = e?.name || ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Доступ к микрофону запрещён. Разрешите микрофон в Windows: Параметры → Конфиденциальность → Микрофон.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'Микрофон не найден. Подключите устройство и проверьте настройки звука Windows.'
  if (name === 'NotReadableError') return 'Микрофон занят другой программой. Закройте её и попробуйте снова.'
  return e?.message || String(error)
}

function downsample(input: Float32Array, inputRate: number, targetRate: number): Float32Array {
  if (inputRate === targetRate) return input
  const ratio = inputRate / targetRate
  const length = Math.max(1, Math.floor(input.length / ratio))
  const output = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const a = input[idx] ?? 0
    const b = input[Math.min(input.length - 1, idx + 1)] ?? a
    output[i] = a + (b - a) * frac
  }
  return output
}

function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const writeString = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true)
  view.setUint16(32, bytesPerSample, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, dataSize, true)
  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    offset += 2
  }
  return new Uint8Array(buffer)
}

/**
 * Records microphone audio as 16 kHz mono PCM WAV using Web Audio.
 * WAV is accepted directly by faster-whisper via PyAV and by the OpenAI transcription API.
 */
export class WavRecorder {
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private chunks: Float32Array[] = []
  private total = 0
  private inputRate = 48000
  private active = false
  private limitFired = false
  private startedAt = 0
  level = 0
  /** Human-readable label of the input actually opened (shown in the recording bar). */
  deviceLabel = ''
  usedDeviceId = ''

  constructor(private readonly onLimit?: () => void) {}

  get recording(): boolean {
    return this.active
  }

  private async requestStream(deviceId: string | null): Promise<MediaStream> {
    const base: MediaTrackConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    const audio: MediaTrackConstraints = deviceId ? { ...base, deviceId: { exact: deviceId } } : base
    return navigator.mediaDevices.getUserMedia({ audio })
  }

  /**
   * Opens the selected microphone, or in 'auto' mode avoids virtual cables when Windows' default input
   * is something like "CABLE Output (VB-Audio Virtual Cable)" / "Steam Streaming Microphone" (pure silence).
   */
  private async pickStream(deviceId: string): Promise<MediaStream> {
    const requested = (deviceId || 'auto').trim()
    if (requested && requested !== 'auto') {
      try {
        return await this.requestStream(requested)
      } catch (error) {
        const name = (error as { name?: string })?.name
        if (name === 'NotAllowedError' || name === 'SecurityError') throw error
        console.warn('[recorder] requested microphone is unavailable, falling back to auto:', error)
      }
    }
    const first = await this.requestStream(null)
    const firstLabel = first.getAudioTracks()[0]?.label || ''
    if (!firstLabel || !VIRTUAL_MIC_RE.test(firstLabel)) return first
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const candidates = devices.filter(
        (d) =>
          d.kind === 'audioinput' &&
          d.deviceId &&
          d.deviceId !== 'default' &&
          d.deviceId !== 'communications' &&
          d.label &&
          !VIRTUAL_MIC_RE.test(d.label)
      )
      const preferred = candidates.find((d) => /microphone|микрофон|headset|гарнитур|usb/i.test(d.label)) ?? candidates[0]
      if (preferred) {
        const better = await this.requestStream(preferred.deviceId)
        first.getTracks().forEach((t) => t.stop())
        console.info(`[recorder] default input "${firstLabel}" looks virtual; using "${preferred.label}" instead`)
        return better
      }
    } catch (error) {
      console.warn('[recorder] automatic microphone switch failed, keeping system default:', error)
    }
    return first
  }

  async start(deviceId = 'auto'): Promise<void> {
    if (this.active) return
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Захват микрофона недоступен в этом окне')
    const stream = await this.pickStream(deviceId)
    try {
      const track = stream.getAudioTracks()[0]
      this.deviceLabel = track?.label || 'Микрофон'
      this.usedDeviceId = track?.getSettings?.().deviceId || ''
      const ctx = new AudioContext()
      this.inputRate = ctx.sampleRate
      const source = ctx.createMediaStreamSource(stream)
      const processor = ctx.createScriptProcessor(4096, 1, 1)
      this.chunks = []
      this.total = 0
      this.limitFired = false
      this.level = 0
      processor.onaudioprocess = (event): void => {
        if (!this.active) return
        const input = event.inputBuffer.getChannelData(0)
        const maxSamples = this.inputRate * MAX_SECONDS
        if (this.total < maxSamples) {
          const copy = new Float32Array(Math.min(input.length, maxSamples - this.total))
          copy.set(input.subarray(0, copy.length))
          this.chunks.push(copy)
          this.total += copy.length
        }
        let sum = 0
        for (let i = 0; i < input.length; i += 4) sum += input[i] * input[i]
        const rms = Math.sqrt(sum / Math.max(1, input.length / 4))
        this.level = Math.min(1, rms * 5)
        if (this.total >= maxSamples && !this.limitFired) {
          this.limitFired = true
          this.onLimit?.()
        }
      }
      source.connect(processor)
      processor.connect(ctx.destination)
      await ctx.resume().catch(() => undefined)
      this.stream = stream
      this.ctx = ctx
      this.source = source
      this.processor = processor
      this.startedAt = performance.now()
      this.active = true
    } catch (error) {
      stream.getTracks().forEach((t) => t.stop())
      throw error
    }
  }

  stop(): RecorderResult | null {
    if (!this.active) return null
    this.active = false
    const durationMs = performance.now() - this.startedAt
    const rate = this.inputRate
    try {
      this.processor && (this.processor.onaudioprocess = null)
      this.source?.disconnect()
      this.processor?.disconnect()
      this.stream?.getTracks().forEach((t) => t.stop())
      void this.ctx?.close().catch(() => undefined)
    } catch {
      /* ignore */
    }
    this.stream = null
    this.ctx = null
    this.source = null
    this.processor = null
    const merged = new Float32Array(this.total)
    let offset = 0
    for (const chunk of this.chunks) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
    let peak = 0
    let sumSq = 0
    for (let i = 0; i < merged.length; i++) {
      const v = merged[i]
      const a = Math.abs(v)
      if (a > peak) peak = a
      sumSq += v * v
    }
    const rms = merged.length ? Math.sqrt(sumSq / merged.length) : 0
    this.chunks = []
    this.level = 0
    const wav = encodeWavPcm16(downsample(merged, rate, TARGET_RATE), TARGET_RATE)
    return { wav, sampleRate: TARGET_RATE, durationMs, peak, rms }
  }

  cancel(): void {
    if (!this.active) return
    this.active = false
    try {
      this.processor && (this.processor.onaudioprocess = null)
      this.source?.disconnect()
      this.processor?.disconnect()
      this.stream?.getTracks().forEach((t) => t.stop())
      void this.ctx?.close().catch(() => undefined)
    } catch {
      /* ignore */
    }
    this.stream = null
    this.ctx = null
    this.source = null
    this.processor = null
    this.chunks = []
    this.total = 0
    this.level = 0
  }
}
