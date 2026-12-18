# Bijou Companion ◆

Живой 3D ИИ-компаньон поверх рабочего стола: **Koseki Bijou SleepSuit** в прозрачном окне без рамок, голос на русском (Edge-TTS / faster-whisper), характер с сарказмом и долговременной памятью, управление компьютером через OpenCode, ответы зрителям Twitch и OBS-режим с хромакеем.

![Оверлей во время речи](docs/screenshots/overlay-speaking.png)

| Панель управления | Сонливая эмоция |
|---|---|
| ![Панель](docs/screenshots/panel-chat.png) | ![Сонливость](docs/screenshots/overlay-sleepy.png) |

> Репозиторий: <https://github.com/LaciaMemeFrame/bijou-companion> · Лицензия кода: MIT · Модель: CC BY 4.0 (datavuis), в репозиторий не входит.

---

## Возможности

### 1. 3D-аватар на рабочем столе
- Загрузка **GLB / GLTF / FBX / VRM** через Three.js. Целевая модель ищется автоматически в `assets/model/` (приоритет: `koseki` / `bijou` / `sleepsuit`, формат `.glb`) или выбирается вручную в настройках. Для `.gltf` внешние `.bin` и текстуры читаются main-процессом и передаются загрузчику как blob-URL (без доступа renderer к файловой системе).
- Прозрачное окно без рамок, **always-on-top**, **click-through** прозрачных областей (raycast по реальным мешам, `setIgnoreMouseEvents(true, { forward: true })`).
- Перетаскивание аватара мышью, масштабирование колесом мыши (0.35×–3×), двойной клик — открыть панель. Позиция и масштаб сохраняются.
- **Процедурный виртуальный риг** для статичных моделей: дыхание, покачивание, наклоны/повороты головы, вторичное движение прядей и крыльев, пульсация кристалла, моргание, «прыжок» в такт речи. Для моделей со скелетом/blendshapes автоматически используются встроенные анимации и морф-таргеты.
- **Липсинк**: Web Audio `AnalyserNode` измеряет громкость и спектральный баланс голоса; для модели без blendshapes рта рисуется процедурный рот (CanvasTexture), плюс синхронизированные кивки и покачивания.
- **Эмоции**: `joy`, `sarcasm`, `smirk`, `surprised`, `sleepy`, `neutral` — из тегов `[emotion:…]` в ответе модели, инструмента `set_emotion` или кнопок в чате. При сбое загрузки модели показывается процедурная заглушка-компаньон.

### 2. Голос
- **TTS**: Edge-TTS (живые русские голоса Светлана / Дарья / Дмитрий, интернет) и опционально Silero TTS v4_ru (локально, PyTorch) с автоматическим откатом на Edge-TTS. Темп и тон подстраиваются под эмоцию ответа.
- **STT**: локальный `faster-whisper` (модели `tiny`–`medium`, CPU int8 по умолчанию, опционально CUDA) или любой OpenAI-совместимый `/audio/transcriptions`.
- Запись голоса в WAV 16 кГц через Web Audio, push-to-talk кнопкой или глобальной горячей клавишей **`Ctrl+Alt+Space`** из любого окна.
- Очередь озвучки с приоритетом локального диалога и перебиванием (barge-in): новый вопрос пользователя останавливает текущую реплику.

### 3. Мозг, характер, память и управление ПК
- Провайдеры: **OpenAI-совместимый API** (OpenAI, DeepSeek, LM Studio, vLLM, Groq…), **Ollama**, **OpenRouter**, **OpenCode CLI** и **демо-режим** без ключей.
- Стриминг ответов (SSE), системный промпт с характером: тёплая, озорная, слегка саркастичная гемм-фейка, которая шутит, по-доброму подкалывает и ярко выражает эмоции.
- **Долговременная память**: факты из тегов `[remember: …]`, инструмента `remember_fact` или добавленные вручную; хранятся в `memory.json`, релевантные подмешиваются в каждый запрос вместе с последними репликами.
- **Управление компьютером** (OpenAI function calling): `open_app`, `open_url`, `list_directory`, `read_file`, `write_file`, `delete_path` (в корзину), `run_shell` (PowerShell), `opencode_task`, `remember_fact`, `set_emotion`.
- **Подтверждение опасных действий**: запись/удаление файлов, PowerShell и задачи OpenCode выполняются только после нажатия «Разрешить» в модальном окне с аргументами. Таймаут = отказ; автоодобрения нет. Задачи OpenCode всегда подтверждаются, агент запускается с `--auto` только на время подтверждённой задачи.

