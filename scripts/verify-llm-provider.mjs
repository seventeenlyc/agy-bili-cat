import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = await mkdtemp(path.join(os.tmpdir(), 'whale-llm-'))
const whaleHome = path.join(root, 'whale')
const userHome = path.join(root, 'user')
const configPath = path.join(whaleHome, 'bili-whale.config.json')
const keyPath = path.join(userHome, '.bili-ai', 'llm-credentials.json')
const route = '/dsh-bili/api/settings'
const keyRoute = '/dsh-bili/api/llm-credentials'
const savedKey = 'fixture-local-api-key'
const envKey = 'fixture-env-api-key'
const anthropicKey = 'fixture-anthropic-api-key'
const geminiKey = 'fixture-gemini-api-key'
const requests = []
let nativeMode = 'ok'
let host
let scheduler
let upstreamMode = 'ok'
let streamStarted, streamClosed
const server = createServer(async (req, res) => {
  if (req.url === '/redirect-target') {
    requests.push({ path: req.url, authorization: req.headers.authorization })
    res.writeHead(204).end()
    return
  }
  const chunks = []
  for await (const part of req) chunks.push(part)
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const native = req.url.startsWith('/anthropic/') ? 'anthropic' : req.url.startsWith('/gemini/') ? 'gemini' : null
  if (native) {
    const { authorization, 'x-api-key': anthropic, 'anthropic-version': version, 'x-goog-api-key': gemini } = req.headers
    requests.push({ path: req.url, data, authorization, anthropic, version, gemini })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const sse = value => 'data: ' + JSON.stringify(value) + '\n\n'
    if (native === 'anthropic') {
      res.write('event: ping\n' + sse({ type: 'ping' }))
      if (nativeMode === 'tool') return res.end(sse({ type: 'content_block_start', content_block: { type: 'tool_use' } }))
      res.write(sse({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '勿混入正文' } }))
      res.write(sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: '{"result":' } }))
      res.write(sse({ type: 'content_block_delta', delta: { type: 'text_delta', text: '"鲸鱼"}' } }))
      res.write(sse({ type: 'message_delta', delta: { stop_reason: nativeMode === 'length' ? 'max_tokens' : 'end_turn' } }))
      res.end(nativeMode === 'truncated' ? undefined : sse({ type: 'message_stop' }))
      return
    }
    if (nativeMode === 'blocked') return res.end(sse({ promptFeedback: { blockReason: 'SAFETY' } }))
    if (nativeMode === 'tool') return res.end(sse({ candidates: [{ content: { parts: [{ functionCall: { name: 'unknown' } }] } }] }))
    res.write(sse({ candidates: [{ content: { parts: [{ text: '勿混入正文', thought: true }, { text: '{"result":' }] } }] }))
    res.end(sse({ candidates: [{ index: 0, content: { parts: [{ text: '"鲸鱼"}' }] }, finishReason: nativeMode === 'length' ? 'MAX_TOKENS' : 'STOP' }] }))
    return
  }
  requests.push({ path: req.url, authorization: req.headers.authorization, data })
  if (upstreamMode === 'redirect') {
    res.writeHead(307, { Location: '/redirect-target' }).end()
    return
  }
  if (upstreamMode === 'http-error') {
    res.writeHead(401).end(JSON.stringify({ error: req.headers.authorization }))
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  if (upstreamMode === 'cancel') {
    res.once('close', streamClosed)
    res.write('data: {"choices":[{"index":0,"delta":{"content":"waiting"}}]}\n\n', streamStarted)
    return
  }
  const finish = (reason) => 'data: ' + JSON.stringify({
    choices: [{ index: 0, delta: {}, finish_reason: reason }],
  }) + '\r\n\r\n'
  if (upstreamMode === 'raw-error') {
    res.end('data: {"error":{"message":"' + savedKey + '"}}\n\n')
    return
  }
  if (upstreamMode === 'tools') {
    res.end('data: {"choices":[{"index":0,"delta":{"tool_calls":[{}]},"finish_reason":"tool_calls"}]}\n\n')
    return
  }
  let output = '{"result":"鲸鱼"}'
  if (upstreamMode === 'diary') {
    const prompt = data.messages.at(-1).content
    const [source] = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
    output = JSON.stringify({
      action: 'write', text: '我记得字幕里谈到的颜色。', quotes: [{ eventId: source.id, text: source.text }],
    })
  }
  const dataFrame = 'data: {"choices":[\r\ndata: ' + JSON.stringify({
    index: 0, delta: { reasoning_content: '分析', content: output },
  }) + ']}\r\n\r\n'
  const encoded = Buffer.from(': keepalive\r\n\r\n' + dataFrame)
  const encodedSplit = encoded.indexOf(Buffer.from('鲸')) + 1
  res.write(encoded.subarray(0, 12)) // First write ends with a CR.
  await delay(5)
  const tail = upstreamMode === 'incomplete'
    ? 'data: [DONE]\n\n'
    : finish(upstreamMode === 'length' ? 'length' : 'stop') + 'data: [DONE]\n\n'
  if (encodedSplit > 12) {
    res.write(encoded.subarray(12, encodedSplit))
    await delay(5)
    res.write(encoded.subarray(encodedSplit))
  } else {
    res.write(encoded.subarray(12))
  }
  res.end(tail)
})

