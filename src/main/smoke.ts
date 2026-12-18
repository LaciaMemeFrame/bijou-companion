import { app as electronApp } from 'electron'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatService } from './services/chat'
import type { GithubService } from './services/github'
import type { OpencodeService } from './services/opencode'
import type { SettingsStore } from './settings'
import type { WindowManager } from './windows'

interface SmokeOptions {
  app: typeof electronApp
  windows: WindowManager
  chat: ChatService
  settingsStore: SettingsStore
  getOverlayReport: () => Record<string, unknown>
  outDir: string
  userDataDir: string
  opencode: OpencodeService
  github: GithubService
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<boolean> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      console.log(`[smoke] timeout waiting for ${label}`)
      return false
    }
    await sleep(150)
  }
  return true
}

async function waitForAsync(predicate: () => Promise<boolean>, timeoutMs: number, label: string): Promise<boolean> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if (await predicate()) return true
    } catch {
      /* page may be navigating */
    }
    await sleep(200)
  }
  console.log(`[smoke] timeout waiting for ${label}`)
  return false
}

async function capture(windows: WindowManager, name: string, outDir: string): Promise<string[]> {
  const files: string[] = []
  for (const [winName, win] of [
    ['panel', windows.panel],
    ['overlay', windows.overlay]
  ] as const) {
    if (!win || win.isDestroyed()) continue
    try {
      const image = await win.webContents.capturePage()
      const file = join(outDir, `${name}-${winName}.png`)
      writeFileSync(file, image.toPNG())
      files.push(file)
    } catch (error) {
      console.log(`[smoke] capture ${winName} failed: ${String(error)}`)
    }
  }
  return files
}

async function panelEval<T>(windows: WindowManager, expression: string): Promise<T | null> {
  if (!windows.panel || windows.panel.isDestroyed()) return null
  try {
    return (await windows.panel.webContents.executeJavaScript(expression)) as T
  } catch {
    return null
  }
}

interface AssistantInfo {
  text: string
  pending: boolean
  count: number
  lastUserText: string
}

async function assistantInfo(windows: WindowManager): Promise<AssistantInfo> {
  const info = await panelEval<AssistantInfo>(
    windows,
    `(() => {
      const rows = [...document.querySelectorAll('.chat-row.from-assistant .chat-bubble')]
      const last = rows[rows.length - 1]
      const users = [...document.querySelectorAll('.chat-row.from-user .chat-bubble')]
      return {
        text: last?.innerText || '',
        pending: last ? last.classList.contains('pending') : false,
        count: rows.length,
        lastUserText: users[users.length - 1]?.innerText || ''
      }
    })()`
  )
  return info ?? { text: '', pending: false, count: 0, lastUserText: '' }
}

async function sendAndWait(windows: WindowManager, chat: ChatService, userText: string, expect: string, timeoutMs = 30000): Promise<string> {
  chat.handleLocalMessage(userText)
  let lastText = ''
  const ok = await waitForAsync(
    async () => {
      const info = await assistantInfo(windows)
      // Wait for the new reply (not the previous one), finished, and containing the expected marker.
      if (!info.lastUserText.includes(userText.slice(0, Math.min(18, userText.length)))) return false
      lastText = info.text
      return info.count > 0 && !info.pending && info.text.includes(expect)
    },
    timeoutMs,
    `assistant reply containing "${expect}"`
  )
  if (!ok) throw new Error(`Не дождались ответа с «${expect}». Последний ответ: ${lastText.slice(0, 300)}`)
  return lastText
}

