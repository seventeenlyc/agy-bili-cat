import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createAgyCli } from '../lib/agy-cli.js'
import { createAgyHost } from '../lib/agy-host.js'
import { lockScheduler } from '../lib/scheduler-health.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-cli-test-'))
const fake = path.join(root, 'fake-agy.mjs')
const trace = path.join(root, 'cli-inputs.jsonl')
fs.writeFileSync(fake, `
import {appendFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
const argv = process.argv.slice(2)
const expected = argv[argv.indexOf('--conversation') + 1]
const id = !argv.includes('--conversation') || expected === 'gone' ? 'new-id' : expected
const print = event => console.log(JSON.stringify(event))
print({ event: 'init', conversation_id: id })
for await (const line of createInterface({ input: process.stdin })) {
  const prompt = JSON.parse(line).message.content
  appendFileSync(process.env.CLI_TRACE, JSON.stringify({ argv, cwd: process.cwd(), prompt }) + '\\n')
  if (prompt === 'unconfirmed') process.exit(3)
  const step = fields => print({ event: 'step_update', step_update: { conversation_id: id, state: 'DONE', ...fields } })
  step({ step_type: 'user_input' })
  if (prompt === 'hold') await new Promise(resolve => setTimeout(resolve, 10000))
  step({ step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'bili-whale_bili', ToolName: 'bili' } } })
  print({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: 'test', ...(prompt === 'denied' ? { denied_actions: [{}] } : {}) } })
}
`)
const options = {
  workDir: root,
  defaultModel: 'test-model',
  env: { ...process.env, CLI_TRACE: trace },
  spawnProcess: (_, args, options) => spawn(process.execPath, [fake, ...args], options),
}
const cli = createAgyCli(options)

try {
  const content = '长提示，包含引号 "、换行\n' + '大'.repeat(35_000)
  const first = cli.turn({ prompt: content })
  assert.equal((await first.accepted).conversationId, 'new-id')
  assert.deepEqual(await first.done, { conversationId: 'new-id', response: 'test', whaleToolUsed: true })
  const call = JSON.parse(fs.readFileSync(trace, 'utf8').trim())
  assert.equal(call.prompt, content)
  assert.equal(call.cwd, fs.realpathSync(root))
  assert.equal(call.argv[call.argv.indexOf('--model') + 1], 'test-model')
  assert.deepEqual(JSON.parse(call.argv[call.argv.indexOf('--settings') + 1]), {
    permissions: { allow: ['mcp(bili-whale_bili/bili)'] },
  })
  assert.equal(call.argv.includes('--dangerously-skip-permissions'), false)

  const hold = cli.turn({ conversationId: 'new-id', prompt: 'hold', acceptTimeoutMs: 1500 })
  await hold.accepted
  await sleep(1500)
  assert.equal((await cli.getConversationState('new-id')).running, true)
  await assert.rejects(cli.sendMessage({ conversationId: 'new-id', message: 'busy' }), { code: 'WHALE_AGY_BUSY' })
  await cli.close()
  await assert.rejects(hold.done, { code: 'WHALE_AGY_ABORTED' })
  assert.equal((await cli.getConversationState('new-id')).running, false)

  await assert.rejects(cli.sendMessage({ conversationId: 'gone', message: 'private mailbox text' }), { code: 'session/not-found' })
  assert.doesNotMatch(fs.readFileSync(trace, 'utf8'), /private mailbox text/)
  const denied = cli.turn({ prompt: 'denied' })
  await denied.accepted
  await assert.rejects(denied.done, { code: 'WHALE_AGY_PERMISSION' })
  await assert.rejects(cli.newConversation({ prompt: 'unconfirmed' }), { code: 'DELIVERY_UNCONFIRMED' })
  console.log('PASS agy NDJSON input, scoped MCP grant, busy/cancel and safe resume mismatch')

  const cwd = path.join(root, 'session-work')
  let host = createAgyHost({ whaleHome: root, agentApi: cli, sessionsFile: 'whale-agy-cli-sessions.json' })
  await host.ctx.sessionController.create({ cwd, sessionId: 'whale-local' })
  await host.ctx.sessionController.prompt({ sessionId: 'whale-local', content: 'first prompt' })
  host.dispose()
  // Wait for the first subprocess to finish before exercising a new host instance.
  while ((await cli.getConversationState('new-id')).running) await sleep(10)
  const nextCli = createAgyCli(options)
  try {
    host = createAgyHost({ whaleHome: root, agentApi: nextCli, sessionsFile: 'whale-agy-cli-sessions.json' })
    await host.ctx.sessionController.prompt({ sessionId: 'whale-local', content: 'second prompt' })
    host.dispose()
    const last = JSON.parse(fs.readFileSync(trace, 'utf8').trim().split('\n').at(-1))
    assert.equal(last.cwd, cwd)
    assert.match(last.prompt, /second prompt/)
    assert.equal(last.argv[last.argv.indexOf('--conversation') + 1], 'new-id')
    assert.equal(fs.existsSync(path.join(root, 'whale-agy-sessions.json')), false)
  } finally { await nextCli.close() }

  const release = await lockScheduler(root)
  try { await assert.rejects(lockScheduler(root), /鲸鱼调度锁不可用/) }
  finally { await release() }
  await (await lockScheduler(root))()
  console.log('PASS persistent CLI-only session mapping, working directory and scheduler lock')
} finally {
  await cli.close()
  fs.rmSync(root, { recursive: true, force: true })
}
