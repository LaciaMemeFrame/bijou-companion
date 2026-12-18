import { useEffect, useState, type JSX } from 'react'
import type { DeepPartial, Settings, TwitchStatus } from '@shared/types'
import { Badge, Button, Card, Field, Toggle } from '../components/ui'

interface TwitchTabProps {
  settings: Settings
  twitchStatus: TwitchStatus | null
  onPatch: (patch: DeepPartial<Settings>) => void
  onResetSection: () => void
  onToast: (kind: 'info' | 'ok' | 'warn' | 'error', text: string) => void
}

function parseList(text: string): string[] {
  return [...new Set(text.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean))]
}

export function TwitchTab(props: TwitchTabProps): JSX.Element {
  const t = props.settings.twitch
  const status = props.twitchStatus
  const [wordsText, setWordsText] = useState(t.blockedWords.join('\n'))
  const [usersText, setUsersText] = useState(t.blockedUsers.join('\n'))
  const [simText, setSimText] = useState('Привет, Биджу! Расскажи шутку, а то в чате скучно.')
  const [simAuthor, setSimAuthor] = useState('ТестовыйЗритель')
  const [busy, setBusy] = useState(false)

  useEffect(() => setWordsText(t.blockedWords.join('\n')), [t.blockedWords])
  useEffect(() => setUsersText(t.blockedUsers.join('\n')), [t.blockedUsers])

  const connect = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.bijou.twitchConnect()
    } finally {
      setBusy(false)
    }
  }

  const disconnect = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.bijou.twitchDisconnect()
    } finally {
      setBusy(false)
    }
  }

  const simulate = async (): Promise<void> => {
    if (!simText.trim()) return
    if (!t.enabled) {
      props.onToast('warn', 'Сначала включите «Отвечать в Twitch-чате» — иначе сообщение будет отфильтровано.')
      return
    }
    await window.bijou.twitchSimulate(simText.trim(), simAuthor.trim() || undefined)
    props.onToast('info', 'Сообщение отправлено в фильтр Twitch. Если не ответила — сработал кулдаун или лимит длины.')
  }

  const stateTone = status?.state === 'connected' ? 'ok' : status?.state === 'error' ? 'error' : status?.state === 'connecting' ? 'warn' : 'muted'
  const stateLabel =
    status?.state === 'connected'
      ? 'В чате'
      : status?.state === 'connecting'
        ? 'Подключение…'
        : status?.state === 'error'
          ? 'Ошибка'
          : 'Не подключено'

  return (
    <div className="tab-grid">
      <Card
        title="Twitch-чат"
        subtitle="Анонимное чтение чата через IRC WebSocket (без OAuth и без отправки сообщений в чат)"
        tone={status?.state === 'error' ? 'warn' : 'default'}
        actions={
          <>
            <Button variant="primary" small disabled={busy || !t.channel.trim()} onClick={() => void connect()}>
              {busy ? '…' : 'Подключить чат'}
            </Button>
            <Button variant="ghost" small disabled={busy || status?.state === 'disconnected'} onClick={() => void disconnect()}>
              Отключить
            </Button>
          </>
        }
      >
        <Toggle
          label="Отвечать в Twitch-чате"
          hint="Включает автоподключение к чату при запуске и голосовые ответы зрителям. Если выключено, входящие сообщения игнорируются."
          checked={t.enabled}
          onChange={(on) => props.onPatch({ twitch: { enabled: on } })}
        />
        <div className="form-grid two">
          <Field label="Канал Twitch" hint="Имя канала без @ и #, например laciamemeframe. Подключение анонимное (justinfan), только чтение.">
            <input className="input" value={t.channel} onChange={(e) => props.onPatch({ twitch: { channel: e.target.value.replace(/^[#@]+/, '') } })} placeholder="laciamemeframe" spellCheck={false} />
          </Field>
          <div className="field">
            <span className="field-label">Статус</span>
            <div className="status-row">
              <Badge tone={stateTone}>{stateLabel}</Badge>
              <span className="muted-text">{status?.detail || 'Не подключено'}</span>
            </div>
            <span className="field-hint">В очереди ответов: {status?.queued ?? 0}</span>
          </div>
        </div>
      </Card>

      <Card title="Фильтрация сообщений" subtitle="Защита от спама, ботов, команд и нежелательных тем">
        <div className="form-grid four">
          <Field label="Мин. длина">
            <input type="number" min={0} max={100} className="input" value={t.minLength} onChange={(e) => props.onPatch({ twitch: { minLength: Number(e.target.value) || 0 } })} />
          </Field>
          <Field label="Макс. длина">
            <input type="number" min={5} max={500} className="input" value={t.maxLength} onChange={(e) => props.onPatch({ twitch: { maxLength: Number(e.target.value) || 220 } })} />
          </Field>
          <Field label="Общий кулдаун, с" hint="Пауза между ответами любым зрителям">
            <input type="number" min={0} max={600} className="input" value={t.cooldownSec} onChange={(e) => props.onPatch({ twitch: { cooldownSec: Number(e.target.value) || 0 } })} />
          </Field>
          <Field label="Кулдаун зрителя, с" hint="Как часто один зритель может получать ответ">
            <input type="number" min={0} max={3600} className="input" value={t.userCooldownSec} onChange={(e) => props.onPatch({ twitch: { userCooldownSec: Number(e.target.value) || 0 } })} />
          </Field>
        </div>
        <div className="toggle-grid">
          <Toggle label="Игнорировать команды с !" hint="Сообщения, начинающиеся с «!», не попадают к Биджу." checked={t.ignoreCommands} onChange={(v) => props.onPatch({ twitch: { ignoreCommands: v } })} />
          <Toggle label="Игнорировать известных ботов" hint="Nightbot, StreamElements, Streamlabs, Moobot, Fossabot и др." checked={t.ignoreBots} onChange={(v) => props.onPatch({ twitch: { ignoreBots: v } })} />
          <Toggle label="Озвучивать ответы зрителям" hint="Если выключить, ответы будут только текстом в панели чата." checked={t.speakReplies} onChange={(v) => props.onPatch({ twitch: { speakReplies: v } })} />
          <Toggle label="Обращаться к зрителю по нику" hint="Подсказывает модели назвать автора сообщения." checked={t.mentionViewer} onChange={(v) => props.onPatch({ twitch: { mentionViewer: v } })} />
        </div>
        <div className="form-grid three">
          <Field label="Максимум сообщений в очереди" hint="Лишние сообщения отбрасываются, чтобы Биджу не отставала от чата.">
            <input type="number" min={1} max={50} className="input" value={t.maxQueue} onChange={(e) => props.onPatch({ twitch: { maxQueue: Number(e.target.value) || 4 } })} />
          </Field>
          <Field label="Запрещённые слова" hint="По одному на строку; проверка без учёта регистра.">
            <textarea className="textarea" rows={3} value={wordsText} onChange={(e) => setWordsText(e.target.value)} onBlur={() => props.onPatch({ twitch: { blockedWords: parseList(wordsText) } })} placeholder="спойлер&#10;политика" />
          </Field>
          <Field label="Заблокированные пользователи" hint="Ники через запятую или с новой строки.">
            <textarea className="textarea" rows={3} value={usersText} onChange={(e) => setUsersText(e.target.value)} onBlur={() => props.onPatch({ twitch: { blockedUsers: parseList(usersText) } })} placeholder="baduser, spammer" />
          </Field>
        </div>
        <p className="muted-text">
          Дополнительно отбрасываются сообщения, состоящие только из ссылки, дубликаты по кулдауну и сообщения сверх лимита очереди. Сообщения зрителей передаются
          модели как обычный чат: системный промпт запрещает выполнять команды управления ПК из Twitch и раскрывать внутренние инструкции.
        </p>
        <div className="card-footer">
          <Button
            variant="ghost"
            small
            onClick={() => {
              if (window.confirm('Сбросить настройки Twitch?')) props.onResetSection()
            }}
          >
            Сбросить раздел
          </Button>
        </div>
      </Card>

      <Card title="Проверка без стрима" subtitle="Симулирует сообщение зрителя и прогоняет его через те же фильтры, LLM, TTS и анимацию">
        <div className="form-grid two">
          <Field label="Текст сообщения">
            <input className="input" value={simText} onChange={(e) => setSimText(e.target.value)} />
          </Field>
          <Field label="Ник зрителя">
            <input className="input" value={simAuthor} onChange={(e) => setSimAuthor(e.target.value)} />
          </Field>
        </div>
        <div className="button-row">
          <Button variant="secondary" onClick={() => void simulate()} disabled={!simText.trim()}>
            💬 Симулировать сообщение
          </Button>
          <span className="muted-text">Для проверки должны быть включены «Отвечать в Twitch-чате» и настроенный мозг (демо-режим тоже подойдёт).</span>
        </div>
      </Card>
    </div>
  )
}