async function interactionCheck(opts: SmokeOptions): Promise<Record<string, unknown>> {
  const { windows, settingsStore } = opts
  const overlay = windows.overlay
  if (!overlay || overlay.isDestroyed()) return { ok: false, error: 'overlay is not available' }
  const [ox, oy] = overlay.getPosition()
  const dispatch = (type: string, x: number, y: number): Promise<unknown> =>
    overlay.webContents.executeJavaScript(
      `window.dispatchEvent(new PointerEvent('${type}', { clientX: ${x}, clientY: ${y}, screenX: ${x}, screenY: ${y}, bubbles: true, button: 0 })); true`
    )
  // Reset hover state first (the real cursor may have been over the avatar and left `lastHit` out of sync).
  const pointer = (type: string, cx: number, cy: number, sx: number, sy: number): Promise<unknown> =>
    overlay.webContents.executeJavaScript(
      `window.dispatchEvent(new PointerEvent('${type}', { clientX: ${cx}, clientY: ${cy}, screenX: ${sx}, screenY: ${sy}, bubbles: true, button: 0, pointerId: 7 })); true`
    )
  // Reset hover state first (the real cursor may have been over the avatar and left `lastHit` out of sync).
  await dispatch('pointermove', 6, 6)
  await sleep(350)
  const before = windows.overlayInteractive
  await dispatch('pointermove', 240, 340)
  await sleep(500)
  const hit = windows.overlayInteractive

  // Synthetic drag through the real renderer path: pointerdown → move 30px right / 10px up → pointerup.
  await pointer('pointerdown', 240, 340, ox + 240, oy + 340)
  await sleep(320)
  await pointer('pointermove', 270, 330, ox + 270, oy + 330)
  await sleep(400)
  const [nx, ny] = overlay.getPosition()
  windows.overlaySetPosition(ox, oy)
  await sleep(150)
  await pointer('pointerup', 270, 330, ox + 270, oy + 330)
  await sleep(350)
  const dragOk = Math.abs(nx - (ox + 30)) <= 3 && Math.abs(ny - (oy - 10)) <= 3

  // Quick click without movement = poke reaction; capture a frame while the hop plays.
  await pointer('pointermove', 240, 340, ox + 240, oy + 340)
  await sleep(150)
  await pointer('pointerdown', 240, 340, ox + 240, oy + 340)
  await sleep(60)
  await pointer('pointerup', 240, 340, ox + 240, oy + 340)
  await sleep(230)
  const pokeShots = await capture(windows, '05-poke', opts.outDir)
  await sleep(1100)

  await dispatch('pointermove', 6, 6)
  await sleep(450)
  const miss = windows.overlayInteractive
  // Scale via renderer IPC path.
  const oldScale = settingsStore.get().avatar.scale
  const applied = await overlay.webContents.executeJavaScript('window.bijou.overlaySetScale(1.15)')
  await sleep(200)
  const scaleSet = settingsStore.get().avatar.scale
  settingsStore.update({ avatar: { scale: oldScale } })
  await sleep(250)
  return {
    ok: before === false && hit === true && miss === false && dragOk && applied === 1.15 && scaleSet === 1.15,
    before,
    hit,
    miss,
    movedFrom: [ox, oy],
    movedTo: [nx, ny],
    dragOk,
    pokeShots,
    applied,
    scaleSet
  }
}

async function obsCheck(opts: SmokeOptions): Promise<Record<string, unknown>> {
  const { windows, settingsStore, outDir } = opts
  settingsStore.update({ avatar: { chromaMode: true, chromaColor: '#00ff00' } })
  const ready = await waitFor(() => Boolean(windows.overlayReady && windows.overlay && !windows.overlay.isDestroyed()), 25_000, 'OBS overlay ready')
  await sleep(1400)
  let rootBg = ''
  let canvasPresent = false
  try {
    if (windows.overlay && !windows.overlay.isDestroyed()) {
      rootBg = String(await windows.overlay.webContents.executeJavaScript('getComputedStyle(document.querySelector(".overlay-root")).backgroundColor'))
      canvasPresent = Boolean(await windows.overlay.webContents.executeJavaScript('Boolean(document.querySelector("canvas.avatar-canvas"))'))
    }
  } catch {
    /* ignore */
  }
  const shots = await capture(windows, '04-obs-chroma', outDir)
  settingsStore.update({ avatar: { chromaMode: false } })
  const backReady = await waitFor(() => Boolean(windows.overlayReady && windows.overlay && !windows.overlay.isDestroyed()), 25_000, 'desktop overlay back')
  await sleep(1000)
  return { ok: ready && backReady && rootBg === 'rgb(0, 255, 0)' && canvasPresent, ready, backReady, rootBg, canvasPresent, shots }
}

