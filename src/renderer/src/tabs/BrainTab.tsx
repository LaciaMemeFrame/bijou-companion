import { useState, type JSX } from 'react'
import { PROVIDER_PRESETS } from '@shared/defaults'
import type { BrainProvider, DeepPartial, Settings, Statuses, TestResult } from '@shared/types'
import { Badge, Button, Card, Field, Toggle } from '../components/ui'

interface BrainTabProps {
  settings: Settings
  brainStatus: Statuses['brain'] | null
  opencodeStatus: Statuses['opencode'] | null
  onPatch: (patch: DeepPartial<Settings>) => void
  onResetSection: () => void
  onToast: (kind: 'info' | 'ok' | 'warn' | 'error', text: string) => void
}

const PROVIDER_ORDER: BrainProvider[] = ['demo', 'openai', 'ollama', 'openrouter', 'opencode']

export function BrainTab(props: BrainTabProps): JSX.Element {
  const b = props.settings.brain
  const preset = PROVIDER_PRESETS[b.provider]
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [opencodePrompt, setOpencodePrompt] = useState('Ответь одним словом: работает')
  const [opencodeTesting, setOpencodeTesting] = useState(false)
  const [opencodeResult, setOpencodeResult] = useState<TestResult | null>(null)
  const [showKey, setShowKey] = useState(false)

  const changeProvider = (id: BrainProvider): void => {
    const p = PROVIDER_PRESETS[id]
    const patch: DeepPartial<Settings> = {
      brain: {
        provider: id,
        baseUrl: p.defaults.baseUrl,
        model: p.defaults.model
      }
    }
    if (id === 'ollama' && !b.apiKey.trim()) patch.brain = { ...patch.brain, apiKey: 'ollama' }
    setTestResult(null)
    props.onPatch(patch)
  }

  const testBrain = async (): Promise<void> => {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.bijou.testBrain()
      setTestResult(res)
      props.onToast(res.ok ? 'ok' : 'error', res.ok ? 'Подключение к мозгу работает' : res.detail)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setTestResult({ ok: false, detail: msg })
      props.onToast('error', msg)
    } finally {
      setTesting(false)
    }
  }

  const testOpencode = async (): Promise<void> => {
    setOpencodeTesting(true)
    setOpencodeResult(null)
    try {
      const res = await window.bijou.opencodeTest(opencodePrompt)
      setOpencodeResult(res)
      props.onToast(res.ok ? 'ok' : 'error', res.ok ? 'OpenCode ответил' : res.detail)
    } catch (error) {
      setOpencodeResult({ ok: false, detail: error instanceof Error ? error.message : String(error) })
    } finally {
      setOpencodeTesting(false)
    }
  }

  const needsConnection = b.provider !== 'demo' && b.provider !== 'opencode'

  return (
    <div className="tab-grid">
      <Card
        title="Мозг и выбор модели"
        subtitle="OpenAI-совместимые API, Ollama, OpenRouter, OpenCode CLI или демо-режим без сети"
        tone={props.brainStatus?.ready ? 'ok' : 'warn'}
        actions={
          <Button variant="primary" small disabled={testing} onClick={() => void testBrain()}>
            {testing ? 'Проверяю…' : '⚡ Проверить подключение'}
          </Button>
        }
      >
        <div className="provider-list">
          {PROVIDER_ORDER.map((id) => {
            const p = PROVIDER_PRESETS[id]
            return (
              <button
                key={id}
                type="button"
                className={`provider-card${b.provider === id ? ' active' : ''}`}
                onClick={() => changeProvider(id)}
              >
                <span className="provider-name">{p.label}</span>
                <span className="provider-desc">{p.description}</span>
              </button>
            )
          })}
        </div>
        <div className="status-row">
          <Badge tone={props.brainStatus?.ready ? 'ok' : 'warn'}>
            {props.brainStatus?.ready ? 'Готов' : 'Требует настройки'}
          </Badge>
          <span className="muted-text">{props.brainStatus?.detail}</span>
        </div>

        {needsConnection && (
          <>
            <div className="form-grid two">
              <Field label="Base URL" hint="Без /chat/completions — он добавится автоматически. Для Ollama обычно http://127.0.0.1:11434/v1.">
                <input className="input" value={b.baseUrl} onChange={(e) => props.onPatch({ brain: { baseUrl: e.target.value } })} placeholder={preset.defaults.baseUrl || 'https://api.openai.com/v1'} spellCheck={false} />
              </Field>
              <Field label="Модель" hint="Точное имя модели у провайдера. Кнопка проверки покажет список доступных моделей, если /models поддерживается.">
                <input className="input" list="brain-model-list" value={b.model} onChange={(e) => props.onPatch({ brain: { model: e.target.value } })} placeholder={preset.defaults.model || 'gpt-4o-mini'} spellCheck={false} />
                <datalist id="brain-model-list">
                  {(testResult?.models || []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </Field>
              <Field
                label={b.provider === 'ollama' ? 'API-ключ (для Ollama не нужен)' : 'API-ключ'}
                hint="Ключ шифруется через Electron safeStorage и хранится в папке данных приложения, а не в репозитории."
                className="span-2"
              >
                <div className="input-with-button">
                  <input
                    className="input"
                    type={showKey ? 'text' : 'password'}
                    autoComplete="off"
                    value={b.apiKey}
                    onChange={(e) => props.onPatch({ brain: { apiKey: e.target.value } })}
                    placeholder={b.provider === 'ollama' ? 'ollama' : 'sk-…'}
                    spellCheck={false}
                  />
                  <Button variant="ghost" small onClick={() => setShowKey((v) => !v)}>
                    {showKey ? 'Скрыть' : 'Показать'}
                  </Button>
                </div>
              </Field>
            </div>
            {b.provider === 'openrouter' && (
              <p className="muted-text">
                Для OpenRouter можно выбрать любую модель из каталога, например <code>openai/gpt-4o-mini</code>, <code>anthropic/claude-3.5-sonnet</code>,{' '}
                <code>google/gemini-flash-1.5</code>. Кнопка проверки покажет доступные модели.
              </p>
            )}
          </>
        )}

        {b.provider === 'demo' && (
          <p className="muted-text">
            Демо-режим не требует ключей и интернета: Биджу отвечает заготовленными шутками, распознаёт имя пользователя, ставит эмоции и сохраняет факты в память.
            Он нужен, чтобы сразу проверить голос, липсинк, Twitch и оверлей. Для полноценного общения выберите провайдера выше.
          </p>
        )}
        {b.provider === 'opencode' && (
          <p className="muted-text">
            OpenCode CLI — полноценный мозг Биджу в этом режиме: он отвечает от лица персонажа, а когда ты просишь что-то сделать на ПК («открой Проводник»,
            «сделай скриншот», «посмотри файлы», «запусти команду»), сначала строит план из инструментов ниже, затем Bijou выполняет его (опасные действия — только
            после твоего подтверждения), и OpenCode комментирует результат. Для сложных задач используется <code>opencode_task</code>. API-ключи не нужны —
            достаточно установленного и авторизованного OpenCode CLI.
          </p>
        )}

        {testResult && (
          <div className={`result-box ${testResult.ok ? 'ok' : 'error'}`}>
            <strong>{testResult.ok ? '✓ ' : '✕ '}</strong>
            {testResult.detail}
            {typeof testResult.latencyMs === 'number' && <span className="muted-text"> · {testResult.latencyMs} мс</span>}
          </div>
        )}

        <div className="form-grid three">
          <Field label="Температура" hint={`${b.temperature.toFixed(2)} — выше = креативнее и непредсказуемее`}>
            <input type="range" min={0} max={1.6} step={0.05} value={b.temperature} className="range" onChange={(e) => props.onPatch({ brain: { temperature: Number(e.target.value) } })} />
          </Field>
          <Field label="Максимум токенов ответа">
            <input type="number" min={64} max={2048} step={16} className="input" value={b.maxTokens} onChange={(e) => props.onPatch({ brain: { maxTokens: Number(e.target.value) || 420 } })} />
          </Field>
          <Field label="История диалога (реплик)" hint="Сколько последних реплик отправлять модели вместе с долговременной памятью.">
            <input type="number" min={0} max={40} step={1} className="input" value={b.historyTurns} onChange={(e) => props.onPatch({ brain: { historyTurns: Number(e.target.value) || 0 } })} />
          </Field>
        </div>
      </Card>

      <Card title="Характер и память" subtitle="Системный промпт, имя персонажа и дополнительные пожелания">
        <div className="form-grid two">
          <Field label="Имя персонажа">
            <input className="input" value={b.personaName} onChange={(e) => props.onPatch({ brain: { personaName: e.target.value } })} placeholder="Биджу" />
          </Field>
          <div />
          <Field
            label="Дополнительные пожелания к характеру"
            hint="Добавляется в конец системного промпта. Например: «Называй меня Шефом», «Шути про котиков», «Не используй слово “кринж”»."
            className="span-2"
          >
            <textarea className="textarea" rows={4} value={b.extraPrompt} onChange={(e) => props.onPatch({ brain: { extraPrompt: e.target.value } })} placeholder="Например: обращайся ко мне «Шеф» и иногда вспоминай, что я обещал лечь спать пораньше." />
          </Field>
        </div>
        <p className="muted-text">
          Базовый характер уже зашит в промпт: тёплая, озорная, слегка саркастичная гемм-фейка, которая шутит, по-доброму подкалывает, ярко выражает эмоции тегами{' '}
          <code>[emotion:…]</code> и запоминает важные факты тегом <code>[remember: …]</code>. Долговременная память хранится локально в <code>memory.json</code> и
          подмешивается в каждый запрос.
        </p>
      </Card>

      <Card title="Управление компьютером" subtitle="Встроенные инструменты с подтверждением опасных действий + делегирование задач OpenCode">
        <Toggle
          label="Разрешить Биджу управлять компьютером"
          hint="Модель сможет открывать программы и ссылки, читать папки и файлы, а изменяющие действия выполнять только после вашего подтверждения в модальном окне."
          checked={b.toolsEnabled}
          onChange={(on) => props.onPatch({ brain: { toolsEnabled: on } })}
        />
        <div className="radio-cards">
          <button
            type="button"
            className={`radio-card${b.pcEngine === 'builtin' ? ' active' : ''}`}
            onClick={() => props.onPatch({ brain: { pcEngine: 'builtin' } })}
          >
            <strong>Встроенные инструменты + OpenCode</strong>
            <span>open_app, open_folder, open_url, take_screenshot, list_directory, read_file, write_file, delete_path (в корзину), run_shell (PowerShell), opencode_task.</span>
          </button>
          <button
            type="button"
            className={`radio-card${b.pcEngine === 'opencode' ? ' active' : ''}`}
            onClick={() => props.onPatch({ brain: { pcEngine: 'opencode' } })}
          >
            <strong>Только OpenCode-агент</strong>
            <span>Чтение и открытие — встроенно; любые изменения и команды — через задачу агенту OpenCode (одно подтверждение на задачу).</span>
          </button>
        </div>
        <Toggle
          label="Автоматически разрешать безопасные инструменты"
          hint="Просмотр папок/файлов, open_url, open_app из белого списка, установка эмоций и запись фактов. Запись, удаление, PowerShell и OpenCode всегда требуют подтверждения."
          checked={b.autoApproveSafe}
          onChange={(on) => props.onPatch({ brain: { autoApproveSafe: on } })}
        />
        <div className="tool-list">
          <span className="chip">open_app</span>
          <span className="chip">open_folder</span>
          <span className="chip">open_url</span>
          <span className="chip">take_screenshot</span>
          <span className="chip">list_directory</span>
          <span className="chip">read_file</span>
          <span className="chip chip-warn">write_file · подтверждение</span>
          <span className="chip chip-warn">delete_path · подтверждение</span>
          <span className="chip chip-danger">run_shell · подтверждение</span>
          <span className="chip chip-danger">opencode_task · подтверждение</span>
          <span className="chip">play_animation</span>
          <span className="chip">remember_fact</span>
          <span className="chip">set_emotion</span>
        </div>
        <p className="muted-text">
          Все опасные вызовы показываются в модальном окне с аргументами и кнопками «Разрешить» / «Отклонить». Таймаут означает отказ, автоодобрения нет. Команды вроде{' '}
          <code>format</code>, <code>diskpart</code>, <code>shutdown</code> и удаление корня диска помечаются как особо опасные.
        </p>
      </Card>

      <Card
        title="OpenCode CLI"
        subtitle="Локальный агент для программирования и сложных задач на компьютере"
        tone={props.opencodeStatus?.available ? 'ok' : 'warn'}
      >
        <div className="status-row">
          <Badge tone={props.opencodeStatus?.available ? 'ok' : 'error'}>
            {props.opencodeStatus?.available ? 'CLI найден' : 'CLI не найден'}
          </Badge>
          {props.opencodeStatus?.version && <Badge tone="accent">{props.opencodeStatus.version}</Badge>}
          <span className="mono-line">{props.opencodeStatus?.path || 'путь не задан'}</span>
        </div>
        {props.opencodeStatus?.error && <div className="error-box">{props.opencodeStatus.error}</div>}
        <div className="form-grid two">
          <Field label="Путь к opencode-cli.exe" hint="Пусто = автоопределение (стандартная установка OpenCode Desktop) или команда opencode из PATH.">
            <input className="input" value={b.opencodePath} onChange={(e) => props.onPatch({ brain: { opencodePath: e.target.value } })} placeholder="C:\Users\…\AppData\Local\Programs\ai.opencode.desktop\opencode-cli.exe" spellCheck={false} />
          </Field>
          <Field label="Модель OpenCode (необязательно)" hint="Формат provider/model. Пусто = модель OpenCode по умолчанию.">
            <input className="input" value={b.opencodeModel} onChange={(e) => props.onPatch({ brain: { opencodeModel: e.target.value } })} placeholder="например, opencode/big-pickle" spellCheck={false} />
          </Field>
        </div>
        <div className="form-grid">
          <Field label="Тестовая задача для OpenCode" hint="Выполняется без --auto: если агенту понадобится инструмент, он может запросить разрешение в CLI. Для реальных задач из чата подтверждение выдаётся в Bijou.">
            <div className="input-with-button">
              <input className="input" value={opencodePrompt} onChange={(e) => setOpencodePrompt(e.target.value)} />
              <Button variant="secondary" small disabled={opencodeTesting || !opencodePrompt.trim()} onClick={() => void testOpencode()}>
                {opencodeTesting ? 'Выполняю…' : 'Запустить тест'}
              </Button>
            </div>
          </Field>
        </div>
        {opencodeResult && (
          <div className={`result-box ${opencodeResult.ok ? 'ok' : 'error'}`}>
            <strong>{opencodeResult.ok ? '✓ ' : '✕ '}</strong>
            {opencodeResult.detail}
          </div>
        )}
        <div className="card-footer">
          <Button
            variant="ghost"
            small
            onClick={() => {
              if (window.confirm('Сбросить настройки раздела «Мозг»? API-ключ будет очищен.')) props.onResetSection()
            }}
          >
            Сбросить раздел
          </Button>
        </div>
      </Card>
    </div>
  )
}
