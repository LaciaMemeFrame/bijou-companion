import { useEffect, useRef, useState, type JSX } from 'react'
import { createRoot } from 'react-dom/client'
import { IPC } from '@shared/ipc'
import { EMOTION_EMOJI, type AvatarState, type Emotion, type Settings, type SpeakPayload } from '@shared/types'
import { AvatarStage, type StageLoadResult } from './avatar/AvatarStage'
import './overlay.css'

function asEmotion(value: unknown): Emotion {
  const allowed: Emotion[] = ['neutral', 'joy', 'sarcasm', 'smirk', 'surprised', 'sleepy']
  return typeof value === 'string' && (allowed as string[]).includes(value) ? (value as Emotion) : 'neutral'
}

function asAction(value: unknown): string | null {
  const allowed = ['wave', 'dance', 'stretch', 'spin', 'poke']
  return typeof value === 'string' && allowed.includes(value) ? value : null
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt))
}

interface SubtitleState {
  id: string
  text: string
  emotion: Emotion
  source: string
}

function OverlayApp(): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [chroma, setChroma] = useState(false)
  const [chromaColor, setChromaColor] = useState('#00ff00')
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true)
  const [subtitle, setSubtitle] = useState<SubtitleState | null>(null)
  const [badge, setBadge] = useState<string | null>('Загружаю аватар…')
  const [badgeError, setBadgeError] = useState(false)
  const [fatal, setFatal] = useState<string | null>(null)

  useEffect(() => {
    const api = window.bijou
    const canvas = canvasRef.current
    if (!canvas) return

    let stage: AvatarStage
    try {
      stage = new AvatarStage(canvas)
    } catch (error) {
      setFatal(`WebGL недоступен: ${error instanceof Error ? error.message : String(error)}. Обновите драйвер видеокарты или проверьте аппаратное ускорение.`)
      return
    }

    let disposed = false
    let chromaMode = false
    let currentSettings: Settings | null = null
    let currentScale = 1
    let loadSeq = 0
    let noticeTimer = 0
    let scaleTimer = 0
    let hideSubtitleTimer = 0
    let endTimer = 0
    let hoverRaf = 0
    let lastHit = false
    let pendingPointer: { x: number; y: number } | null = null

    let interactive = false
    let dragging = false
    let dragOriginReady = false
    let dragOrigin = { x: 0, y: 0 }
    let dragPointer = { x: 0, y: 0 }
    let dragStart: { x: number; y: number; t: number } | null = null
    let dragReacted = false

    // ── Speech & audio graph (closure-local) ──
    const audioEl = new Audio()
    audioEl.preload = 'auto'
    let audioCtx: AudioContext | null = null
    let analyser: AnalyserNode | null = null
    let timeData: Uint8Array<ArrayBuffer> | null = null
    let freqData: Uint8Array<ArrayBuffer> | null = null
    let currentSpeech: SpeakPayload | null = null
    let currentUrl: string | null = null
    let simulating = false
    let simStart = 0
    let simDuration = 2000
    let smoothedLevel = 0
    let smoothedTone = 0.5

    const clearNoticeTimer = (): void => {
      if (noticeTimer) {
        clearTimeout(noticeTimer)
        noticeTimer = 0
      }
    }

    const showBadge = (text: string, error: boolean, autoHideMs?: number): void => {
      clearNoticeTimer()
      setBadge(text)
      setBadgeError(error)
      if (autoHideMs) {
        noticeTimer = window.setTimeout(() => {
          if (!disposed) setBadge(null)
        }, autoHideMs)
      }
    }

    const ensureAudioGraph = (): void => {
      if (!audioCtx) {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!Ctor) throw new Error('Web Audio API недоступен')
        audioCtx = new Ctor()
        analyser = audioCtx.createAnalyser()
        analyser.fftSize = 512
        analyser.smoothingTimeConstant = 0.5
        timeData = new Uint8Array(analyser.fftSize)
        freqData = new Uint8Array(analyser.frequencyBinCount)
        const source = audioCtx.createMediaElementSource(audioEl)
        source.connect(analyser)
        analyser.connect(audioCtx.destination)
      }
      if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => undefined)
    }

    const cleanupSpeech = (notifyEnded: boolean): void => {
      const speech = currentSpeech
      if (!speech) return
      currentSpeech = null
      simulating = false
      if (endTimer) {
        clearTimeout(endTimer)
        endTimer = 0
      }
      try {
        audioEl.pause()
      } catch {
        /* ignore */
      }
      if (currentUrl) {
        URL.revokeObjectURL(currentUrl)
        currentUrl = null
      }
      smoothedLevel = 0
      smoothedTone = 0.5
      stage.setSpeaking(false)
      stage.setAudio(0, 0.5)
      if (notifyEnded) api.overlaySpeechEnded(speech.id)
      if (hideSubtitleTimer) clearTimeout(hideSubtitleTimer)
      hideSubtitleTimer = window.setTimeout(() => {
        if (!currentSpeech && !disposed) setSubtitle(null)
      }, 260)
    }

    const startSimulation = (payload: SpeakPayload): void => {
      simulating = true
      simStart = performance.now()
      simDuration = Math.max(1600, Math.min(9500, payload.text.length * 62 + 1100))
      if (endTimer) clearTimeout(endTimer)
      endTimer = window.setTimeout(() => {
        if (currentSpeech && currentSpeech.id === payload.id) cleanupSpeech(true)
      }, simDuration + 150)
    }

    const playSpeech = async (payload: SpeakPayload): Promise<void> => {
      if (currentSpeech) cleanupSpeech(false)
      if (hideSubtitleTimer) clearTimeout(hideSubtitleTimer)
      currentSpeech = payload
      smoothedLevel = 0
      smoothedTone = 0.5
      stage.setEmotion(asEmotion(payload.emotion))
      stage.setSpeaking(true)
      stage.setAudio(0.22, 0.5)
      setSubtitle({ id: payload.id, text: payload.text, emotion: asEmotion(payload.emotion), source: payload.source })

      const bytes = payload.audio
      if (bytes && bytes.byteLength > 0) {
        try {
          ensureAudioGraph()
          const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
          const blob = new Blob([copy], { type: payload.mime || 'audio/mpeg' })
          currentUrl = URL.createObjectURL(blob)
          audioEl.src = currentUrl
          audioEl.currentTime = 0
          await audioEl.play()
          return
        } catch (error) {
          console.warn('[overlay] audio playback failed, simulating speech:', error)
          if (!currentSpeech || currentSpeech.id !== payload.id) return
          if (currentUrl) {
            URL.revokeObjectURL(currentUrl)
            currentUrl = null
          }
        }
      }
      startSimulation(payload)
    }

    audioEl.onended = (): void => {
      if (currentSpeech) cleanupSpeech(true)
    }
    audioEl.onerror = (): void => {
      if (!currentSpeech) return
      console.warn('[overlay] audio element error, switching to simulated speech')
      simulating = true
      simStart = performance.now()
      simDuration = Math.max(1400, Math.min(9000, currentSpeech.text.length * 55 + 900))
      if (endTimer) clearTimeout(endTimer)
      const speechId = currentSpeech.id
      endTimer = window.setTimeout(() => {
        if (currentSpeech && currentSpeech.id === speechId) cleanupSpeech(true)
      }, simDuration + 100)
    }

    const stopSpeech = (): void => {
      cleanupSpeech(false)
      if (hideSubtitleTimer) clearTimeout(hideSubtitleTimer)
      setSubtitle(null)
    }

    // ── Settings / avatar state ──
    const applySettings = (settings: Settings, state?: AvatarState): void => {
      const a = settings.avatar
      chromaMode = state?.chromaMode ?? a.chromaMode
      currentScale = state?.scale ?? a.scale
      stage.setOptions({ idleAnimations: state?.idleAnimations ?? a.idleAnimations, proceduralMouth: state?.proceduralMouth ?? a.proceduralMouth })
      stage.setScale(currentScale)
      stage.setChroma(chromaMode, state?.chromaColor ?? a.chromaColor)
      setChroma(chromaMode)
      setChromaColor(state?.chromaColor ?? a.chromaColor)
      setSubtitlesEnabled(state?.subtitles ?? a.subtitles)
      if (chromaMode) {
        interactive = false
        dragging = false
        api.overlaySetInteractive(false)
      }
    }

    const applyState = (state: AvatarState): void => {
      chromaMode = state.chromaMode
      currentScale = state.scale
      stage.setOptions({ idleAnimations: state.idleAnimations, proceduralMouth: state.proceduralMouth })
      stage.setScale(currentScale)
      stage.setChroma(state.chromaMode, state.chromaColor)
      setChroma(state.chromaMode)
      setChromaColor(state.chromaColor)
      setSubtitlesEnabled(state.subtitles)
      if (state.chromaMode) {
        interactive = false
        lastHit = false
        api.overlaySetInteractive(false)
      }
    }

    const handleLoadResult = (result: StageLoadResult, errorFromPayload?: string): void => {
      api.overlayReportModel(result.report)
      if (result.usedFallback) {
        const reason = result.error || errorFromPayload || ''
        showBadge(reason ? `Демо-аватар: ${reason}` : 'Демо-аватар (модель не найдена)', Boolean(reason), 9000)
      } else {
        clearNoticeTimer()
        setBadge(null)
        setBadgeError(false)
      }
      if (currentSpeech) {
        stage.setEmotion(asEmotion(currentSpeech.emotion))
        stage.setSpeaking(true)
      }
    }

    const reloadModel = async (initial?: { settings: Settings; avatarState: AvatarState }): Promise<void> => {
      const seq = ++loadSeq
      showBadge('Загружаю аватар…', false)
      try {
        const settings = initial?.settings ?? currentSettings
        if (!settings) return
        const payload = await api.getModelPayload()
        if (disposed || seq !== loadSeq) return
        const result = await stage.load(payload, currentSettings?.avatar ?? settings.avatar)
        if (disposed || seq !== loadSeq) return
        handleLoadResult(result, payload.error)
      } catch (error) {
        if (disposed || seq !== loadSeq) return
        const message = error instanceof Error ? error.message : String(error)
        showBadge(`Ошибка загрузки аватара: ${message}`, true)
      }
    }

    // ── Pointer interaction (click-through, drag, wheel scale) ──
    const updateInteractive = (hit: boolean): void => {
      if (chromaMode) return
      if (hit !== lastHit) {
        lastHit = hit
        api.overlaySetInteractive(hit)
      }
    }

    const onPointerMove = (e: PointerEvent): void => {
      if (chromaMode) return
      if (dragging) {
        if (dragOriginReady) {
          if (!dragReacted && dragStart && Math.hypot(e.screenX - dragStart.x, e.screenY - dragStart.y) > 4) {
            dragReacted = true
            stage.setDragging(true)
          }
          api.overlaySetPosition(dragOrigin.x + (e.screenX - dragPointer.x), dragOrigin.y + (e.screenY - dragPointer.y))
        }
        return
      }
      pendingPointer = { x: e.clientX, y: e.clientY }
      if (hoverRaf) return
      hoverRaf = requestAnimationFrame(() => {
        hoverRaf = 0
        if (!pendingPointer || dragging || chromaMode) return
        const hit = stage.hitTest(pendingPointer.x, pendingPointer.y)
        updateInteractive(hit)
      })
    }

    const onPointerDown = (e: PointerEvent): void => {
      if (chromaMode || e.button !== 0) return
      const hit = stage.hitTest(e.clientX, e.clientY)
      if (!hit) {
        updateInteractive(false)
        return
      }
      e.preventDefault()
      dragging = true
      dragOriginReady = false
      dragReacted = false
      dragPointer = { x: e.screenX, y: e.screenY }
      dragStart = { x: e.screenX, y: e.screenY, t: performance.now() }
      updateInteractive(true)
      void api
        .overlayBeginDrag()
        .then((pos) => {
          if (!dragging) return
          dragOrigin = pos
          dragOriginReady = true
        })
        .catch(() => undefined)
    }

    const onPointerUp = (e: PointerEvent): void => {
      if (!dragging) return
      dragging = false
      dragOriginReady = false
      const info = dragStart
      dragStart = null
      const moved = info ? Math.hypot(e.screenX - info.x, e.screenY - info.y) : 0
      if (dragReacted) stage.setDragging(false)
      // A short click without movement is a friendly poke: the avatar hops and throws her arms up.
      if (e.type !== 'pointercancel' && !dragReacted && info && moved <= 5 && performance.now() - info.t < 450) {
        stage.poke()
      }
      dragReacted = false
      const hit = stage.hitTest(e.clientX, e.clientY)
      lastHit = !hit
      updateInteractive(hit)
    }

    const onWheel = (e: WheelEvent): void => {
      if (chromaMode) return
      const hit = stage.hitTest(e.clientX, e.clientY)
      if (!hit) return
      e.preventDefault()
      const next = clamp(currentScale * (e.deltaY < 0 ? 1.07 : 0.935), 0.35, 3)
      currentScale = next
      stage.setScale(next)
      if (scaleTimer) clearTimeout(scaleTimer)
      scaleTimer = window.setTimeout(() => {
        if (disposed) return
        void api
          .overlaySetScale(currentScale)
          .then((applied) => {
            if (!disposed && typeof applied === 'number') {
              currentScale = applied
              stage.setScale(applied)
            }
          })
          .catch(() => undefined)
      }, 140)
    }

    const onDoubleClick = (e: MouseEvent): void => {
      if (chromaMode) return
      if (stage.hitTest(e.clientX, e.clientY)) api.overlayFocusPanel()
    }

    const onContextMenu = (e: MouseEvent): void => {
      if (chromaMode) return
      e.preventDefault()
      if (stage.hitTest(e.clientX, e.clientY)) api.overlayFocusPanel()
    }

    // ── Frame loop: audio analysis + simulated lipsync ──
    let frame = 0
    let lastFrame = performance.now()
    const tick = (now: number): void => {
      frame = requestAnimationFrame(tick)
      const dt = Math.min(0.1, Math.max(0.001, (now - lastFrame) / 1000))
      lastFrame = now
      if (!currentSpeech) return
      if (simulating) {
        const t = (now - simStart) / 1000
        const duration = simDuration / 1000
        const envelope = Math.min(1, t / 0.08) * Math.min(1, Math.max(0, (duration - t) / 0.14))
        const syllable = 0.5 + 0.5 * Math.sin(t * 13.2 + Math.sin(t * 4.1) * 1.6)
        const syllable2 = 0.5 + 0.5 * Math.sin(t * 21.7 + 0.8)
        const raw = envelope * (0.26 + 0.52 * Math.pow(syllable, 1.7) * (0.65 + 0.35 * syllable2))
        smoothedLevel = damp(smoothedLevel, raw, 22, dt)
        smoothedTone = damp(smoothedTone, 0.5 + 0.22 * Math.sin(t * 5.1 + 1.2), 6, dt)
        stage.setAudio(clamp(smoothedLevel, 0, 1), clamp(smoothedTone, 0, 1))
      } else if (analyser && timeData && freqData && !audioEl.paused) {
        analyser.getByteTimeDomainData(timeData)
        analyser.getByteFrequencyData(freqData)
        let sum = 0
        for (let i = 0; i < timeData.length; i++) {
          const v = (timeData[i] - 128) / 128
          sum += v * v
        }
        const rms = Math.sqrt(sum / timeData.length)
        let low = 0
        let high = 0
        const lowEnd = Math.min(9, freqData.length)
        const highEnd = Math.min(54, freqData.length)
        for (let i = 1; i < lowEnd; i++) low += freqData[i]
        for (let i = lowEnd; i < highEnd; i++) high += freqData[i]
        low /= Math.max(1, lowEnd - 1)
        high /= Math.max(1, highEnd - lowEnd)
        const rawLevel = clamp((rms - 0.008) * 6.8, 0, 1)
        const lambda = rawLevel > smoothedLevel ? 30 : 14
        smoothedLevel = damp(smoothedLevel, rawLevel, lambda, dt)
        const toneTarget = clamp(high / (low + high + 1e-4), 0.12, 0.9)
        smoothedTone = damp(smoothedTone, toneTarget, 8, dt)
        stage.setAudio(clamp(smoothedLevel, 0, 1), clamp(smoothedTone, 0, 1))
      }
    }

    // ── Wire events & boot ──
    const unsubs: (() => void)[] = []
    unsubs.push(
      api.on(IPC.evAvatarState, (payload) => {
        applyState(payload as AvatarState)
      })
    )
    unsubs.push(
      api.on(IPC.evSettingsChanged, (payload) => {
        const settings = payload as Settings
        currentSettings = settings
        applySettings(settings)
      })
    )
    unsubs.push(
      api.on(IPC.evReloadAvatar, () => {
        void reloadModel()
      })
    )
    unsubs.push(
      api.on(IPC.evEmotion, (payload) => {
        stage.setEmotion(asEmotion(payload))
      })
    )
    unsubs.push(
      api.on(IPC.evSpeak, (payload) => {
        void playSpeech(payload as SpeakPayload)
      })
    )
    unsubs.push(
      api.on(IPC.evStopSpeech, () => {
        stopSpeech()
      })
    )
    unsubs.push(
      api.on(IPC.evAction, (payload) => {
        const action = asAction(payload)
        if (action) stage.playAction(action)
      })
    )

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    window.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('dblclick', onDoubleClick)
    window.addEventListener('contextmenu', onContextMenu)
    frame = requestAnimationFrame(tick)

    const boot = async (): Promise<void> => {
      try {
        const init = (await api.getBootstrap()) as unknown as { settings: Settings; avatarState: AvatarState }
        if (disposed) return
        currentSettings = init.settings
        applySettings(init.settings, init.avatarState)
        await reloadModel({ settings: init.settings, avatarState: init.avatarState })
        if (disposed) return
        api.overlayReady()
      } catch (error) {
        if (disposed) return
        const message = error instanceof Error ? error.message : String(error)
        setFatal(`Не удалось запустить оверлей: ${message}`)
      }
    }
    void boot()

    return () => {
      disposed = true
      loadSeq++
      cancelAnimationFrame(frame)
      if (hoverRaf) cancelAnimationFrame(hoverRaf)
      clearNoticeTimer()
      if (scaleTimer) clearTimeout(scaleTimer)
      if (hideSubtitleTimer) clearTimeout(hideSubtitleTimer)
      if (endTimer) clearTimeout(endTimer)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('dblclick', onDoubleClick)
      window.removeEventListener('contextmenu', onContextMenu)
      for (const unsub of unsubs) unsub()
      try {
        audioEl.pause()
        audioEl.src = ''
      } catch {
        /* ignore */
      }
      if (currentUrl) URL.revokeObjectURL(currentUrl)
      void audioCtx?.close().catch(() => undefined)
      stage.dispose()
    }
  }, [])

  return (
    <div className={`overlay-root${chroma ? ' chroma' : ''}`} style={{ background: chroma ? chromaColor : 'transparent' }}>
      <canvas ref={canvasRef} className="avatar-canvas" />
      {badge && !fatal && <div className={`overlay-badge${badgeError ? ' error' : ''}`}>{badge}</div>}
      {fatal && (
        <div className="overlay-fatal">
          <strong>3D-оверлей не запустился</strong>
          <span>{fatal}</span>
        </div>
      )}
      {subtitle && subtitlesEnabled && !fatal && (
        <div className={`subtitle${subtitle.source === 'twitch' ? ' twitch' : ''}`}>
          <span className="subtitle-emoji">{EMOTION_EMOJI[subtitle.emotion] ?? '✨'}</span>
          <span className="subtitle-text">
            {subtitle.source === 'twitch' && <span className="subtitle-author">Twitch</span>}
            {subtitle.text}
          </span>
        </div>
      )}
    </div>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(<OverlayApp />)