async function runLlmChecks(opts: SmokeOptions): Promise<Record<string, unknown>> {
  const { windows, chat, outDir, userDataDir } = opts
  const checks: Record<string, unknown> = {}

  // 1. Plain SSE streaming + [remember: ...] tag.
  const reply1 = await sendAndWait(windows, chat, 'Привет, Биджу! Расскажи что-нибудь.', 'SSE-потока', 30_000)
  checks.reply1 = reply1
  await sleep(700)
  let factTexts: string[] = []
  try {
    const raw = JSON.parse(readFileSync(join(userDataDir, 'memory.json'), 'utf8')) as { facts?: { text?: string }[] }
    factTexts = (raw.facts ?? []).map((f) => String(f.text ?? ''))
  } catch {
    /* ignore */
  }
  checks.memoryFacts = factTexts
  checks.memoryOk = factTexts.some((f) => f.includes('Пользователь тестирует mock-LLM'))

  // 2. Safe tool call (list_directory) must execute without a confirmation modal.
  const reply2 = await sendAndWait(windows, chat, 'Посмотри список файлов в проекте', 'папка assets', 30_000)
  checks.reply2 = reply2
  checks.modalAfterSafeTool = await panelEval<boolean>(windows, 'Boolean(document.querySelector(".modal"))')

  // 3. Dangerous tool call (run_shell) must open the confirmation modal and execute only after approval.
  chat.handleLocalMessage('Выполни команду проверки')
  const modalSeen = await waitForAsync(() => panelEval<boolean>(windows, 'Boolean(document.querySelector(".modal"))').then((v) => v === true), 15_000, 'confirmation modal')
  checks.modalSeen = modalSeen
  if (modalSeen) {
    checks.modalText = await panelEval<string>(windows, 'document.querySelector(".modal")?.innerText || ""')
    await sleep(500)
    checks.confirmShots = await capture(windows, '05-confirm', outDir)
    await panelEval<boolean>(windows, '(() => { const btn = document.querySelector(\'.modal [data-action="approve"]\'); if (btn) { btn.click(); return true } return false })()')
  }
  // The user message was already sent above to trigger the modal; wait for the tool result + final reply.
  let reply3 = ''
  await waitForAsync(
    async () => {
      const info = await assistantInfo(windows)
      reply3 = info.text
      return info.count > 0 && !info.pending && info.lastUserText.includes('команду проверки') && info.text.includes('bijou-test-ok')
    },
    30_000,
    'approved tool final reply'
  )
  checks.reply3 = reply3

  // 4. Dangerous tool call that the user rejects: command must not run, model gets denied=true.
  chat.handleLocalMessage('Выполни опасную команду')
  const modalSeen2 = await waitForAsync(() => panelEval<boolean>(windows, 'Boolean(document.querySelector(".modal"))').then((v) => v === true), 15_000, 'second confirmation modal')
  checks.modalSeen2 = modalSeen2
  if (modalSeen2) {
    checks.modalText2 = await panelEval<string>(windows, 'document.querySelector(".modal")?.innerText || ""')
    await panelEval<boolean>(windows, '(() => { const btn = document.querySelector(\'.modal [data-action="deny"]\'); if (btn) { btn.click(); return true } return false })()')
  }
  let reply4 = ''
  await waitForAsync(
    async () => {
      const info = await assistantInfo(windows)
      reply4 = info.text
      return info.count > 0 && !info.pending && info.lastUserText.includes('опасную команду') && info.text.includes('не разрешил')
    },
    25_000,
    'denied tool final reply'
  )
  checks.reply4 = reply4

  checks.ok = Boolean(
    String(checks.reply1).includes('SSE-потока') &&
      checks.memoryOk &&
      String(checks.reply2).includes('папка assets') &&
      checks.modalAfterSafeTool === false &&
      modalSeen &&
      reply3.includes('bijou-test-ok') &&
      modalSeen2 &&
      reply4.includes('не разрешил')
  )
  return checks
}

async function opencodeAsk(opts: SmokeOptions, text: string, timeoutMs: number): Promise<string> {
  const { windows, chat } = opts
  chat.handleLocalMessage(text)
  let last = ''
  const ok = await waitForAsync(
    async () => {
      const info = await assistantInfo(windows)
      if (!info.lastUserText.includes(text.slice(0, 18))) return false
      last = info.text
      return info.count > 0 && !info.pending && info.text.trim().length > 10
    },
    timeoutMs,
    `OpenCode reply for "${text.slice(0, 40)}"`
  )
  if (!ok) throw new Error(`OpenCode не ответил на «${text.slice(0, 60)}». Последний ответ: ${last.slice(0, 200)}`)
  return last
}