![Модальное подтверждение PowerShell](docs/screenshots/confirm-modal.png)
- **OpenCode**: путь к `opencode-cli.exe` определяется автоматически (стандартная установка OpenCode Desktop) или задаётся в настройках. Доступны режим «Встроенные инструменты + OpenCode» и «Только OpenCode-агент».

### 4. Twitch и OBS
- Анонимное подключение к чату (`wss://irc-ws.chat.twitch.tv:443`, `justinfan…`) — **без OAuth и токенов**, только чтение. Ответы зрителям озвучиваются и анимируются в окне аватара.
- Фильтры: команды `!`, известные боты, чёрные списки слов и пользователей, мин./макс. длина, ссылки-only, общий кулдаун, кулдаун зрителя, лимит очереди. Сообщения Twitch не могут вызывать инструменты ПК.
- **OBS-режим**: переключатель «Оверлей рабочего стола ↔ OBS-режим (хромакей)». В OBS-режиме открывается отдельное окно с рамкой и настраиваемым цветом фона (`#00ff00` по умолчанию), пригодное для «Захвата окна» + фильтра «Хромакей». Инструкция встроена во вкладку OBS.

### 5. GitHub
- Репозиторий: <https://github.com/LaciaMemeFrame/bijou-companion>.
- `npm run autopush -- "сообщение"` — `git add -A`, проверка запрещённых файлов, commit, push.
- Вкладка **GitHub** в приложении: статус `gh`/git, ручная синхронизация с подтверждением и опциональный таймер автосохранения (по умолчанию выключен).
- `.gitignore` и встроенный guard исключают `.env`, API-ключи, `settings.json`, `memory.json`, `node_modules`, `.venv`, `out`, `release`, `*.glb/*.gltf/*.fbx/*.vrm`, `*.gguf/*.safetensors/*.onnx`, кэши, логи и временные файлы.

---

## Быстрый старт (Windows)

Требования: Windows 10/11 x64, Node.js 22+ (проверено на 24.21), Python 3.11–3.13 (проверено на 3.13.14), FFmpeg (для тестового скрипта и на всякий случай), интернет для Edge-TTS и загрузки модели Whisper.

```powershell
git clone https://github.com/LaciaMemeFrame/bijou-companion.git
cd bijou-companion

# 1. Node-зависимости
npm install

# 2. Python-окружение для голоса
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r voice\requirements.txt
# опционально — локальный Silero TTS (скачает PyTorch и модель при первом синтезе):
# .\.venv\Scripts\python.exe -m pip install -r voice\requirements-silero.txt

# 3. 3D-модель: скачайте Koseki Bijou SleepSuit со Sketchfab (нужен вход в аккаунт)
#    https://sketchfab.com/3d-models/koseki-bijou-sleepsuit-cbfdb0fdc2574b4d9f249bef30b5e7ad
#    и распакуйте .glb в assets\model\ (см. assets\model\README.md)

# 4. Запуск
npm run dev
```

Первый запуск открывает панель управления и прозрачный оверлей с Биджу справа внизу экрана. По умолчанию активен **демо-режим** — можно сразу проверить голос, липсинк, эмоции и Twitch-симуляцию без API-ключей. Для полноценного общения откройте вкладку **«Мозг»**, выберите провайдера и укажите ключ/модель.

### Модель

Файлы модели намеренно не хранятся в Git. Подробности — в [`assets/model/README.md`](assets/model/README.md) и [`assets/model/ATTRIBUTION.md`](assets/model/ATTRIBUTION.md).

Анализ целевого GLB (`npm run inspect:model`):

- 184 126 треугольников, 93 149 вершин, 25 узлов-мешей (37 мешей после разбиения по примитивам), unlit-материалы, встроенные текстуры;
- **нет скелета, морф-таргетов и анимаций** — поэтому для него работает процедурный виртуальный риг (голова, 6 прядей, 2 крыла, тело, кристалл, процедурный рот);
- при подключении модели со скелетом/blendshapes (`skins`, `targetNames`, `animations`) приложение использует их напрямую.

### Переменные окружения (необязательно)

См. `.env.example`: `BIJOU_OPENCODE_PATH`, `BIJOU_WHISPER_CUDA=1`, `BIJOU_USER_DATA`. API-ключи в `.env` не используются — они вводятся в интерфейсе и шифруются Electron `safeStorage` в `%APPDATA%\bijou-companion\settings.json` (в репозиторий не попадают).

