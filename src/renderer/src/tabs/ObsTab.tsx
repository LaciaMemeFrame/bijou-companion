import type { JSX } from 'react'
import type { DeepPartial, Settings } from '@shared/types'
import { Badge, Button, Card } from '../components/ui'

interface ObsTabProps {
  settings: Settings
  onPatch: (patch: DeepPartial<Settings>) => void
  onToast: (kind: 'info' | 'ok' | 'warn' | 'error', text: string) => void
}

const PRESET_COLORS = [
  { value: '#00ff00', label: 'Зелёный (классика)' },
  { value: '#00ff01', label: 'Зелёный 2' },
  { value: '#ff00ff', label: 'Пурпурный' },
  { value: '#0000ff', label: 'Синий' }
]

export function ObsTab(props: ObsTabProps): JSX.Element {
  const a = props.settings.avatar
  const setMode = (chroma: boolean): void => {
    props.onPatch({ avatar: { chromaMode: chroma } })
    props.onToast('info', chroma ? 'OBS-режим включён: открыто отдельное окно с хромакеем.' : 'Возвращён прозрачный оверлей поверх рабочего стола.')
  }
  return (
    <div className="tab-grid">
      <Card title="Режим отображения для OBS" subtitle="Переключайтесь между прозрачным оверлеем рабочего стола и отдельным окном с хромакеем" className="span-2">
        <div className="obs-modes">
          <button type="button" className={`obs-mode-card${!a.chromaMode ? ' active' : ''}`} onClick={() => !a.chromaMode || setMode(false)}>
            <div className="obs-mode-art desktop">
              <div className="fake-window">
                <div className="fake-titlebar" />
                <div className="fake-avatar">◆</div>
              </div>
            </div>
            <div className="obs-mode-text">
              <div className="obs-mode-head">
                <strong>Оверлей рабочего стола</strong>
                {!a.chromaMode && <Badge tone="ok">активен</Badge>}
              </div>
              <p>
                Прозрачное окно без рамок, поверх всех окон. Прокликивание прозрачных областей, перетаскивание, масштаб колесом. Идеально для общения с Биджу
                во время работы.
              </p>
            </div>
          </button>
          <button type="button" className={`obs-mode-card${a.chromaMode ? ' active' : ''}`} onClick={() => a.chromaMode || setMode(true)}>
            <div className="obs-mode-art chroma" style={{ background: a.chromaColor }}>
              <div className="fake-avatar">◆</div>
            </div>
            <div className="obs-mode-text">
              <div className="obs-mode-head">
                <strong>OBS-режим (хромакей)</strong>
                {a.chromaMode && <Badge tone="ok">активен</Badge>}
              </div>
              <p>
                Отдельное окно с рамкой и сплошным цветным фоном (по умолчанию зелёным). Его можно двигать и растягивать, а в OBS — захватить как источник и убрать
                фон фильтром «Хромакей». Субтитры и аватар попадают в захват.
              </p>
            </div>
          </button>
        </div>

        <div className="chroma-row">
          <div className="field-label">Цвет хромакея</div>
          <div className="chroma-controls">
            <input
              type="color"
              className="color-input"
              value={a.chromaColor}
              disabled={!a.chromaMode}
              onChange={(e) => props.onPatch({ avatar: { chromaColor: e.target.value } })}
              title="Выбрать цвет хромакея"
            />
            <input
              className="input color-text"
              value={a.chromaColor}
              disabled={!a.chromaMode}
              onChange={(e) => props.onPatch({ avatar: { chromaColor: e.target.value } })}
              spellCheck={false}
            />
            {PRESET_COLORS.map((c) => (
              <button
                key={c.value}
                type="button"
                className={`color-preset${a.chromaColor.toLowerCase() === c.value ? ' active' : ''}`}
                style={{ background: c.value }}
                title={c.label}
                disabled={!a.chromaMode}
                onClick={() => props.onPatch({ avatar: { chromaColor: c.value } })}
              />
            ))}
            <span className="muted-text">Цвет применяется сразу, пересоздавать окно не нужно.</span>
          </div>
        </div>
        {a.chromaMode && (
          <div className="notice-line">
            Сейчас открыто окно <strong>«Bijou Companion — OBS chroma»</strong>. В нём отключены прокликивание и перетаскивание аватара — это окно-источник для
            стрима. Для интерактивного режима вернитесь к оверлею рабочего стола.
          </div>
        )}
      </Card>

      <Card title="Настройка OBS Studio" subtitle="Пошаговая инструкция для Windows" className="span-2">
        <ol className="steps">
          <li>
            <strong>Включите OBS-режим</strong> кнопкой-карточкой выше. Появится отдельное окно «Bijou Companion — OBS chroma» с цветным фоном. Его размер и положение
            можно менять — окно запомнит их при следующем запуске.
          </li>
          <li>
            <strong>Добавьте источник «Захват окна»</strong> (Window Capture): выберите окно «Bijou Companion — OBS chroma». Метод захвата — «Windows 10 (1903 и
            новее)» или «Automatic».
          </li>
          <li>
            <strong>Добавьте фильтр «Хромакей»</strong> (Chroma Key) к этому источнику: ключевой цвет — как в настройках выше (по умолчанию <code>#00ff00</code>),
            похожесть ~400, гладкость ~80, ключевой цвет — уменьшить / подстроить, пока фон не исчезнет. При необходимости добавьте фильтр «Цветовой ключ» для
            точечной доводки.
          </li>
          <li>
            <strong>Захватите звук Биджу.</strong> Голос проигрывается внутри окна аватара. Добавьте в OBS источник «Захват звука приложения» (Application Audio
            Capture) и выберите процесс <code>Bijou Companion</code> (Electron), либо направьте звук приложения на виртуальный аудиокабель. Так зрители услышат
            голос, а не только увидят анимацию.
          </li>
          <li>
            <strong>Проверьте субтитры и эмоции.</strong> Субтитры рисуются поверх окна аватара и автоматически попадают в захват. Эмоции и липсинк работают как в
            обычном режиме — в том числе для ответов зрителям Twitch-чата.
          </li>
          <li>
            <strong>Не перекрывайте окно OBS-аватара</strong> другими окнами: «Захват окна» в OBS обычно берёт только видимую область. Закрепите окно поверх
            остальных или держите его на свободном месте экрана.
          </li>
        </ol>
        <div className="hint-grid">
          <div className="hint-card">
            <strong>Прозрачный захват без хромакея (альтернатива)</strong>
            <p>
              Некоторые версии OBS (30+) умеют захватывать прозрачные окна: источник «Захват окна» → метод «Windows 10 (1903 и новее)» → включите «Захват
              прозрачных окон» / <code>Allow Transparency</code>. В этом режиме можно захватить и обычный прозрачный оверлей, но хромакей работает стабильнее и
              предсказуемее.
            </p>
          </div>
          <div className="hint-card">
            <strong>Горячие клавиши и Twitch</strong>
            <p>
              <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> — микрофон (push-to-talk) из любого приложения, включая OBS. Для ответов чату включите Twitch на
              соответствующей вкладке: сообщения зрителей ставятся в очередь, ответы озвучиваются и анимируются в том же окне.
            </p>
          </div>
        </div>
      </Card>
    </div>
  )
}
