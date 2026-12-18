import { useState, type JSX } from 'react'
import type { AvatarState, DeepPartial, ModelInspection, Settings } from '@shared/types'
import { Badge, Button, Card, Field, Toggle } from '../components/ui'

interface AvatarTabProps {
  model: ModelInspection
  settings: Settings
  avatarState: AvatarState | null
  onPatch: (patch: DeepPartial<Settings>) => void
  onChooseModel: () => Promise<void>
  onResetModelPath: () => Promise<void>
  onInspectModel: () => Promise<void>
  onResetSection: () => void
  onSetOverlayVisible: (visible: boolean) => void
}

function formatBytes(bytes: number): string {
  if (!bytes) return '—'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`
  return `${(bytes / 1024 / 1024).toFixed(2)} МБ`
}

export function AvatarTab(props: AvatarTabProps): JSX.Element {
  const { model, settings, avatarState } = props
  const a = settings.avatar
  const [busy, setBusy] = useState<string | null>(null)

  const run = async (key: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const rigLabel =
    model.rigMode === 'procedural-virtual-rig'
      ? 'Процедурный виртуальный риг'
      : model.rigMode === 'skeletal-morph'
        ? 'Скелет / blendshapes'
        : 'Не определён'

  return (
    <div className="tab-grid">
      <Card
        className="span-2"
        title="3D-модель Koseki Bijou SleepSuit"
        subtitle="Целевой ассет: Sketchfab ID cbfdb0fdc2574b4d9f249bef30b5e7ad · .glb / .gltf / .fbx / .vrm"
        tone={model.found ? 'ok' : 'warn'}
        actions={
          <>
            <Button variant="secondary" small disabled={busy !== null} onClick={() => void run('choose', props.onChooseModel)}>
              {busy === 'choose' ? 'Выбираю…' : '📂 Выбрать файл…'}
            </Button>
            <Button variant="ghost" small disabled={busy !== null || !a.modelPath} onClick={() => void run('reset', props.onResetModelPath)}>
              Сбросить путь
            </Button>
            <Button variant="ghost" small disabled={busy !== null} onClick={() => void run('inspect', props.onInspectModel)}>
              {busy === 'inspect' ? 'Анализирую…' : '↻ Переанализировать'}
            </Button>
          </>
        }
      >
        {model.found ? (
          <>
            <div className="model-headline">
              <div className="model-file-icon">◆</div>
              <div className="model-file-info">
                <div className="model-file-name">{model.fileName}</div>
                <div className="model-file-path" title={model.path || ''}>
                  {model.path}
                </div>
              </div>
              <Badge tone={model.rigMode === 'procedural-virtual-rig' ? 'accent' : 'ok'}>{rigLabel}</Badge>
            </div>
            <div className="stat-grid">
              <div className="stat">
                <span className="stat-value">{model.triangleCount.toLocaleString('ru-RU')}</span>
                <span className="stat-label">треугольников</span>
              </div>
              <div className="stat">
                <span className="stat-value">{model.vertexCount.toLocaleString('ru-RU')}</span>
                <span className="stat-label">вершин</span>
              </div>
              <div className="stat">
                <span className="stat-value">{model.meshCount}</span>
                <span className="stat-label">мешей</span>
              </div>
              <div className="stat">
                <span className="stat-value">{model.skins.reduce((n, s) => n + s.jointCount, 0)}</span>
                <span className="stat-label">костей скелета</span>
              </div>
              <div className="stat">
                <span className="stat-value">{model.morphTargets.reduce((n, m) => n + m.names.length, 0)}</span>
                <span className="stat-label">blendshapes</span>
              </div>
              <div className="stat">
                <span className="stat-value">{model.animations.length}</span>
                <span className="stat-label">анимаций</span>
              </div>
              <div className="stat">
                <span className="stat-value">{model.materialCount}</span>
                <span className="stat-label">материалов</span>
              </div>
              <div className="stat">
                <span className="stat-value">{formatBytes(model.bytes)}</span>
                <span className="stat-label">размер файла</span>
              </div>
            </div>
            {model.bounds && (
              <div className="model-bounds">
                Габариты (модельные единицы): {model.bounds.min.map((v) => v.toFixed(2)).join(' × ')} → {model.bounds.max.map((v) => v.toFixed(2)).join(' × ')}
              </div>
            )}
            {model.notes.length > 0 && (
              <div className="notice-list">
                {model.notes.map((note, i) => (
                  <div key={i} className="notice-line">
                    {note}
                  </div>
                ))}
              </div>
            )}
            {model.license && (
              <div className="license-line">
                Лицензия: <strong>{model.license}</strong>
                {model.attribution && (
                  <>
                    {' · '}
                    <button type="button" className="link-button" onClick={() => void window.bijou.openExternal(model.attribution as string)}>
                      страница автора
                    </button>
                  </>
                )}
              </div>
            )}
            <details className="details">
              <summary>Меши модели ({model.meshNames.length})</summary>
              <div className="chip-list">
                {model.meshNames.map((name) => (
                  <span key={name} className="chip">
                    {name}
                  </span>
                ))}
              </div>
            </details>
            {model.skins.length > 0 && (
              <details className="details">
                <summary>Кости скелета ({model.skins.reduce((n, s) => n + s.jointCount, 0)})</summary>
                {model.skins.map((skin) => (
                  <div key={skin.name} className="mono-block">
                    <strong>{skin.name}</strong>: {skin.joints.join(', ')}
                  </div>
                ))}
              </details>
            )}
            {model.morphTargets.length > 0 && (
              <details className="details">
                <summary>Морф-таргеты ({model.morphTargets.reduce((n, m) => n + m.names.length, 0)})</summary>
                {model.morphTargets.map((m) => (
                  <div key={m.mesh} className="mono-block">
                    <strong>{m.mesh}</strong>: {m.names.join(', ')}
                  </div>
                ))}
              </details>
            )}
          </>
        ) : (
          <>
            <div className="empty-model">
              <div className="empty-model-icon">◇</div>
              <div>
                <strong>Модель пока не найдена — на рабочем столе используется процедурная заглушка.</strong>
                <p>
                  Скачайте <em>Koseki Bijou SleepSuit</em> со Sketchfab (кнопка Download 3D Model → glTF/GLB) и положите файл
                  <code>.glb</code> в папку <code>assets/model/</code>, либо нажмите «Выбрать файл…» и укажите его вручную.
                  Отдельные текстуры не нужны: GLB из архива уже содержит их внутри.
                </p>
                {model.error && <p className="error-text">{model.error}</p>}
              </div>
            </div>
          </>
        )}
        <div className="path-row">
          <span className="path-label">Настройка пути:</span>
          <code className="path-value">{a.modelPath || 'автоопределение в assets/model/ (приоритет: koseki / bijou / sleepsuit → .glb)'}</code>
        </div>
      </Card>

      <Card
        title="Оверлей на рабочем столе"
        subtitle="Прозрачное окно без рамок, поверх всех окон, с прокликиванием прозрачных областей"
        className="span-2"
      >
        <div className="toggle-grid">
          <Toggle
            label="Показывать аватар на рабочем столе"
            hint="Выключите, чтобы скрыть 3D-окно; голос и чат продолжат работать."
            checked={Boolean(avatarState?.overlayVisible)}
            onChange={(v) => props.onSetOverlayVisible(v)}
          />
          <Toggle
            label="Поверх всех окон"
            hint="Окно аватара остаётся над остальными приложениями (режим always-on-top)."
            checked={a.alwaysOnTop}
            onChange={(v) => props.onPatch({ avatar: { alwaysOnTop: v } })}
          />
          <Toggle
            label="Прокликивать прозрачные области"
            hint="Клики и колесо мыши работают только над самой моделью. Вне силуэта клик проходит сквозь окно."
            checked={a.clickThrough}
            onChange={(v) => props.onPatch({ avatar: { clickThrough: v } })}
          />
          <Toggle
            label="Фоновая анимация (дыхание, покачивание, моргание)"
            hint="Процедурный виртуальный риг: голова, волосы, крылья, тело и пульсация кристалла."
            checked={a.idleAnimations}
            onChange={(v) => props.onPatch({ avatar: { idleAnimations: v } })}
          />
          <Toggle
            label="Процедурный рот для липсинка"
            hint="Нужен, если у модели нет mouth blendshapes (у Koseki Bijou SleepSuit их нет). Рот рисуется в такт громкости голоса."
            checked={a.proceduralMouth}
            onChange={(v) => props.onPatch({ avatar: { proceduralMouth: v } })}
          />
          <Toggle
            label="Субтитры в окне аватара"
            hint="Показываются внизу окна аватара и попадают в OBS-захват."
            checked={a.subtitles}
            onChange={(v) => props.onPatch({ avatar: { subtitles: v } })}
          />
        </div>

        <div className="range-row">
          <div className="range-head">
            <span className="field-label">Масштаб аватара</span>
            <span className="range-value">{Math.round(a.scale * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.35}
            max={2}
            step={0.01}
            value={a.scale}
            onChange={(e) => props.onPatch({ avatar: { scale: Number(e.target.value) } })}
            className="range"
          />
          <div className="field-hint">
            Масштаб также меняется колесом мыши над аватаром. Перетаскивание — зажать левую кнопку мыши на модели. Двойной клик по аватару — открыть эту панель.
          </div>
        </div>

        <div className="hint-grid">
          <div className="hint-card">
            <strong>Как управлять аватаром</strong>
            <ul>
              <li>Наведи курсор на модель — окно перестанет «пропускать» клики.</li>
              <li>Зажми ЛКМ на модели и тяни — аватар переедет по рабочему столу.</li>
              <li>Колесо мыши над моделью — плавное изменение размера.</li>
              <li>Двойной клик или правый клик — открыть панель управления.</li>
              <li>Позиция и масштаб сохраняются между запусками.</li>
            </ul>
          </div>
          <div className="hint-card">
            <strong>Что делает виртуальный риг</strong>
            <ul>
              <li>Дыхание и покачивание всего тела, лёгкий «прыжок» в такт речи.</li>
              <li>Наклоны и повороты головы, вторичное движение чёлки и боковых прядей, крылья.</li>
              <li>Моргание: сжатие меша <code>eyeball</code>; при наличии blendshapes используется <code>blink</code>.</li>
              <li>Липсинк: процедурный рот (форма зависит от громкости и тембра голоса) + пульсация кристалла на груди.</li>
              <li>Эмоции: <code>joy</code>, <code>sarcasm</code>, <code>smirk</code>, <code>surprised</code>, <code>sleepy</code>, <code>neutral</code>.</li>
            </ul>
          </div>
        </div>

        <div className="card-footer">
          <Button
            variant="ghost"
            small
            onClick={() => {
              if (window.confirm('Сбросить настройки раздела «Аватар» к значениям по умолчанию?')) props.onResetSection()
            }}
          >
            Сбросить раздел
          </Button>
        </div>
      </Card>

      <Card title="Быстрый переход в OBS" className="span-2">
        <div className="inline-hint">
          <span>
            Для стрима переключите аватар в <strong>OBS-режим (хромакей)</strong> на вкладке «OBS»: откроется отдельное окно с зелёным фоном, которое
            удобно захватить «Захватом окна» и убрать фон фильтром «Хромакей».
          </span>
          <Button variant="primary" small onClick={() => props.onPatch({ avatar: { chromaMode: true, chromaColor: '#00ff00' } })} disabled={a.chromaMode}>
            {a.chromaMode ? 'OBS-режим уже включён' : 'Включить OBS-режим'}
          </Button>
        </div>
      </Card>
    </div>
  )
}