---

## Команды

| Команда | Назначение |
|---|---|
| `npm run dev` | Запуск в режиме разработки (Electron + Vite HMR) |
| `npm run build` | Проверка типов + production-сборка в `out/` |
| `npm start` | Запуск собранного приложения |
| `npm run typecheck` | `tsc --noEmit` для main/preload и renderer |
| `npm run smoke` | Сквозной автотест приложения: модель, оверлей, демо-чат, TTS + субтитры, эмоция, raycast-ховер, перетаскивание/масштаб, Twitch-симуляция, OBS-хромакей → скриншоты и `result.json` в `smoke-out/` |
| `npm run test:llm` | Интеграционный тест мозга с локальным mock OpenAI-сервером: SSE-стрим, `[remember]`, безопасный инструмент без подтверждения, `run_shell` с подтверждением и с отказом → `smoke-out-llm/` |
| `npm run test:voice` | Проверка sidecar: ping, Edge-TTS, faster-whisper (`tiny`; можно `--model small`) |
| `npm run inspect:model` | Анализ GLB: кости, анимации, меши, морф-таргеты |
| `npm run autopush -- "msg"` | Commit + push этапа в GitHub с защитой от утечек |
| `npm run dist` | Сборка NSIS-установщика в `release/` (electron-builder) |

Дополнительные режимы smoke-теста (переменные окружения):

- `BIJOU_SMOKE_TABS=1` — обойти все вкладки панели и сохранить скриншоты `smoke-out/tab-*.png`.
- `BIJOU_SMOKE_OPENCODE=1` — дополнительно выполнить тестовую задачу через OpenCode CLI и потребовать успешный ответ.
- `BIJOU_SMOKE_MODE=llm` — сценарий LLM-интеграции (используется скриптом `test:llm`).

---

## Архитектура

```text
┌──────────────────────────── Electron main ────────────────────────────┐
│ WindowManager (panel + overlay, click-through, chroma, tray, hotkey)  │
│ SettingsStore (safeStorage)   MemoryService (facts + history JSON)    │
│ ChatService ── BrainService ── providers (SSE, tools loop)            │
│      │             └── ToolRunner + ConfirmService (модальное окно)   │
│      ├── Speech queue ── VoiceService ── Python sidecar (stdin/stdout)│
│      ├── TwitchService (IRC WebSocket, фильтры, очередь)              │
│      ├── OpencodeService (CLI --format json, --auto после подтверждения)│
│      └── GithubService (git/gh, автосинк)                             │
└───────────────▲───────────────────────────────────────┬───────────────┘
                │ contextBridge (preload, IPC)         │ IPC events
┌───────────────┴───────────────┐         ┌─────────────▼────────────────┐
│ Панель (React): чат, аватар,  │         │ Оверлей (React + Three.js)   │
│ голос, мозг, Twitch, OBS,     │         │ AvatarStage + ModelAvatar /  │
│ память, GitHub, модалки       │         │ FallbackAvatar, lipsync,     │
│ подтверждений                 │         │ субтитры, drag/scale/hover   │
└───────────────────────────────┘         └──────────────────────────────┘
```

### Структура репозитория

```text
src/main/                 main-процесс Electron
  index.ts                IPC, трей, жизненный цикл, сборка сервисов
  windows.ts              панель и оверлей, click-through, chroma, позиция
  settings.ts             настройки + шифрование ключей
  model.ts                анализ GLB/GLTF для отчёта в UI
  services/
    brain.ts              LLM-провайдеры, SSE, tool-calling цикл
    chat.ts               оркестрация чата, Twitch-очередь, очередь озвучки
    persona.ts            системный промпт, теги эмоций/памяти, фильтр стрима
    tools.ts              инструменты ПК и подтверждения
    confirm.ts            модальные подтверждения
    memory.ts             долговременная память и история
    voice.ts              Python-sidecar, TTS/STT, OpenAI STT
    twitch.ts             IRC WebSocket, парсинг тегов, переподключение
    opencode.ts           запуск opencode-cli, парсинг JSON-потока
    github.ts             статус git/gh, синхронизация, автосинк
  smoke.ts                сценарий автотеста
src/preload/index.ts      contextBridge API
src/renderer/src/
  App.tsx, tabs/*.tsx     панель управления
  overlay.tsx             окно аватара: звук, липсинк, субтитры, мышь
  avatar/
    AvatarStage.ts        Three.js сцена, камера, загрузка GLB/FBX, raycast
    ModelAvatar.ts        виртуальный риг + morph-риг + анимации
    FallbackAvatar.ts     процедурная заглушка
    MouthSprite.ts        процедурный рот (CanvasTexture)
  recorder.ts              запись микрофона в WAV 16 кГц
  useVoiceRecorder.ts     push-to-talk хук
src/shared/               типы, дефолты, IPC-каналы
voice/server.py           JSON-lines sidecar: Edge-TTS, Silero (опц.), faster-whisper
scripts/                  inspect-model, inspect-geometry, make-icon, test-voice, autopush, smoke
docs/                     анализ OSS, скриншоты
assets/model/             README + ATTRIBUTION (сама модель в .gitignore)
```