/** Real OpenCode CLI scenario: planner → Bijou tool execution → persona comment. Requires network/OpenCode auth. */
async function runOpencodeChecks(opts: SmokeOptions): Promise<Record<string, unknown>> {
  const { windows, chat, outDir } = opts
  const checks: Record<string, unknown> = {}
  const listReply = await opencodeAsk(opts, 'Посмотри, какие файлы лежат в папке assets. Просто перечисли их.', 120_000)
  checks.listReply = listReply
  const chatText1 = (await panelEval<string>(windows, 'document.querySelector(".chat-list")?.innerText || ""')) || ''
  checks.listToolSeen = chatText1.includes('list_directory')

  const shotsDir = join(electronApp.getPath('pictures'), 'Bijou Screenshots')
  const countShots = (): number => {
    try {
      return readdirSync(shotsDir).filter((f) => f.toLowerCase().endsWith('.png')).length
    } catch {
      return 0
    }
  }
  const before = countShots()
  const screenshotReply = await opencodeAsk(opts, 'Сделай скриншот моего экрана, пожалуйста.', 120_000)
  await sleep(500)
  const after = countShots()
  const chatText2 = (await panelEval<string>(windows, 'document.querySelector(".chat-list")?.innerText || ""')) || ''
  checks.screenshotReply = screenshotReply
  checks.screenshotsBefore = before
  checks.screenshotsAfter = after
  checks.screenshotToolSeen = chatText2.includes('take_screenshot') || chatText2.includes('Скриншот сохранён')
  checks.shots = await capture(windows, 'opencode-planner', outDir)

  // Dangerous action under provider=opencode: planner asks for run_shell, Bijou shows the confirmation modal, then executes.
  const shellText = "Выполни в PowerShell команду Write-Output 'opencode-test-ok' и скажи, что она вернула."
  chat.handleLocalMessage(shellText)
  const shellModalSeen = await waitForAsync(() => panelEval<boolean>(windows, 'Boolean(document.querySelector(".modal"))').then((v) => v === true), 30_000, 'OpenCode planner confirmation modal')
  checks.shellModalSeen = shellModalSeen
  if (shellModalSeen) {
    checks.shellModalText = await panelEval<string>(windows, 'document.querySelector(".modal")?.innerText || ""')
    await sleep(400)
    checks.shellConfirmShots = await capture(windows, 'opencode-confirm', outDir)
    await panelEval<boolean>(windows, '(() => { const btn = document.querySelector(\'.modal [data-action="approve"]\'); if (btn) { btn.click(); return true } return false })()')
  }
  let shellReply = ''
  const shellOk = await waitForAsync(
    async () => {
      const info = await assistantInfo(windows)
      shellReply = info.text
      return info.count > 0 && !info.pending && info.lastUserText.includes('Write-Output') && info.text.includes('opencode-test-ok')
    },
    90_000,
    'OpenCode planner run_shell final reply'
  )
  checks.shellReply = shellReply
  checks.shellOk = shellOk

  // Animation request: "станцуй" → play_animation {"action":"dance"}.
  const danceReply = await opencodeAsk(opts, 'Станцуй, пожалуйста!', 120_000)
  const chatText3 = (await panelEval<string>(windows, 'document.querySelector(".chat-list")?.innerText || ""')) || ''
  checks.danceReply = danceReply
  checks.danceToolSeen = chatText3.includes('play_animation') || chatText3.includes('Анимация: dance')
  await capture(windows, 'opencode-planner-final', outDir)

  checks.ok = Boolean(
    listReply.trim().length > 10 &&
      checks.listToolSeen &&
      screenshotReply.trim().length > 5 &&
      (after > before || checks.screenshotToolSeen) &&
      shellModalSeen &&
      shellOk &&
      danceReply.trim().length > 5 &&
      checks.danceToolSeen
  )
  return checks
}

/**
 * Headless-ish UI verification: run with BIJOU_SMOKE=1 electron .
 * Saves screenshots and diagnostics to smoke-out/, then exits.
 *
 * BIJOU_SMOKE_MODE=demo (default): model + overlay + demo chat + TTS + emotion + interaction + Twitch simulation + OBS chroma.
 * BIJOU_SMOKE_MODE=llm: mock OpenAI-compatible server scenario (SSE, memory tag, safe tool, confirm/deny dangerous tool).
 * BIJOU_SMOKE_MODE=opencode: real OpenCode CLI planner scenario (list_directory + take_screenshot via JSON plan).
 */
