import { useEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { EMOTION_EMOJI, EMOTION_LABELS, EMOTIONS, type AvatarState, type ChatMessage, type Emotion } from '@shared/types'
import { Button } from '../components/ui'

interface ChatTabProps {
  messages: ChatMessage[]
  avatarState: AvatarState | null
  recording: boolean
  transcribing: boolean
  elapsedMs: number
  micLevel: number
  micDeviceLabel: string
  onToggleMic: () => void
  onSend: (text: string) => void
  onStopSpeech: () => void
  onClearHistory: () => void
  onEmotion: (emotion: Emotion) => void
  onAction: (action: string) => void
}

const QUICK_PROMPTS = ['Привет, Биджу!', 'Как дела?', 'Пошути!', 'Что ты умеешь?', 'Меня зовут Дмитрий']

const ACTION_CHIPS = [
  { id: 'wave', emoji: '👋', label: 'Помахать', hint: 'Биджу помашет рукой' },
  { id: 'dance', emoji: '💃', label: 'Станцевать', hint: 'Весёлый танец с прыжками и руками' },
  { id: 'stretch', emoji: '🙆', label: 'Потянуться', hint: 'Сладко потянуться и расправить крылья' },
  { id: 'spin', emoji: '🌀', label: 'Покрутиться', hint: 'Крутануться вокруг себя' }
]

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

export function ChatTab(props: ChatTabProps): JSX.Element {
  const [text, setText] = useState('')
  const listRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [props.messages])

  const send = (value?: string): void => {
    const body = (value ?? text).trim()
    if (!body) return
    props.onSend(body)
    if (value === undefined) setText('')
    textareaRef.current?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  const seconds = Math.floor(props.elapsedMs / 1000)
  const timerText = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`

  return (
    <div className="chat-tab">
      <div className="chat-toolbar">
        <div className="chat-toolbar-left">
          <div className="emotion-chips">
            <span className="chips-label">Эмоция:</span>
            {EMOTIONS.map((emotion) => (
              <button
                key={emotion}
                type="button"
                className="emotion-chip"
                title={`Показать эмоцию «${EMOTION_LABELS[emotion]}»`}
                onClick={() => props.onEmotion(emotion)}
              >
                <span>{EMOTION_EMOJI[emotion]}</span>
                <span>{EMOTION_LABELS[emotion]}</span>
              </button>
            ))}
          </div>
          <div className="emotion-chips action-chips">
            <span className="chips-label">Действия:</span>
            {ACTION_CHIPS.map((action) => (
              <button
                key={action.id}
                type="button"
                className="emotion-chip action-chip"
                title={action.hint}
                onClick={() => props.onAction(action.id)}
              >
                <span>{action.emoji}</span>
                <span>{action.label}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="chat-toolbar-actions">
          <Button variant="ghost" small onClick={props.onStopSpeech} title="Остановить текущую озвучку">
            ⏹ Стоп
          </Button>
          <Button
            variant="ghost"
            small
            onClick={() => {
              if (window.confirm('Очистить историю чата? Долговременные факты в памяти останутся.')) props.onClearHistory()
            }}
          >
            🗑 Очистить
          </Button>
        </div>
      </div>

      <div className="chat-list" ref={listRef}>
        {props.messages.length === 0 && (
          <div className="chat-empty">
            <div className="chat-empty-gem">◆</div>
            <h3>Привет! Я Биджу.</h3>
            <p>
              Сонная гемм-фейка, твоя личная вредность и 3D-компаньонка на рабочем столе. Напиши мне или нажми на микрофон —
              я отвечу голосом и покривляюсь.
            </p>
            <div className="quick-prompts">
              {QUICK_PROMPTS.map((prompt) => (
                <button key={prompt} type="button" className="quick-prompt" onClick={() => send(prompt)}>
                  {prompt}
                </button>
              ))}
            </div>
            <p className="chat-empty-note">
              Сейчас активен демо-режим? Загляни в раздел «Мозг», чтобы подключить OpenAI-совместимый API, Ollama, OpenRouter или OpenCode.
            </p>
          </div>
        )}

        {props.messages.map((msg) => {
          if (msg.role === 'system') {
            return (
              <div key={msg.id} className="chat-system">
                {msg.text}
              </div>
            )
          }
          const isUser = msg.role === 'user'
          return (
            <div key={msg.id} className={`chat-row ${isUser ? 'from-user' : 'from-assistant'}${msg.source === 'twitch' ? ' from-twitch' : ''}`}>
              <div className={`chat-bubble ${isUser ? 'user' : 'assistant'}${msg.error ? ' error' : ''}${msg.pending ? ' pending' : ''}`}>
                <div className="chat-meta">
                  {isUser ? (
                    msg.source === 'twitch' ? (
                      <>
                        <span className="twitch-badge">Twitch</span>
                        <span>{msg.author || 'Зритель'}</span>
                      </>
                    ) : (
                      <span>{msg.author || 'Ты'}</span>
                    )
                  ) : (
                    <>
                      <span className="assistant-name">◆ Биджу</span>
                      {msg.emotion && (
                        <span className="bubble-emotion" title={EMOTION_LABELS[msg.emotion]}>
                          {EMOTION_EMOJI[msg.emotion]} {EMOTION_LABELS[msg.emotion]}
                        </span>
                      )}
                    </>
                  )}
                  <span className="chat-time">{formatTime(msg.ts)}</span>
                </div>
                <div className="chat-text">
                  {msg.text}
                  {msg.pending && !msg.text && (
                    <span className="typing-dots" aria-label="Печатает">
                      <i />
                      <i />
                      <i />
                    </span>
                  )}
                  {msg.pending && msg.text && <span className="stream-caret" />}
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {props.recording && (
        <div className="recording-bar">
          <span className="rec-dot" />
          <span className="rec-label">Идёт запись… {timerText}</span>
          <span className="rec-level">
            <span className="rec-level-fill" style={{ width: `${Math.round(Math.min(1, props.micLevel) * 100)}%` }} />
          </span>
          <span className="rec-device" title="Активное устройство ввода">
            🎙 {props.micDeviceLabel || 'микрофон'}
          </span>
          <span className="rec-hint">Говорите, затем нажмите микрофон или Ctrl+Alt+Space</span>
          <Button variant="primary" small onClick={props.onToggleMic}>
            Распознать
          </Button>
        </div>
      )}
      {props.transcribing && (
        <div className="recording-bar transcribing">
          <span className="spinner" />
          <span className="rec-label">Whisper слушает и расшифровывает…</span>
        </div>
      )}

      <div className="chat-input-row">
        <button
          type="button"
          className={`mic-button${props.recording ? ' active' : ''}${props.transcribing ? ' busy' : ''}`}
          onClick={props.onToggleMic}
          disabled={props.transcribing}
          title={props.recording ? 'Остановить запись и распознать (Ctrl+Alt+Space)' : 'Записать голосовую команду (Ctrl+Alt+Space)'}
        >
          {props.transcribing ? <span className="spinner" /> : props.recording ? '■' : '🎙'}
        </button>
        <textarea
          ref={textareaRef}
          className="chat-input"
          placeholder="Напиши Биджу… (Enter — отправить, Shift+Enter — новая строка)"
          value={text}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <Button variant="primary" className="send-button" onClick={() => send()} disabled={!text.trim() || props.transcribing}>
          Отправить
        </Button>
      </div>
      <div className="chat-footnote">
        Голосовой ввод: <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> (работает из любого окна). Ответы озвучиваются в окне аватара.
        {props.avatarState && !props.avatarState.overlayReady && ' Оверлей ещё загружается…'}
      </div>
    </div>
  )
}