---

## Управление и горячие клавиши

| Действие | Как |
|---|---|
| Микрофон (push-to-talk) | `Ctrl+Alt+Space` из любого окна или кнопка 🎙 в чате |
| Переместить аватар | Зажать ЛКМ на модели и тянуть |
| Масштаб аватара | Колесо мыши над моделью или ползунок на вкладке «Аватар» |
| Открыть панель | Двойной/правый клик по аватару или клик по иконке в трее |
| Скрыть/показать аватар | Переключатель в сайдбаре, трей или вкладка «Аватар» |
| Остановить озвучку | Кнопка «⏹ Стоп» в чате или новый голосовой/текстовый вопрос |
| Закрыть панель в трей | Крестик окна панели (приложение продолжает жить в трее) |
| Выход | Кнопка «Завершить работу», трей → «Выход» |

---

## Twitch и OBS

### Twitch
1. Вкладка **Twitch** → включите «Отвечать в Twitch-чате», укажите канал (например, `laciamemeframe`).
2. Приложение подключится к чату анонимно (логин `justinfan…`) и начнёт читать сообщения. Отправка сообщений в чат не выполняется.
3. Настройте кулдауны, длину, чёрные списки. Кнопка «Симулировать сообщение» прогоняет тестовое сообщение через те же фильтры, LLM, TTS и анимацию.
4. Для реального стрима включите OBS-режим и добавьте окно аватара в сцену.

![OBS-режим с хромакеем](docs/screenshots/obs-chroma.png)

### OBS
1. Вкладка **OBS** → выберите карточку **«OBS-режим (хромакей)»**. Откроется окно «Bijou Companion — OBS chroma» со сплошным цветным фоном.
2. OBS → источник **«Захват окна»** → окно «Bijou Companion — OBS chroma».
3. Фильтр **«Хромакей»**: ключевой цвет = цвет из настроек (`#00ff00`), похожесть ~400, гладкость ~80, ключевой цвет подстроить.
4. Звук: добавьте **«Захват звука приложения»** и выберите процесс Bijou Companion (Electron), либо используйте виртуальный аудиокабель.
5. Субтитры и анимация рта попадают в захват автоматически. Для интерактивного режима верните карточку «Оверлей рабочего стола».

> Альтернатива: некоторые версии OBS умеют захватывать прозрачные окна («Захват окна» → Windows 10 (1903+) → Allow Transparency). Хромакей-режим стабильнее и не зависит от версии OBS.

---

## Безопасность

- **API-ключи** хранятся только в `%APPDATA%\bijou-companion\settings.json` (шифруются `safeStorage`, если доступно) и не попадают в Git. В `.gitignore` и в guard скрипта `autopush`/`GithubService` заложены запреты на `.env`, ключи, модель, веса и кэш.
- **Инструменты ПК**: `write_file`, `delete_path`, `run_shell`, `opencode_task` всегда требуют подтверждения в UI. `delete_path` использует корзину Windows (`shell.trashItem`), удаление корня диска/домашней папки запрещено. Опасные команды (`format`, `diskpart`, `bcdedit`, `shutdown`, `Remove-Item C:\…`) помечаются красным предупреждением.
- **Twitch**: сообщения зрителей считаются недоверенным вводом; модель не получает инструменты ПК для Twitch-ответов, системный промпт запрещает раскрывать инструкции и ключи.
- **Renderer**: `contextIsolation: true`, `nodeIntegration: false`, навигация и `window.open` ограничены, webview отключены, разрешение `media` выдаётся только для микрофона.

---

## Проверка качества

Все проверки выполнялись на этой машине (Windows 11, Ryzen 5 3600, 32 ГБ, RTX 4060):

