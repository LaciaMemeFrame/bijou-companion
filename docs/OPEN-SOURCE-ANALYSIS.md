# Анализ open-source баз и выбор стека

Дата проверки: **2026-12-18**. Данные о звёздах и лицензиях взяты из GitHub API на эту дату.

## Рассмотренные проекты

| Проект | Звёзды | Лицензия | Стек | Сильные стороны | Почему не форк |
|---|---:|---|---|---|---|
| [Open-LLM-VTuber](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber) | 15 326 | MIT (код; Live2D-сэмплы — отдельная лицензия) | Python + web/Electron | Готовый голосовой пайплайн (Whisper, Edge-TTS, Silero, GPT-SoVITS), VAD, перебивание речи, pet-mode с прозрачным окном и click-through, десятки LLM-провайдеров | Рендер — **Live2D**, а не 3D GLB/FBX. Нет нативных OBS-режима с хромакеем, Twitch-чата и OpenCode-агента. Форк означал бы замену рендера и агентного слоя |
| [Amica](https://github.com/semperai/amica) | 1 638 | MIT | TypeScript, Next.js, Three.js, `@pixiv/three-vrm`, Tauri | Ближайший 3D-аналог: VRM-аватар, TTS/STT (Whisper, Transformers.js), эмоции, RVC, Tauri-десктоп | Заточен под **VRM**; целевая модель — обычный GLB без скелета и blendshapes. Tauri требует Rust (на машине не установлен), а логика прозрачного окна, click-through, OBS, Twitch и OpenCode всё равно пишется с нуля |
| [AIRI](https://github.com/moeru-ai/airi) | 52 422 | MIT | TypeScript-монорепозиторий, Vue, Electron/Tauri, VRM/Live2D | Огромная экосистема, VRM + Live2D, провайдеры LLM/TTS, игровые интеграции, память в разработке | Слишком крупный монорепозиторий (сотни МБ) и своя архитектура; долгий онбординг и сложно удерживать лёгкую кастомизацию под конкретные требования |
| [OpenAvatarChat](https://github.com/HumanAIGC-Engineering/OpenAvatarChat) | 3 948 | Apache-2.0 | Python, 2D/3D аватары, WebRTC | Реалтайм-диалоги с аватарами | Ориентирован на серверный/стриминговый пайплайн, а не на лёгкий десктоп-питомец с OpenCode |

## Что взято из проекта-ориентира

Вместо форка выбран **собственный компактный проект**, который использует проверенные идеи и совместимые компоненты:

- **Open-LLM-VTuber** — идеи модульного голосового пайплайна, перебивания речи (barge-in), pet-mode (прозрачное окно, always-on-top, click-through), теги эмоций.
- **Amica / ChatVRM** — подход к 3D-аватару через Three.js, морф-таргеты и эмоциональный TTS; auto-blink и idle-анимации.
- **AIRI** — идея провайдер-агностичного мозга (OpenAI-совместимые API, Ollama, OpenRouter) и долговременной памяти.
- **OpenCode CLI** — локальный агент, который используется и как мозг (ответы от лица персонажа), и как планировщик действий ПК: для запросов вроде «открой Проводник» или «сделай скриншот» CLI возвращает JSON-план из инструментов Bijou (`open_app`, `open_folder`, `take_screenshot`, `read_file`, `write_file`, `delete_path`, `run_shell`, `opencode_task`, `play_animation`), Bijou выполняет его через собственный слой подтверждений, после чего OpenCode комментирует результат. Сложные многошаговые задачи делегируются агенту через `opencode_task` (`--auto` только после подтверждения пользователя).

## Выбранный стек

| Слой | Технология | Почему |
|---|---|---|
| Оболочка | **Electron 45** | Зрелые API для прозрачного окна без рамок, `setIgnoreMouseEvents(..., {forward:true})`, `alwaysOnTop`, трея, глобальных горячих клавиш, `safeStorage`, `shell.trashItem`. Не требует Rust. |
| UI | **React 19 + TypeScript 7 + Vite 8 (electron-vite 6)** | Быстрый рендер панели и оверлея, строгая типизация IPC. |
| 3D | **Three.js r187** (`GLTFLoader`, `FBXLoader`, `MeshoptDecoder`) | GLB/GLTF/FBX, морф-таргеты, скелетные анимации, raycast для click-through. |
| Аватар | собственный **процедурный виртуальный риг** | У целевой модели нет скелета и blendshapes; риг строится по именам/иерархии мешей. |
| Голос | **Python-sidecar**: `piper-tts` (локально, по умолчанию), `edge-tts` (онлайн-фолбэк с повторами), `faster-whisper` (локально), опционально Silero TTS (PyTorch) | Не блокирует UI, модели грузятся один раз; Piper даёт офлайн-синтез за ~0,4 с вместо нестабильных 10–20 с Edge-TTS. |
| Мозг | OpenAI-совместимый HTTP API, Ollama, OpenRouter, OpenCode CLI, демо-режим | Один формат `/chat/completions` + SSE для большинства провайдеров. |
| Управление ПК | встроенные инструменты (Node/Electron) + `opencode_task` | Опасные действия проходят через собственное модальное подтверждение. |
| Twitch | анонимный IRC WebSocket (`justinfan…`, `ws`) | Не требует OAuth-приложения и токенов; чат только читается, голосовые ответы идут через TTS. |
| OBS | отдельное окно с хромакеем | Не зависит от версии OBS и метода захвата прозрачных окон. |
| Git | `git` + GitHub CLI `gh` | Вход через device-flow, push через credential helper `gh`. |

## Лицензии ключевых зависимостей

- Electron (MIT), React (MIT), Three.js (MIT), Vite (MIT), ws (MIT), electron-builder (MIT).
- `piper-tts` 1.9.2 (MIT; голосовые модели Piper — по лицензиям соответствующих голосов на HuggingFace `rhasspy/piper-voices`).
- `faster-whisper` (MIT), `ctranslate2` (MIT), `av` 18.x (BSD-3-Clause), `onnxruntime` (MIT).
- `edge-tts` 7.4.2 — `LGPL-3.0-only AND MIT` (см. метаданные пакета). Он запускается как отдельный процесс sidecar; при распространении сборок учитывайте условия LGPL.
- Silero TTS (`torch.hub`, `snakers4/silero-models`) — лицензия моделей Silero (некоммерческая CC BY-NC-SA); подключается опционально и скачивается отдельно.
- Whisper-модели (`Systran/faster-whisper-*`) — MIT (OpenAI Whisper).
- 3D-модель **Koseki Bijou SleepSuit** by datavuis — **CC BY 4.0** (см. `assets/model/ATTRIBUTION.md`), в репозиторий не входит.
