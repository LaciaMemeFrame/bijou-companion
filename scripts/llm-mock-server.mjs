#!/usr/bin/env node
/**
 * Minimal OpenAI-compatible mock server for end-to-end tests of Bijou's brain:
 * SSE streaming, tool calls (safe + dangerous), [remember: ...] tag.
 * Not used by the app at runtime.
 */
import { createServer } from 'node:http'

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sse(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`)
}

function streamContent(res, id, chunks) {
  sse(res, { id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })
  for (const chunk of chunks) {
    sse(res, { id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] })
  }
  sse(res, { id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  res.write('data: [DONE]\n\n')
  res.end()
}

function streamToolCall(res, id, callId, name, args) {
  // Split arguments into fragments to exercise accumulation on the client.
  const mid = Math.max(1, Math.floor(args.length / 2))
  sse(res, { id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [{ index: 0, id: callId, type: 'function', function: { name, arguments: '' } }] }, finish_reason: null }] })
  sse(res, { id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(0, mid) } }] }, finish_reason: null }] })
  sse(res, { id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(mid) } }] }, finish_reason: null }] })
  sse(res, { id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
  res.write('data: [DONE]\n\n')
  res.end()
}

function sinceLastUser(messages) {
  let idx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      idx = i
      break
    }
  }
  return idx < 0 ? { user: null, tail: [] } : { user: messages[idx], tail: messages.slice(idx + 1) }
}

export function startMockLlm(port = 0) {
  const state = { requests: [], scenarios: [], deniedSeen: false, approvedResultSeen: false }
  let counter = 0
  const server = createServer(async (req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-bijou', object: 'model' }, { id: 'mock-other', object: 'model' }] }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const raw = await readBody(req)
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        res.writeHead(400, { ...cors, 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'bad json' } }))
        return
      }
      const messages = body.messages || []
      const { user, tail } = sinceLastUser(messages)
      const userText = String(user?.content || '')
      const id = `chatcmpl-mock-${++counter}`
      const toolMessages = tail.filter((m) => m.role === 'tool')
      const assistantToolCalls = tail.filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length).flatMap((m) => m.tool_calls)
      state.requests.push({ userText, toolMessages: toolMessages.length, hasTools: Array.isArray(body.tools) ? body.tools.length : 0, stream: Boolean(body.stream) })
      if (!body.stream) {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '[emotion:neutral] Mock OK' }, finish_reason: 'stop' }] }))
        return
      }
      res.writeHead(200, {
        ...cors,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })

      const lastTool = toolMessages[toolMessages.length - 1]
      let toolPayload = null
      if (lastTool) {
        try {
          toolPayload = JSON.parse(lastTool.content)
        } catch {
          toolPayload = { raw: lastTool.content }
        }
      }
      const calledNames = assistantToolCalls.map((c) => c.function?.name || '')

      // ── Final turns after tool results ──
      if (toolPayload) {
        if (calledNames.includes('list_directory')) {
          const entries = toolPayload.entries || toolPayload.result?.entries || []
          const count = Array.isArray(entries) ? entries.length : 0
          streamContent(res, id, ['[emotion:smirk] Заглянула в папку: ', `внутри ${count} элементов, и да — папка assets на месте. `, '[remember: В папке assets лежит модель]'])
          return
        }
        if (calledNames.includes('run_shell')) {
          if (toolPayload.denied) {
            state.deniedSeen = true
            streamContent(res, id, ['[emotion:sarcasm] Ладно, не буду выполнять — ', 'ты не разрешил. Ценю твою осторожность, между нами.'])
            return
          }
          const stdout = String(toolPayload.stdout || toolPayload.result?.stdout || '')
          if (stdout.includes('bijou-test-ok')) state.approvedResultSeen = true
          streamContent(res, id, ['[emotion:joy] Команда прошла! ', `PowerShell честно вернул: ${stdout.trim() || 'пусто'}.`])
          return
        }
        streamContent(res, id, ['[emotion:neutral] Готово, инструмент отработал.'])
        return
      }

      // ── First turns: decide whether to call a tool ──
      if (userText.includes('Посмотри список файлов')) {
        state.scenarios.push('list_directory')
        streamToolCall(res, id, 'call_mock_list_1', 'list_directory', JSON.stringify({ path: 'assets' }))
        return
      }
      if (userText.includes('опасную команду')) {
        state.scenarios.push('run_shell_deny')
        streamToolCall(res, id, 'call_mock_shell_deny', 'run_shell', JSON.stringify({ command: "Write-Output 'should-not-run'", reason: 'Проверка отказа пользователя' }))
        return
      }
      if (userText.includes('команду проверки')) {
        state.scenarios.push('run_shell_approve')
        streamToolCall(res, id, 'call_mock_shell_ok', 'run_shell', JSON.stringify({ command: "Write-Output 'bijou-test-ok'", reason: 'Проверка подтверждения опасного действия' }))
        return
      }
      if (userText.includes('SSE') || userText.includes('Расскажи')) {
        state.scenarios.push('sse_stream')
        streamContent(res, id, ['[emotion:smirk] Привет! ', 'Это тест настоящего SSE-потока. ', '[remember: Пользователь тестирует mock-LLM] ', 'И да, я всё ещё сонная.'])
        return
      }
      state.scenarios.push('fallback')
      streamContent(res, id, ['[emotion:neutral] Я на связи.'])
      return
    }
    res.writeHead(404, { ...cors, 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not found' } }))
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      const actualPort = typeof address === 'object' && address ? address.port : port
      resolve({
        server,
        port: actualPort,
        baseUrl: `http://127.0.0.1:${actualPort}/v1`,
        state,
        close: () => new Promise((r) => server.close(() => r()))
      })
    })
  })
}
