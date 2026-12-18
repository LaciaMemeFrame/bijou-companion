import { useCallback, useEffect, useRef, useState } from 'react'
import { WavRecorder, formatMicError } from './recorder'

export interface VoiceRecorderState {
  recording: boolean
  transcribing: boolean
  elapsedMs: number
  level: number
  toggle: () => void
  cancel: () => void
}

export function useVoiceRecorder(options: {
  onTranscribed: (text: string) => void
  onError: (message: string) => void
}): VoiceRecorderState {
  const [recording, setRecording] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [level, setLevel] = useState(0)
  const recorderRef = useRef<WavRecorder | null>(null)
  const timerRef = useRef<number | null>(null)
  const startedAtRef = useRef(0)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const stopRef = useRef<() => void>(() => undefined)
  const busyRef = useRef(false)

  const clearTimer = (): void => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }

  const stop = useCallback((): void => {
    clearTimer()
    const rec = recorderRef.current
    recorderRef.current = null
    setRecording(false)
    setLevel(0)
    if (!rec) return
    const result = rec.stop()
    setElapsedMs(0)
    if (!result || result.durationMs < 350) {
      optionsRef.current.onError('Слишком короткая запись — удерживайте микрофон чуть дольше.')
      return
    }
    busyRef.current = true
    setTranscribing(true)
    void window.bijou
      .transcribe(result.wav, 'audio/wav')
      .then((res) => {
        if (res.ok && res.text.trim()) optionsRef.current.onTranscribed(res.text.trim())
        else optionsRef.current.onError(res.error || 'Речь не распознана — попробуйте ещё раз.')
      })
      .catch((error: unknown) => optionsRef.current.onError(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        busyRef.current = false
        setTranscribing(false)
      })
  }, [])
  stopRef.current = stop

  const start = useCallback(async (): Promise<void> => {
    if (busyRef.current || recorderRef.current) return
    const rec = new WavRecorder(() => stopRef.current())
    try {
      await rec.start()
      recorderRef.current = rec
      startedAtRef.current = Date.now()
      setElapsedMs(0)
      setRecording(true)
      clearTimer()
      timerRef.current = window.setInterval(() => {
        setElapsedMs(Date.now() - startedAtRef.current)
        setLevel(rec.level)
      }, 90)
    } catch (error) {
      optionsRef.current.onError(formatMicError(error))
    }
  }, [])

  const toggle = useCallback((): void => {
    if (busyRef.current) return
    if (recorderRef.current) stop()
    else void start()
  }, [start, stop])

  const cancel = useCallback((): void => {
    clearTimer()
    recorderRef.current?.cancel()
    recorderRef.current = null
    setRecording(false)
    setElapsedMs(0)
    setLevel(0)
  }, [])

  useEffect(() => {
    return () => {
      clearTimer()
      recorderRef.current?.cancel()
      recorderRef.current = null
    }
  }, [])

  return { recording, transcribing, elapsedMs, level, toggle, cancel }
}