try {
  await mkdir(whaleHome, { recursive: true })
  await mkdir(userHome, { recursive: true })
  const full = {
    self: { mid: '100' }, owner: { mid: '200' }, diary: { enabled: true, push: false },
    listen: { dm: false, comment: false },
    life: { enabled: true, paused: true, affect: { enabled: false } },
    chat: { dynamic: false, shareReply: false, followup: false, idle: false },
    llm: { apiKey: savedKey },
  }
  await writeFile(configPath, JSON.stringify(full))
  Object.assign(process.env, {
    HOME: userHome, USERPROFILE: userHome, WHALE_HOME: whaleHome,
    BILI_WHALE_CONFIG: configPath, WHALE_NODE: process.execPath, WHALE_TEST_LLM_KEY: envKey,
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/compat/v1'
  const { createAgyHost } = await import('../lib/agy-host.js')
  const { createAgyCli } = await import('../lib/agy-cli.js')
  const { createLlmProvider } = await import('../lib/llm-provider.js')
  const plugin = (await import('../lib/index.js')).default
  const routes = new Map()
  const cliCalls = []
  const fakeAgy = path.join(root, 'fake-agy.mjs')
  await writeFile(fakeAgy, `
    import { createInterface } from 'node:readline'
    const id = 'worker-turn'
    const print = event => console.log(JSON.stringify(event))
    const step = step_type => print({ event: 'step_update', step_update: {
      conversation_id: id, state: 'DONE', step_type,
    } })
    print({ event: 'init', conversation_id: id })
    for await (const line of createInterface({ input: process.stdin })) {
      step('user_input')
      const prompt = JSON.parse(line).message.content
      if (prompt.includes('request a tool')) step('tool')
      print({ event: 'result', result: {
        conversation_id: id, status: 'SUCCESS', response: JSON.stringify({ prompt }),
        usage: { output_tokens: 32 },
      } })
    }
  `)
  const agy = createAgyCli({
    workDir: root,
    defaultModel: 'foreground-model',
    spawnProcess: (_, args, options) => {
      cliCalls.push(args)
      return spawn(process.execPath, [fakeAgy, ...args], options)
    },
  })
  host = createAgyHost({
    ...createLlmProvider({ agy }),
    app: { api: (name, handler, method) => routes.set(method + ' ' + name, handler) },
    agentApi: {}, whaleHome,
  })
  plugin.apply(host.ctx)
  const api = async (name, data, method = 'POST') => {
    const handler = method === 'GET'
      ? routes.get('POST /api/whale/read' + name) ?? routes.get('GET ' + name)
      : routes.get(method + ' ' + name)
    assert.ok(handler, 'Missing API route: ' + name)
    const { status, body } = await handler(data)
    assert.ok([savedKey, envKey, anthropicKey, geminiKey].every(secret => !body.includes(secret)), 'Settings route disclosed an API key')
    return { status, body: JSON.parse(body) }
  }
  assert.deepEqual((await api(route, {}, 'GET')).body.config.llm, {
    type: 'none', baseUrl: '', model: '', apiKeyEnv: '',
  })

  const { createHostTextComplete } = await import('../lib/host-text-complete.js')
  const complete = createHostTextComplete(host.ctx, { timeoutMs: 5000 })
  const invoke = (signal) => complete({ signal, prompt: 'fixture prompt', system: 'fixture system', maxTokens: 42 })
  assert.equal(complete.available(), false)
  assert.equal((await api(route, { config: { llm: { apiKey: savedKey } } })).status, 400)
  for (const candidate of [
    'http://example.org/v1', 'https://user:password@example.org/v1', 'https://example.org/v1?key=secret',
  ]) {
    assert.equal((await api(route, { config: { llm: {
      type: 'openai-compatible', baseUrl: candidate, model: 'first-model',
    } } })).status, 400)
  }
  const first = await api(route, { config: { llm: { type: 'openai-compatible', baseUrl, model: 'first-model' } } })
  assert.equal(first.status, 200)
  assert.deepEqual(first.body.llmCredentials, { present: false, source: null })
  assert.equal(complete.available(), true)
  assert.equal(await invoke(), '{"result":"鲸鱼"}')
  assert.deepEqual(requests.at(-1), {
    path: '/compat/v1/chat/completions', authorization: undefined,
    data: {
      model: 'first-model', stream: true, max_tokens: 42,
      messages: [{ role: 'system', content: 'fixture system' }, { role: 'user', content: 'fixture prompt' }],
    },
  })
  assert.ok(!(await readFile(configPath, 'utf8')).includes(savedKey))
  console.log('PASS 真实 agy-host 接口与补全入口通过分段 SSE，验证请求体及 URL 校验')

  assert.equal((await api(route, { config: { llm: { model: 'second-model', apiKeyEnv: 'WHALE_TEST_LLM_KEY' } } })).status, 200)
  assert.equal(await invoke(), '{"result":"鲸鱼"}')
  assert.equal(requests.at(-1).data.model, 'second-model')
  assert.equal(requests.at(-1).authorization, 'Bearer ' + envKey)
  assert.deepEqual((await api(keyRoute, {}, 'GET')).body.llmCredentials, { present: true, source: 'env' })
  assert.equal((await api(keyRoute, { action: 'save', apiKey: 'bad\r\nkey' })).status, 400)
  host.ctx.connection.requestRejection = () => 401
  const unauthorized = await routes.get('POST ' + keyRoute)({ action: 'save', apiKey: savedKey })
  assert.equal(unauthorized.status, 401)
  await assert.rejects(stat(keyPath), { code: 'ENOENT' })
  host.ctx.connection.requestRejection = () => null
  assert.deepEqual((await api(keyRoute, { action: 'save', apiKey: savedKey })).body.llmCredentials, { present: true, source: 'file' })
  assert.equal(await invoke(), '{"result":"鲸鱼"}')
  assert.equal(requests.at(-1).authorization, 'Bearer ' + savedKey)
  assert.equal(JSON.parse(await readFile(keyPath, 'utf8')).apiKey, savedKey)
  if (process.platform !== 'win32') assert.equal((await stat(keyPath)).mode & 0o777, 0o600)
  assert.deepEqual((await api(keyRoute, { action: 'clear' })).body.llmCredentials, { present: true, source: 'env' })
  assert.equal(await invoke(), '{"result":"鲸鱼"}')
  assert.equal(requests.at(-1).authorization, 'Bearer ' + envKey)
  console.log('PASS 同一进程切换模型及环境变量/独立文件凭据，配置和接口只返回公开字段')

  for (const [mode, code] of [
    ['redirect', 'WHALE_LLM_REDIRECT'],
    ['http-error', 'WHALE_LLM_HTTP'],
    ['raw-error', 'WHALE_LLM_PROTOCOL'],
    ['tools', 'AFFECT_TOOL_CALL'],
    ['incomplete', 'AFFECT_INCOMPLETE'],
    ['length', 'AFFECT_FINISH_INVALID'],
  ]) {
    upstreamMode = mode
    await assert.rejects(invoke(), err => {
      assert.equal(err.code, code)
      assert.ok(!String(err).includes(savedKey) && !String(err).includes(envKey))
      return true
    })
  }
  assert.ok(requests.every(item => item.path !== '/redirect-target'))
  upstreamMode = 'cancel'
  const started = new Promise(resolve => { streamStarted = resolve })
  const closed = new Promise(resolve => { streamClosed = resolve })
  const controller = new AbortController()
  const pending = invoke(controller.signal)
  const cancelled = assert.rejects(pending, { message: 'fixture stop' })
  const deadline = async (event, message) => {
    const timer = new AbortController()
    try {
      return await Promise.race([event, delay(2000, undefined, { signal: timer.signal }).then(() => { throw Error(message) })])
    } finally { timer.abort() }
  }
  await deadline(started, 'Upstream stream was not opened')
  controller.abort(Error('fixture stop'))
  await cancelled
  await deadline(closed, 'Upstream stream was not closed')
  console.log('PASS 拒绝重定向、工具、截断和异常完成，保留取消语义且屏蔽上游错误详情')

  assert.equal((await api(route, { config: { llm: { apiKeyEnv: 'WHALE_TEST_UNSET_LLM_KEY' } } })).status, 200)
  assert.equal(complete.available(), false)
  await assert.rejects(invoke(), { code: 'AFFECT_LLM_UNAVAILABLE' })

  // Existing on-disk OpenAI keys remain usable and must never cross provider boundaries.
  await writeFile(keyPath, JSON.stringify({ apiKey: savedKey }))
  const localBase = new URL(baseUrl).origin
  const saveSettings = llm => api(route, { config: { llm } })
  const switchToAnthropic = await saveSettings({ type: 'anthropic', model: 'claude-fixture' })
  assert.equal(switchToAnthropic.status, 200, 'Anthropic should accept its default endpoint')
  assert.equal(switchToAnthropic.body.config.llm.apiKeyEnv, '')
  assert.notEqual(switchToAnthropic.body.config.llm.baseUrl, baseUrl)
  assert.equal(switchToAnthropic.body.llmCredentials.present, false)
  assert.equal((await saveSettings({ baseUrl: localBase + '/anthropic/v1' })).status, 200)
  assert.equal((await api(keyRoute, { action: 'save', provider: 'gemini', apiKey: geminiKey })).status, 409)
  assert.equal((await api(keyRoute, { action: 'save', provider: 'anthropic', apiKey: anthropicKey })).status, 200)
  assert.equal(await invoke(), '{"result":"鲸鱼"}')
  assert.deepEqual(requests.at(-1), {
    path: '/anthropic/v1/messages', authorization: undefined, anthropic: anthropicKey, version: '2023-06-01', gemini: undefined,
    data: {
      model: 'claude-fixture', stream: true, max_tokens: 42, system: 'fixture system',
      messages: [{ role: 'user', content: 'fixture prompt' }],
    },
  })
  nativeMode = 'truncated'
  await assert.rejects(invoke(), { code: 'AFFECT_INCOMPLETE' })
  nativeMode = 'tool'
  await assert.rejects(invoke(), { code: 'AFFECT_TOOL_CALL' })

  assert.equal((await saveSettings({ type: 'gemini', model: '../other/model' })).status, 400)
  const switchToGemini = await saveSettings({ type: 'gemini', baseUrl: localBase + '/gemini', model: 'models/gemini-fixture' })
  assert.equal(switchToGemini.status, 200)
  assert.equal(switchToGemini.body.llmCredentials.present, false)
  assert.equal((await api(keyRoute, { action: 'save', provider: 'gemini', apiKey: geminiKey })).status, 200)
  nativeMode = 'ok'
  assert.equal(await invoke(), '{"result":"鲸鱼"}')
  assert.deepEqual(requests.at(-1), {
    path: '/gemini/v1beta/models/gemini-fixture:streamGenerateContent?alt=sse',
    authorization: undefined, anthropic: undefined, version: undefined, gemini: geminiKey,
    data: {
      systemInstruction: { parts: [{ text: 'fixture system' }] },
      contents: [{ role: 'user', parts: [{ text: 'fixture prompt' }] }],
      generationConfig: { maxOutputTokens: 42 },
    },
  })
  for (const [mode, code] of [['blocked', 'AFFECT_FINISH_INVALID'], ['length', 'AFFECT_FINISH_INVALID'], ['tool', 'AFFECT_TOOL_CALL']]) {
    nativeMode = mode
    await assert.rejects(invoke(), { code })
  }
  assert.equal((await api(keyRoute, { action: 'clear', provider: 'gemini' })).body.llmCredentials.present, false)
  assert.equal((await saveSettings({ type: 'anthropic', baseUrl: localBase + '/anthropic/v1', model: 'claude-fixture' })).body.llmCredentials.source, 'file')
  nativeMode = 'ok'
  assert.equal(await invoke(), '{"result":"鲸鱼"}')
  assert.equal(requests.at(-1).anthropic, anthropicKey)
  console.log('PASS Anthropic 与 Gemini 原生请求、流式文本、结束状态和提供商密钥隔离')

  const externalRequestCount = requests.length
  const builtIn = await api(route, { config: { llm: { type: 'antigravity', model: 'fixture-agy-model' } } })
  assert.equal(builtIn.status, 200)
  assert.deepEqual(builtIn.body.config.llm, {
    type: 'antigravity', baseUrl: '', model: 'fixture-agy-model', apiKeyEnv: '',
  })
  assert.deepEqual(builtIn.body.llmCredentials, { present: false, source: null })
  assert.equal((await api(keyRoute, { action: 'clear', provider: 'antigravity' })).status, 400)
  const reply = JSON.parse(await invoke())
  assert.match(reply.prompt, /fixture system/)
  assert.match(reply.prompt, /fixture prompt/)
  const args = cliCalls.at(-1)
  assert.equal(args[args.indexOf('--model') + 1], 'fixture-agy-model')
  assert.equal(args.includes('--conversation'), false)
  assert.equal(args.includes('--disable-slash-commands'), true)
  const settings = JSON.parse(args[args.indexOf('--settings') + 1])
  assert.equal(settings.toolPermission, 'strict')
  assert.ok(settings.permissions.deny.includes('mcp(*)'))
  await assert.rejects(complete({ prompt: 'request a tool' }), { code: 'AFFECT_TOOL_CALL' })
  assert.equal((await api(route, { config: { llm: { model: '' } } })).status, 200)
  await invoke()
  assert.equal(cliCalls.at(-1).includes('--model'), false)
  assert.equal(requests.length, externalRequestCount)
  console.log('PASS Antigravity 内置模型可保存、传递模型 ID、使用 CLI 默认模型并拒绝工具调用')

  const restored = await saveSettings({ type: 'openai-compatible', baseUrl, model: 'second-model', apiKeyEnv: 'WHALE_TEST_LLM_KEY' })
  assert.equal(restored.status, 200)
  assert.equal(restored.body.llmCredentials.source, 'file')
  host.dispose()
  host = createAgyHost({ ...createLlmProvider(), agentApi: {}, whaleHome })

  const { startScheduler } = await import('../lib/scheduler.js')
  const { createLifeStore } = await import('../tools/lib/life-store.mjs')
  const workerConfig = restored.body.config
  workerConfig.life.paused = false
  workerConfig.share.enabled = false
  await writeFile(configPath, JSON.stringify(workerConfig))
  const life = createLifeStore({
    dshHome: whaleHome, account: full.self.mid, owner: full.owner.mid,
    fullConfig: workerConfig, now: () => Date.now() - 121_000,
  })
  const event = await life.record('video-read', {
    origin: 'video', target: 'fixture-video', text: '字幕里有一片晚霞', data: { subtitle: true },
  })
  upstreamMode = 'diary'
  scheduler = startScheduler(host.ctx, {
    dshHome: whaleHome, biliMjs: path.resolve('tools/bili.mjs'),
    cwd: path.join(whaleHome, 'whale-work'), sessionId: 'fixture-worker',
  })
  await scheduler.affectTick()
  assert.equal(scheduler.diaryStatus().status, 'committed')
  assert.equal(life.diaryStatus().cursors.public, event.seq)
  console.log('PASS 真实调度器的日记工作器通过补全桥消费本地上游并推进日记游标')
} finally {
  scheduler?.stop()
  host?.dispose()
  server.closeAllConnections()
  if (server.listening) await new Promise(resolve => server.close(resolve))
  await rm(root, { recursive: true, force: true })
}