| Проверка | Результат |
|---|---|
| `npm run typecheck`, `npm run build` | без ошибок (TypeScript 7.1, electron-vite 6, Vite 8) |
| `npm run smoke` | **OK**: модель `KosekiBijou_SleepSuit_sk3fb.glb` загружена (37 мешей: голова 17, тело 20, пряди 6, крылья 2); Edge-TTS синтезировал фразу за ~1.8–2.5 с, субтитр и процедурный рот появились; эмоция `sleepy`; raycast-ховер `hit=true / miss=false`; перетаскивание и масштаб через IPC; Twitch-симуляция дала ответ и озвучку; OBS-хромакей `rgb(0, 255, 0)` и возврат в прозрачный режим; все 8 вкладок отрисованы |
| `BIJOU_SMOKE_OPENCODE=1 npm run smoke` | **OK**: OpenCode CLI 2.6.3 ответил «работает» |
| `npm run test:llm` | **PASS**: SSE-поток и `[remember: …]` → факт в `memory.json`; `list_directory` выполнен без модального окна; `run_shell` с `Write-Output 'bijou-test-ok'` показал модалку, после «Разрешить» выполнился и вернул вывод в модель; повторный `run_shell` после «Отклонить» не выполнялся (`denied=true`) |
| `npm run test:voice` (`tiny`) / `--model small` | **OK**: распознавание русской фразы на CPU int8 за ~1.3 с (`tiny`) и ~22 с (`small`, включая первую загрузку/прогрев); текст распознан верно |
| Тестовая модель `.gltf` с внешним `.bin` | **OK**: `format=gltf`, `usedFallback=false`, меш загружен через blob-URL (проверено на минимальном треугольнике) |
| `npm run dist` + smoke из `release/win-unpacked` | **OK**: собран `release/Bijou Companion Setup 0.1.0.exe` (NSIS x64); упакованное приложение с указанным в настройках `.venv` прошло полный demo-smoke (модель, TTS, эмоции, интеракции, Twitch, OBS) |

## Ограничения и планы

- **Silero TTS** не установлен в базовое окружение (нужен PyTorch); код поддерживает его через `pip install -r voice/requirements-silero.txt`, при ошибке происходит откат на Edge-TTS. Модель Silero скачивается через `torch.hub` при первом синтезе.
- **faster-whisper + CUDA**: колёса pip не содержат cuBLAS/cuDNN, поэтому по умолчанию используется CPU int8 (на Ryzen 5 3600 `tiny` распознал 8-секундную фразу за ~1.3 с). Для GPU установите cuBLAS/cuDNN 9 и выберите `cuda` или `BIJOU_WHISPER_CUDA=1`; при ошибке будет автоматический откат на CPU.
- **Edge-TTS** требует интернет; первый вызов после запуска может занимать дольше из-за установки TLS-соединения.
- **Модель Koseki Bijou SleepSuit** статична (T-поза, без скелета): движение рук/ног не анимируется, работают процедурные наклоны, дыхание, крылья, пряди, рот и кристалл.
- **Упаковка**: `npm run dist` проверен и собирает `release/Bijou Companion Setup 0.1.0.exe` (NSIS x64, без код-подписи — SmartScreen может предупредить) и `release/win-unpacked`. В `resources` попадают `assets/model/` и `voice/`, но **`.venv` не входит в установщик**: в установленной сборке укажите путь к Python с установленными зависимостями на вкладке «Голос» (проверено smoke-тестом `win-unpacked`). FFmpeg для работы основного приложения не требуется.
- **Twitch** не отправляет сообщения в чат (только чтение и голосовые ответы); для отправки потребовался бы OAuth-токен. Анонимное подключение к IRC проверено: сокет открывается, `JOIN` и `ROOMSTATE` приходят.
- **Голосовое прерывание (VAD)** не реализовано: используется push-to-talk; перебивание ответа происходит при новом вопросе.
- **Реальный микрофон**: запись WAV и передача в sidecar реализованы и проверены на уровне sidecar; для захвата микрофона нужно разрешение Windows (Панель управления → Конфиденциальность → Микрофон).

---

## Лицензии

- Код приложения — **MIT** (`LICENSE`).
- Модель **Koseki Bijou SleepSuit** by datavuis — **CC BY 4.0**, не входит в репозиторий (`assets/model/ATTRIBUTION.md`).
- Используемые open-source проекты и их лицензии перечислены в [`docs/OPEN-SOURCE-ANALYSIS.md`](docs/OPEN-SOURCE-ANALYSIS.md).