export async function runSmokeTest(opts: SmokeOptions): Promise<void> {
  const { windows, chat, settingsStore, outDir, getOverlayReport } = opts
  mkdirSync(outDir, { recursive: true })
  const rawMode = process.env.BIJOU_SMOKE_MODE
  const mode = rawMode === 'llm' ? 'llm' : rawMode === 'opencode' ? 'opencode' : 'demo'
  const result: Record<string, unknown> = { startedAt: new Date().toISOString(), mode, steps: [] }
  const steps: string[] = []
  const logStep = (text: string): void => {
    steps.push(text)
    console.log(`[smoke] ${text}`)
  }

  try {
    if (mode === 'demo') {
      // Ensure the demo provider is active for deterministic smoke tests.
      settingsStore.update({ brain: { provider: 'demo' }, twitch: { enabled: false } })
    }

    const panelLoaded = await waitFor(() => Boolean(windows.panel && !windows.panel.webContents.isLoading()), 20_000, 'panel load')
    logStep(`panelLoaded=${panelLoaded}`)
    const overlayLoaded = await waitFor(() => Boolean(windows.overlay && !windows.overlay.webContents.isLoading()), 20_000, 'overlay load')
    logStep(`overlayLoaded=${overlayLoaded}`)
    const overlayReady = await waitFor(() => windows.overlayReady, 25_000, 'overlay ready')
    logStep(`overlayReady=${overlayReady}`)
    const modelLoaded = await waitFor(() => Boolean(getOverlayReport().loaded), 25_000, 'avatar model/fallback load')
    logStep(`avatarLoaded=${modelLoaded} report=${JSON.stringify(getOverlayReport()).slice(0, 500)}`)

    await sleep(1800)
    const initialShots = await capture(windows, '01-initial', outDir)
    logStep(`initial screenshots: ${initialShots.join(', ')}`)

    if (windows.panel) {
      const text = await windows.panel.webContents.executeJavaScript('document.body.innerText.slice(0, 300)')
      result.panelTextSample = String(text)
    }
    if (windows.overlay) {
      try {
        result.overlayInfo = await windows.overlay.webContents.executeJavaScript('({ title: document.title, canvas: Boolean(document.querySelector("canvas")), subtitle: document.querySelector(".subtitle")?.textContent || "" })')
      } catch {
        /* ignore */
      }
    }

    let coreOk = Boolean(panelLoaded && overlayLoaded && overlayReady && modelLoaded)

    if (mode === 'llm') {
      const llm = await runLlmChecks(opts)
      result.llm = llm
      logStep(`llm checks: ${JSON.stringify(llm).slice(0, 900)}`)
      coreOk = coreOk && Boolean(llm.ok)
    } else if (mode === 'opencode') {
      const oc = await runOpencodeChecks(opts)
      result.opencodePlanner = oc
      logStep(`opencode planner checks: ${JSON.stringify(oc).slice(0, 900)}`)
      coreOk = coreOk && Boolean(oc.ok)
    } else {
      // Demo chat round-trip (includes TTS if voice sidecar is available).
      chat.handleLocalMessage('Привет, Биджу! Как дела?')
      let speechStarted = false
      const speechWaitStart = Date.now()
      while (Date.now() - speechWaitStart < 35_000) {
        await sleep(250)
        if (!windows.overlay || windows.overlay.isDestroyed()) break
        try {
          const hasSubtitle = await windows.overlay.webContents.executeJavaScript('Boolean(document.querySelector(".subtitle")?.textContent?.trim())')
          if (hasSubtitle) {
            speechStarted = true
            break
          }
        } catch {
          /* page may be reloading */
        }
      }
      logStep(`speechStarted=${speechStarted} after ${Date.now() - speechWaitStart}ms`)
      await sleep(speechStarted ? 1300 : 1500)
      const chatShots = await capture(windows, '02-chat', outDir)
      logStep(`chat screenshots: ${chatShots.join(', ')}`)
      result.speechStarted = speechStarted
      result.chatTextSample = await panelEval<string>(windows, 'document.querySelector(".chat-list")?.innerText?.slice(-500) || ""')
      result.subtitleSample = windows.overlay
        ? await windows.overlay.webContents.executeJavaScript('document.querySelector(".subtitle")?.textContent || ""').catch(() => '')
        : ''

      // Stop speech, then check emotion switch on a calm face.
      chat.stopSpeech()
      await sleep(500)
      chat.showEmotion('sleepy')
      await sleep(900)
      const emotionShots = await capture(windows, '03-emotion', outDir)
      result.emotionShots = emotionShots
      logStep(`emotion screenshots: ${emotionShots.join(', ')}`)

      // Procedural actions: dance and stretch screenshots mid-animation.
      chat.showAction('dance')
      await sleep(1250)
      const danceShots = await capture(windows, '03b-dance', outDir)
      result.danceShots = danceShots
      logStep(`dance screenshots: ${danceShots.join(', ')}`)
      await sleep(3500)
      chat.showAction('stretch')
      await sleep(1500)
      const stretchShots = await capture(windows, '03c-stretch', outDir)
      result.stretchShots = stretchShots
      logStep(`stretch screenshots: ${stretchShots.join(', ')}`)
      await sleep(2200)

      // Interaction: raycast hover hit/miss, drag position API, wheel-scale IPC path.
      const interaction = await interactionCheck(opts)
      result.interaction = interaction
      logStep(`interaction: ${JSON.stringify(interaction)}`)

      // Twitch simulation through filters + demo brain + speech queue.
      const beforeCount = (await assistantInfo(windows)).count
      settingsStore.update({ twitch: { enabled: true, channel: 'laciamemeframe', cooldownSec: 0, userCooldownSec: 0 } })
      await sleep(500)
      chat.simulateTwitch('Привет, Биджу! Расскажи шутку, а то скучно.', 'ТестовыйЗритель')
      let twitchReply = ''
      const twitchOk = await waitForAsync(
        async () => {
          const info = await assistantInfo(windows)
          twitchReply = info.text
          return info.count > beforeCount && !info.pending
        },
        20_000,
        'twitch simulated reply'
      )
      const twitchUserShown = Boolean(await panelEval<boolean>(windows, 'Boolean([...document.querySelectorAll(".chat-row.from-twitch")].find((el) => el.innerText.includes("ТестовыйЗритель")))'))
      result.twitch = { ok: twitchOk && twitchUserShown, reply: twitchReply, userShown: twitchUserShown }
      logStep(`twitch simulation ok=${twitchOk && twitchUserShown}`)
      chat.stopSpeech()
      settingsStore.update({ twitch: { enabled: false } })
      await sleep(400)

      // OBS chroma mode round-trip.
      const obs = await obsCheck(opts)
      result.obs = obs
      logStep(`obs chroma check: ${JSON.stringify(obs)}`)

      // Optional visual sweep of every settings tab (BIJOU_SMOKE_TABS=1).
      if (process.env.BIJOU_SMOKE_TABS === '1' && windows.panel && !windows.panel.isDestroyed()) {
        const tabLabels = ['Аватар', 'Голос', 'Мозг', 'Twitch', 'OBS', 'Память', 'GitHub', 'Чат']
        const tabShots: string[] = []
        for (const label of tabLabels) {
          const clicked = await panelEval<boolean>(
            windows,
            `(() => { const items = [...document.querySelectorAll('.nav-item')]; const el = items.find((i) => i.textContent.includes(${JSON.stringify(label)})); if (el) { el.click(); return true } return false })()`
          )
          await sleep(650)
          try {
            const image = await windows.panel.webContents.capturePage()
            const file = join(outDir, `tab-${tabLabels.indexOf(label) + 1}-${label.toLowerCase()}.png`)
            writeFileSync(file, image.toPNG())
            tabShots.push(file)
          } catch {
            /* ignore */
          }
          if (!clicked) logStep(`tab "${label}" not found`)
        }
        result.tabShots = tabShots
        logStep(`tab screenshots: ${tabShots.length}`)
      }

      // Informational checks (do not fail the demo smoke on machines without gh/OpenCode).
      try {
        result.github = await opts.github.status()
      } catch (error) {
        result.github = { error: String(error) }
      }
      if (process.env.BIJOU_SMOKE_OPENCODE === '1') {
        const oc = await opts.opencode.run('Ответь ровно одним словом: работает', { title: 'Bijou smoke test', autoApprove: false, timeoutMs: 90_000 })
        result.opencode = oc
        logStep(`opencode check: ok=${oc.ok} text="${oc.text.slice(0, 80)}" error=${oc.error || ''}`)
      }

      coreOk = coreOk && Boolean(interaction.ok) && Boolean(result.twitch && (result.twitch as { ok: boolean }).ok) && Boolean(obs.ok)
      if (process.env.BIJOU_SMOKE_OPENCODE === '1') coreOk = coreOk && Boolean(result.opencode && (result.opencode as { ok: boolean }).ok)
    }

    result.steps = steps
    result.ok = coreOk
  } catch (error) {
    result.ok = false
    result.error = error instanceof Error ? error.stack || error.message : String(error)
    console.log('[smoke] error:', result.error)
  } finally {
    result.finishedAt = new Date().toISOString()
    writeFileSync(join(outDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8')
    windows.prepareQuit()
    try {
      chat.dispose()
      settingsStore.saveNow()
    } catch {
      /* ignore */
    }
    // Give the last console output a moment, then terminate reliably.
    setTimeout(() => opts.app.exit(result.ok ? 0 : 1), 350)
  }
}
