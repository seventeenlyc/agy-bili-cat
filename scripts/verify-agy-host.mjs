#!/usr/bin/env node
// 完全离线验证 P2：agentapi 异步包装、agy-host 伪 ctx 适配层、session/not-found 重建、
// runState 忙碌判断 + 90s 冷却、webServer 回调式路由、以及与 lib/index.js & scheduler.js 的集成。
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-agy-host-'))
const whaleHome = path.join(tmpRoot, 'whale-home')
const workDir = path.join(whaleHome, 'whale-work')
const fakeHome = path.join(tmpRoot, 'user-home')
const cfgFile = path.join(whaleHome, 'bili-whale.config.json')
const fakeExe = path.join(tmpRoot, 'fake-agentapi.mjs')
const cliLogFile = path.join(tmpRoot, 'agentapi-calls.jsonl')
const deletedConvsFile = path.join(tmpRoot, 'deleted-convs.json')

fs.mkdirSync(whaleHome, { recursive: true })
fs.mkdirSync(workDir, { recursive: true })
fs.mkdirSync(fakeHome, { recursive: true })
fs.writeFileSync(deletedConvsFile, '[]', 'utf8')
fs.writeFileSync(
  cfgFile,
  JSON.stringify(
    {
      self: { mid: '100', name: '小鲸鱼' },
      owner: { mid: '200', name: '老大' },
      night: { windows: [{ start: '00:00', end: '23:59', wakes: 1 }], skipChance: 0, minGapMin: 1, maxVideos: 3 },
      listen: { dm: false, comment: false },
      life: { enabled: false, paused: false, affect: { enabled: false } },
      diary: { enabled: false, push: false },
      notify: { type: 'none' },
      quota: { shareDaily: 3 },
    },
    null,
    2,
  ),
)

// Fake agentapi CLI (.mjs executed via process.execPath)
fs.writeFileSync(
  fakeExe,
  `import fs from 'node:fs'
import crypto from 'node:crypto'

const argv = process.argv.slice(2)
const logFile = process.env.FAKE_AGENTAPI_LOG
const deletedFile = process.env.FAKE_DELETED_CONVS
if (argv[0] !== 'agentapi') {
  console.error('Expected agentapi subcommand')
  process.exit(2)
}
const sub = argv[1]
const rest = argv.slice(2)
if (logFile) {
  fs.appendFileSync(logFile, JSON.stringify({ sub, rest, projectId: process.env.ANTIGRAVITY_PROJECT_ID ?? null }) + '\\n')
}

if (sub === 'new-conversation') {
  const id = 'agy-' + crypto.randomUUID().slice(0, 8)
  const prompt = rest[rest.length - 1] || ''
  console.log(JSON.stringify({ response: { newConversation: { prompt, conversationId: id } } }))
  process.exit(0)
}

if (sub === 'send-message') {
  if (rest.includes('--as-user') || rest.includes('--model') || rest.some(a => a.startsWith('--model='))) {
    console.log(JSON.stringify({ response: {}, error: 'failed to parse args: flag provided but not defined' }))
    console.error('flag provided but not defined')
    process.exit(1)
  }
  const positional = rest.filter(a => !a.startsWith('--'))
  const recipientId = positional[0]
  const content = positional[1] ?? ''
  const deleted = JSON.parse(fs.readFileSync(deletedFile, 'utf8'))
  if (deleted.includes(recipientId)) {
    console.log(JSON.stringify({ response: {}, error: 'conversation not found: ' + recipientId }))
    console.error('conversation not found')
    process.exit(1)
  }
  console.log(JSON.stringify({ response: { sendMessage: { recipientId, content } } }))
  process.exit(0)
}

if (sub === 'get-conversation-metadata') {
  console.log(JSON.stringify({ response: { conversationMetadata: { metadata: { projectId: process.env.ANTIGRAVITY_PROJECT_ID || '' } } } }))
  process.exit(0)
}

console.error('Unknown subcommand: ' + sub)
process.exit(2)
`,
  'utf8',
)

// Mock Language Server HTTP endpoint for GetConversation
let lsStateMap = new Map()
const lsServer = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => {
    body += c
  })
  req.on('end', () => {
    if (req.url === '/product.v1.ConversationService/GetConversation') {
      const csrf = req.headers['x-antigravity-csrf-token']
      if (csrf !== 'test-csrf-token') {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid csrf' }))
        return
      }
      const parsed = JSON.parse(body || '{}')
      const entry = lsStateMap.get(parsed.conversationId)
      if (!entry || entry.missing) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 'not_found', message: 'conversation not found' }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: parsed.conversationId,
          state: {
            runState: entry.runState,
            updateTime: entry.updateTime ?? null,
          },
        }),
      )
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
})

