import { useEffect, useState, type JSX } from 'react'
import type { DeepPartial, GithubStatus, Settings } from '@shared/types'
import type { SyncResult } from '@shared/api'
import { Badge, Button, Card, Field, Toggle } from '../components/ui'

interface GithubTabProps {
  settings: Settings
  status: GithubStatus | null
  projectRoot: string
  onPatch: (patch: DeepPartial<Settings>) => void
  onRefreshStatus: () => Promise<GithubStatus>
  onResetSection: () => void
  onToast: (kind: 'info' | 'ok' | 'warn' | 'error', text: string) => void
}

function remoteToWebUrl(remote: string | null): string | null {
  if (!remote) return null
  let m = remote.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i)
  if (!m) m = remote.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i)
  return m ? `https://github.com/${m[1]}/${m[2]}` : null
}

function repoNameFromRemote(remote: string | null): string | null {
  const url = remoteToWebUrl(remote)
  return url ? url.split('/').pop() || null : null
}

export function GithubTab(props: GithubTabProps): JSX.Element {
  const g = props.settings.github
  const status = props.status
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [lastResult, setLastResult] = useState<SyncResult | null>(null)
  const [confirmPush, setConfirmPush] = useState(false)
  const webUrl = remoteToWebUrl(status?.remote ?? null)

  useEffect(() => {
    // First open of the tab refreshes git/gh state in the background.
    void props.onRefreshStatus().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const refresh = async (): Promise<void> => {
    setBusy(true)
    try {
      await props.onRefreshStatus()
    } finally {
      setBusy(false)
    }
  }

  const sync = async (): Promise<void> => {
    setBusy(true)
    setLastResult(null)
    try {
      const res = await window.bijou.githubSync(message.trim() || undefined)
      setLastResult(res)
      if (res.ok) setMessage('')
      props.onToast(res.ok ? 'ok' : 'error', res.detail)
      await props.onRefreshStatus()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      setLastResult({ ok: false, detail })
      props.onToast('error', detail)
    } finally {
      setBusy(false)
      setConfirmPush(false)
    }
  }

  return (
    <div className="tab-grid">
      <Card
        title="GitHub: прогресс разработки"
        subtitle="Репозиторий проекта и автоматическая публикация рабочих этапов через git + GitHub CLI"
        tone={status?.error ? 'warn' : status?.authenticated ? 'ok' : 'default'}
        actions={
          <Button variant="ghost" small disabled={busy} onClick={() => void refresh()}>
            {busy ? 'Обновляю…' : '↻ Обновить статус'}
          </Button>
        }
      >
        <div className="status-row">
          <Badge tone={status?.ghAvailable ? 'ok' : 'error'}>gh {status?.ghAvailable ? status.ghVersion || 'установлен' : 'не найден'}</Badge>
          <Badge tone={status?.authenticated ? 'ok' : 'warn'}>{status?.authenticated ? `вход: ${status.account || 'выполнен'}` : 'нет авторизации'}</Badge>
          {status?.dirty ? <Badge tone="warn">изменений: {status.dirty}</Badge> : <Badge tone="ok">рабочее дерево чистое</Badge>}
          {Boolean(status?.ahead) && <Badge tone="warn">не отправлено коммитов: {status?.ahead}</Badge>}
        </div>
        {status?.error && <div className="error-box">{status.error}</div>}
        <div className="kv-grid">
          <div>
            <span className="kv-label">Папка репозитория</span>
            <code className="kv-value">{status?.repoDir || props.projectRoot}</code>
          </div>
          <div>
            <span className="kv-label">Ветка / remote</span>
            <code className="kv-value">
              {status?.branch || g.branch} → {g.remote} {status?.remote ? `(${status.remote})` : ''}
            </code>
          </div>
          <div>
            <span className="kv-label">Последний коммит</span>
            <code className="kv-value">{status?.lastCommit || '—'}</code>
          </div>
          <div>
            <span className="kv-label">Репозиторий на GitHub</span>
            <div className="kv-value">
              {webUrl ? (
                <button type="button" className="link-button" onClick={() => void window.bijou.openExternal(webUrl)}>
                  {webUrl}
                </button>
              ) : (
                '—'
              )}
            </div>
          </div>
        </div>

        <div className="form-grid">
          <Field label="Сообщение коммита (необязательно)" hint="Если оставить пустым, будет использовано «префикс: дата и время». Коммит и push выполняются одной кнопкой после подтверждения.">
            <input className="input" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Например: feat: добавить Twitch-чат и OBS-режим" />
          </Field>
        </div>
        {!confirmPush ? (
          <div className="button-row">
            <Button variant="primary" disabled={busy || !status?.authenticated} onClick={() => setConfirmPush(true)}>
              ☁ Синхронизировать с GitHub…
            </Button>
            <span className="muted-text">Будут выполнены <code>git add -A</code>, проверка запрещённых файлов, <code>git commit</code> и <code>git push</code>.</span>
          </div>
        ) : (
          <div className="confirm-inline">
            <strong>Опубликовать текущие изменения в {repoNameFromRemote(status?.remote ?? null) || 'репозиторий'}?</strong>
            <p>
              Ветка <code>{status?.branch || g.branch}</code>, remote <code>{g.remote}</code>. Встроенная защита отменит коммит, если в индекс попали{' '}
              <code>.env</code>, ключи, модель, веса или кэш.
            </p>
            <div className="button-row">
              <Button variant="primary" disabled={busy} onClick={() => void sync()}>
                {busy ? 'Публикую…' : 'Да, закоммитить и отправить'}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmPush(false)}>
                Отмена
              </Button>
            </div>
          </div>
        )}
        {lastResult && (
          <div className={`result-box ${lastResult.ok ? 'ok' : 'error'}`}>
            <strong>{lastResult.ok ? '✓ ' : '✕ '}</strong>
            {lastResult.detail}
          </div>
        )}
      </Card>

      <Card title="Автосохранение прогресса" subtitle="Периодический коммит и push рабочей папки (по умолчанию выключено)">
        <Toggle
          label="Автоматически синхронизировать изменения"
          hint="Таймер запускается при старте приложения и перезапускается при изменении настроек. Не оставляйте включённым, если в папке репозитория идёт активная правка файлов."
          checked={g.autoSync}
          onChange={(on) => props.onPatch({ github: { autoSync: on } })}
        />
        <div className="form-grid three">
          <Field label="Интервал, минут" hint="От 5 минут до 24 часов">
            <input type="number" min={5} max={1440} className="input" value={g.intervalMinutes} onChange={(e) => props.onPatch({ github: { intervalMinutes: Number(e.target.value) || 30 } })} />
          </Field>
          <Field label="Префикс коммита">
            <input className="input" value={g.commitPrefix} onChange={(e) => props.onPatch({ github: { commitPrefix: e.target.value } })} placeholder="chore(autosync)" />
          </Field>
          <Field label="Ветка" hint="Например, main">
            <input className="input" value={g.branch} onChange={(e) => props.onPatch({ github: { branch: e.target.value } })} placeholder="main" />
          </Field>
          <Field label="Remote">
            <input className="input" value={g.remote} onChange={(e) => props.onPatch({ github: { remote: e.target.value } })} placeholder="origin" />
          </Field>
          <Field label="Папка репозитория" hint="Пусто = папка проекта в dev-режиме. Для установленной сборки укажите путь к локальной копии репозитория." className="span-2">
            <input className="input" value={g.repoDir} onChange={(e) => props.onPatch({ github: { repoDir: e.target.value } })} placeholder={props.projectRoot} spellCheck={false} />
          </Field>
        </div>
        <p className="muted-text">
          В <code>.gitignore</code> уже исключены <code>node_modules</code>, <code>.venv</code>, <code>out</code>, <code>release</code>, <code>.env*</code>, файлы модели{' '}
          <code>*.glb/*.gltf/*.fbx/*.vrm</code>, веса <code>*.gguf/*.safetensors/*.onnx</code>, кэши и логи. Дополнительно синхронизатор отказывается коммитить эти
          файлы, даже если они попали в индекс. Скрипт для ручной публикации из терминала: <code>npm run autopush -- "сообщение"</code>.
        </p>
        <div className="card-footer">
          <Button
            variant="ghost"
            small
            onClick={() => {
              if (window.confirm('Сбросить настройки раздела «GitHub»?')) props.onResetSection()
            }}
          >
            Сбросить раздел
          </Button>
        </div>
      </Card>
    </div>
  )
}
