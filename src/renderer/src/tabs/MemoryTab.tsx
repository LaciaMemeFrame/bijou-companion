import { useState, type JSX } from 'react'
import type { MemoryFact, MemoryStats } from '@shared/types'
import { Badge, Button, Card, Field } from '../components/ui'

interface MemoryTabProps {
  memory: MemoryFact[]
  stats: MemoryStats
  onAdd: (text: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onClearAll: () => Promise<void>
  onClearHistory: () => Promise<void>
}

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

export function MemoryTab(props: MemoryTabProps): JSX.Element {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const add = async (): Promise<void> => {
    const clean = text.trim()
    if (!clean) return
    setBusy(true)
    try {
      await props.onAdd(clean)
      setText('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="tab-grid">
      <Card title="Долговременная память" subtitle="Факты о пользователе и прошлых разговорах, которые Биджу помнит между запусками" className="span-2">
        <div className="stat-grid compact">
          <div className="stat">
            <span className="stat-value">{props.stats.facts}</span>
            <span className="stat-label">фактов в памяти</span>
          </div>
          <div className="stat">
            <span className="stat-value">{props.stats.messages}</span>
            <span className="stat-label">сообщений в истории</span>
          </div>
          <div className="stat stat-wide">
            <span className="stat-label">Хранилище</span>
            <span className="stat-value small">memory.json в папке данных приложения</span>
          </div>
        </div>

        <div className="form-grid">
          <Field label="Добавить факт вручную" hint="Например: «Пользователя зовут Дмитрий», «Любит игры про поезда», «Не ест лук». Факт попадёт в системный промпт следующих разговоров.">
            <div className="input-with-button">
              <input
                className="input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void add()
                }}
                placeholder="Что Биджу стоит запомнить?"
              />
              <Button variant="primary" onClick={() => void add()} disabled={busy || !text.trim()}>
                Запомнить
              </Button>
            </div>
          </Field>
        </div>

        {props.memory.length === 0 ? (
          <div className="empty-list">
            <div className="empty-list-icon">🧠</div>
            <p>
              Память пока пуста. Биджу сама сохраняет важные факты, когда модель добавляет в ответ тег <code>[remember: …]</code>, или вызывает инструмент{' '}
              <code>remember_fact</code>. Ещё можно добавлять факты вручную выше.
            </p>
          </div>
        ) : (
          <ul className="fact-list">
            {props.memory.map((fact) => (
              <li key={fact.id} className="fact-item">
                <div className="fact-main">
                  <span className="fact-text">{fact.text}</span>
                  <span className="fact-meta">
                    <Badge tone={fact.source === 'manual' ? 'accent' : 'muted'}>
                      {fact.source === 'manual' ? 'вручную' : fact.source.startsWith('twitch') ? 'Twitch' : fact.source.startsWith('tool') ? 'инструмент' : 'из чата'}
                    </Badge>
                    <span>{formatDate(fact.createdAt)}</span>
                  </span>
                </div>
                <Button variant="ghost" small onClick={() => void props.onDelete(fact.id)} title="Забыть факт">
                  ✕
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="danger-zone">
          <div>
            <strong>Очистка данных</strong>
            <p className="muted-text">Историю чата можно очистить отдельно. Полная очистка удаляет и историю, и все факты долговременной памяти.</p>
          </div>
          <div className="button-row">
            <Button
              variant="secondary"
              small
              onClick={() => {
                if (window.confirm('Очистить только историю чата? Факты памяти останутся.')) void props.onClearHistory()
              }}
            >
              Очистить историю чата
            </Button>
            <Button
              variant="danger"
              small
              onClick={() => {
                if (window.confirm('Полностью очистить память и историю чата? Это действие нельзя отменить.')) void props.onClearAll()
              }}
            >
              Забыть всё
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