function readCalls() {
  if (!fs.existsSync(cliLogFile)) return []
  return fs
    .readFileSync(cliLogFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function makeFakeApp() {
  const routes = new Map()
  return {
    routes,
    api(pathname, handler, method = 'POST') {
      if (!routes.has(pathname)) routes.set(pathname, new Map())
      routes.get(pathname).set(method.toUpperCase(), handler)
    },
    async invoke(method, pathname, data = {}) {
      const mMap = routes.get(pathname)
      assert.ok(mMap, `Route not registered: ${pathname}`)
      const handler = mMap.get(method.toUpperCase())
      assert.ok(handler, `Method ${method} not registered on ${pathname}`)
      return handler(data)
    },
  }
}

try {
  await new Promise((resolve) => lsServer.listen(0, '127.0.0.1', resolve))
  const lsPort = lsServer.address().port
  const lsAddress = `127.0.0.1:${lsPort}`

  // Isolate paths.mjs before importing lib modules
  process.env.HOME = fakeHome
  process.env.USERPROFILE = fakeHome
  process.env.WHALE_HOME = whaleHome
  process.env.DSH_HOME = whaleHome
  process.env.BILI_WHALE_CONFIG = cfgFile
  process.env.WHALE_NODE = process.execPath
  process.env.ANTIGRAVITY_AGENTAPI_EXE = fakeExe
  process.env.ANTIGRAVITY_LS_ADDRESS = lsAddress
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'test-csrf-token'
  process.env.ANTIGRAVITY_PROJECT_ID = 'proj-verify-1'
  process.env.FAKE_AGENTAPI_LOG = cliLogFile
  process.env.FAKE_DELETED_CONVS = deletedConvsFile

  const { createAgentApi } = await import('../lib/agentapi.js')
  const { createAgyHost, buildConversationTitle } = await import('../lib/agy-host.js')
  const { createSessionDelivery } = await import('../lib/session-delivery.js')
  const { startScheduler } = await import('../lib/scheduler.js')
  const { readSchedulerHealth } = await import('../lib/scheduler-health.js')
  const plugin = (await import('../lib/index.js')).default

  // 1. Title routing verification
  assert.equal(buildConversationTitle({ sessionRole: 'browse-main' }), '🐋 浏览')
  assert.equal(buildConversationTitle({ sessionRole: 'private-main' }), '🐋 私信')
  assert.equal(
    buildConversationTitle({ sessionRole: 'public-task', requestId: 'bili-whale-listen-abcdef1234567890' }),
    '🐋 回复 abcdef123456',
  )
  console.log('PASS 1: 三类会话角色标题路由正确')

  // 2 & 3. First prompt -> new-conversation + persistence, second prompt -> send-message without --as-user/--model
  let nowMs = Date.parse('2026-12-02T12:00:00.000Z')
  const agentApi = createAgentApi({
    agentApiExe: fakeExe,
    lsAddress,
    csrfToken: 'test-csrf-token',
    projectId: 'proj-verify-1',
    env: { ...process.env },
  })
  const fakeApp = makeFakeApp()
  const host = createAgyHost({
    app: fakeApp,
    agentApi,
    whaleHome,
    workDir,
    projectId: 'proj-verify-1',
    now: () => nowMs,
  })

  await host.ctx.sessionController.create({ sessionId: 'local-browse-1', cwd: workDir, sessionRole: 'browse-main' })
  const firstRes = await host.ctx.sessionController.prompt({
    sessionId: 'local-browse-1',
    sessionRole: 'browse-main',
    memoryScene: 'public-recommendation',
    requestId: 'bili-whale-wake:w1:1',
    content: [{ type: 'text', text: '第一轮唤醒' }],
  })
  assert.ok(firstRes.conversationId.startsWith('agy-'))
  const mapPath = path.join(whaleHome, 'whale-agy-sessions.json')
  assert.ok(fs.existsSync(mapPath), 'whale-agy-sessions.json must exist')
  const persisted = JSON.parse(fs.readFileSync(mapPath, 'utf8'))
  assert.equal(persisted.schema, 1)
  assert.equal(persisted.sessions['local-browse-1'].conversationId, firstRes.conversationId)
  assert.equal(persisted.sessions['local-browse-1'].title, '🐋 浏览')

  await host.ctx.sessionController.create({ sessionId: 'local-dm-1', cwd: workDir, sessionRole: 'private-main' })
  await host.ctx.sessionController.prompt({
    sessionId: 'local-dm-1',
    sessionRole: 'private-main',
    memoryScene: 'private-reply',
    requestId: 'bili-whale-dm-r1',
    content: [{ type: 'text', text: '私信你好' }],
  })
  await host.ctx.sessionController.create({ sessionId: 'local-pub-1', cwd: workDir, sessionRole: 'public-task' })
  await host.ctx.sessionController.prompt({
    sessionId: 'local-pub-1',
    sessionRole: 'public-task',
    memoryScene: 'reply',
    requestId: 'bili-whale-listen-task9988776655',
    content: [{ type: 'text', text: '评论回复' }],
  })

  const callsAfterCreates = readCalls()
  assert.ok(callsAfterCreates[0].rest.includes('--title=🐋 浏览'))
  assert.ok(callsAfterCreates[1].rest.includes('--title=🐋 私信'))
  assert.ok(callsAfterCreates[2].rest.includes('--title=🐋 回复 task99887766'))

  // Continue browse conversation
  await host.ctx.sessionController.prompt({
    sessionId: 'local-browse-1',
    sessionRole: 'browse-main',
    content: [{ type: 'text', text: '第二轮续话' }],
  })
  const callsAfterSend = readCalls()
  const sendCall = callsAfterSend[callsAfterSend.length - 1]
  assert.equal(sendCall.sub, 'send-message')
  assert.ok(!sendCall.rest.includes('--as-user'), 'send-message must NOT pass --as-user')
  assert.ok(!sendCall.rest.some((a) => a.startsWith('--model')), 'send-message must NOT pass --model')
  assert.equal(sendCall.rest[0], firstRes.conversationId)
  console.log('PASS 2: 首次建会话、持久化映射、续会话（无 --as-user / --model）全部通过')

  // 4. session/not-found recovery through real createSessionDelivery
  const delivery = createSessionDelivery({
    controller: host.ctx.sessionController,
    dshHome: whaleHome,
    cwd: workDir,
    sessionId: 'delivery-sess-1',
    sessionFile: 'verify-delivery-session.json',
    config: () => ({ sessionRotateDays: 0, personaOncePerSession: true, life: {} }),
    persona: () => '［身份］你是测试鲸鱼。',
    now: () => nowMs,
  })
  await delivery.send({ requestId: 'req-init', content: [{ type: 'text', text: '首次投递' }] })
  const savedDelivery1 = JSON.parse(fs.readFileSync(path.join(whaleHome, 'verify-delivery-session.json'), 'utf8'))
  const oldAgyId = JSON.parse(fs.readFileSync(mapPath, 'utf8')).sessions[savedDelivery1.id].conversationId

  // Mark old agy conversation as deleted on server
  fs.writeFileSync(deletedConvsFile, JSON.stringify([oldAgyId]), 'utf8')
  await delivery.send({ requestId: 'req-recover', content: [{ type: 'text', text: '断线重连后投递' }] })
  const savedDelivery2 = JSON.parse(fs.readFileSync(path.join(whaleHome, 'verify-delivery-session.json'), 'utf8'))
  assert.notEqual(savedDelivery2.id, savedDelivery1.id, 'session/not-found should rotate local sessionId')
  const mapAfterRecover = JSON.parse(fs.readFileSync(mapPath, 'utf8'))
  assert.equal(mapAfterRecover.sessions[savedDelivery1.id], undefined, 'stale mapping should be deleted')
  const newAgyId = mapAfterRecover.sessions[savedDelivery2.id].conversationId
  assert.ok(newAgyId && newAgyId !== oldAgyId, 'new agy conversation should be created')
  const callsAfterRecover = readCalls()
  const rebuildNewConv = callsAfterRecover[callsAfterRecover.length - 1]
  assert.equal(rebuildNewConv.sub, 'new-conversation')
  assert.match(rebuildNewConv.rest[rebuildNewConv.rest.length - 1], /你是测试鲸鱼/, 'rebuilt session must include persona')
  console.log('PASS 3: session/not-found 自动清理映射并由 session-delivery 重建投递人设')

  // 5. runState busy check + 90s idle cooldown semantics
  lsStateMap.set(firstRes.conversationId, {
    runState: 'RUN_STATE_RUNNING',
    updateTime: new Date(nowMs - 10_000).toISOString(),
  })
  await host.refreshSessionActivity('local-browse-1', { force: true })
  assert.equal(host.isSessionWorking('local-browse-1', 90_000), 'still-working')

  // IDLE 30s ago -> still-working
  lsStateMap.set(firstRes.conversationId, {
    runState: 'RUN_STATE_IDLE',
    updateTime: new Date(nowMs - 30_000).toISOString(),
  })
  await host.refreshSessionActivity('local-browse-1', { force: true })
  assert.equal(host.isSessionWorking('local-browse-1', 90_000), 'still-working')

  // IDLE 120s ago -> false
  lsStateMap.set(firstRes.conversationId, {
    runState: 'RUN_STATE_IDLE',
    updateTime: new Date(nowMs - 120_000).toISOString(),
  })
  await host.refreshSessionActivity('local-browse-1', { force: true })
  assert.equal(host.isSessionWorking('local-browse-1', 90_000), false)

  // HTTP 404 -> false
  lsStateMap.set(firstRes.conversationId, { missing: true })
  await host.refreshSessionActivity('local-browse-1', { force: true })
  assert.equal(host.isSessionWorking('local-browse-1', 90_000), false)
  console.log('PASS 4: GetConversation runState 与 90s 冷却/404 语义校验通过')

  // 6. webServer.register + callback async res.end() + lib/index.js integration + effect cleanup
  let asyncRouteDisposer = null
  asyncRouteDisposer = host.ctx.webServer.register({
    kind: 'exact',
    path: '/test/async-callback',
    handler: (req, res) => {
      setTimeout(() => {
        res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' })
        const url = new URL(req.url, 'http://localhost')
        res.end(JSON.stringify({ ok: true, asyncCallback: true, method: req.method, value: url.searchParams.get('value') }))
      }, 30)
    },
  })
  assert.equal(fakeApp.routes.get('/test/async-callback').has('GET'), false)
  const readPath = '/api/whale/read/test/async-callback'
  const asyncOut = await fakeApp.invoke('POST', readPath, { value: '中文 & 1' })
  assert.equal(asyncOut.status, 201)
  assert.deepEqual(JSON.parse(asyncOut.body), { ok: true, asyncCallback: true, method: 'GET', value: '中文 & 1' })
  asyncRouteDisposer()
  const afterDisposeOut = await fakeApp.invoke('POST', readPath, {})
  assert.equal(afterDisposeOut.status, 404)

  const pluginApp = makeFakeApp()
  const pluginHost = createAgyHost({
    app: pluginApp,
    agentApi,
    whaleHome,
    workDir,
    projectId: 'proj-verify-1',
  })
  plugin.apply(pluginHost.ctx)

  const statusResp = await pluginApp.invoke('POST', '/api/whale/read/dsh-bili/api/status', {})
  assert.equal(statusResp.status, 200)
  const statusJson = JSON.parse(statusResp.body)
  assert.equal(statusJson.ok, true)

  const settingsResp = await pluginApp.invoke('POST', '/dsh-bili/api/settings', {
    quota: { shareDaily: 2 },
  })
  assert.equal(settingsResp.status, 200)
  const settingsJson = JSON.parse(settingsResp.body)
  assert.equal(settingsJson.ok, true)
  assert.equal(settingsJson.config.quota.shareDaily, 2)

  // Callback-style route inside real lib/index.js (/dsh-bili/api/deps runs execNode callback)
  const depsResp = await pluginApp.invoke('POST', '/api/whale/read/dsh-bili/api/deps', {})
  assert.equal(depsResp.status, 200)
  const depsJson = JSON.parse(depsResp.body)
  assert.ok(Array.isArray(depsJson.items), 'callback-style /dsh-bili/api/deps must resolve after res.end()')

  pluginHost.dispose()
  const afterPluginDispose = await pluginApp.invoke('POST', '/api/whale/read/dsh-bili/api/status', {})
  assert.equal(afterPluginDispose.status, 404)
  console.log('PASS 5: webServer 异步回调路由、lib/index.js 全量挂载与 effect/dispose 清理通过')

  // 7. Scheduler integration: tick() skips with still-working when sessionController reports running
  const schedHome = path.join(tmpRoot, 'sched-home')
  fs.mkdirSync(schedHome, { recursive: true })
  fs.writeFileSync(
    path.join(schedHome, 'bili-whale.config.json'),
    fs.readFileSync(cfgFile, 'utf8'),
    'utf8',
  )
  const schedHost = createAgyHost({
    app: makeFakeApp(),
    agentApi,
    whaleHome: schedHome,
    workDir,
    projectId: 'proj-verify-1',
  })
  const createdForSched = await schedHost.ctx.sessionController.prompt({
    sessionId: 'sched-main',
    sessionRole: 'browse-main',
    content: [{ type: 'text', text: 'seed' }],
  })
  lsStateMap.set(createdForSched.conversationId, {
    runState: 'RUN_STATE_RUNNING',
    updateTime: new Date().toISOString(),
  })
  const sched = startScheduler(schedHost.ctx, {
    dshHome: schedHome,
    biliMjs: path.resolve('tools/bili.mjs'),
    cwd: workDir,
    sessionId: 'sched-main',
  })
  try {
    await sched.tick()
    const health = readSchedulerHealth(schedHome)
    assert.equal(health.lastReason, 'still-working', `expected still-working, got ${health.lastReason}`)
  } finally {
    sched.stop()
    schedHost.dispose()
  }
  console.log('PASS 6: startScheduler 集成 refreshSessionActivity / isSessionWorking 校验通过')

  host.dispose()
  console.log('AGY HOST VERIFY PASS: 6 groups; offline mock LS & fake agentapi')
} finally {
  await new Promise((resolve) => lsServer.close(() => resolve()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
