import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const root = await mkdtemp(path.join(tmpdir(), 'whale-p6-'))
const legacy = path.join(root, '.dsh')
const data = path.join(root, '.bili-whale')
const configFile = path.join(data, 'bili-whale.config.json')
const cli = fileURLToPath(new URL('../tools/bili.mjs', import.meta.url))
const exec = promisify(execFile)
const env = { ...process.env, HOME: root, USERPROFILE: root, WHALE_HOME: data, BILI_WHALE_CONFIG: configFile }
const command = (...args) => exec(process.execPath, [cli, ...args], { env, timeout: 30_000, windowsHide: true })
const names = {
  'bili-whale.config.json': JSON.stringify({ persona: { name: '旧版' } }),
  'whale-listen.json': JSON.stringify({ since: 100 }),
  'whale-life/account/checkpoint.json': JSON.stringify({ revision: 1 }),
}

try {
  for (const [name, value] of Object.entries(names)) {
    const file = path.join(legacy, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, value)
  }
  await writeFile(path.join(legacy, 'whale-session.json'), '{"id":"old-host"}')
  await command('life', 'import-dsh', '--dry')
  await assert.rejects(readFile(configFile), { code: 'ENOENT' })
  await command('life', 'import-dsh')
  for (const [name, value] of Object.entries(names)) {
    assert.equal(await readFile(path.join(data, name), 'utf8'), value)
    assert.equal(await readFile(path.join(legacy, name), 'utf8'), value)
  }
  await assert.rejects(readFile(path.join(data, 'whale-session.json')), { code: 'ENOENT' })
  const updatedState = path.join(data, 'whale-life/account/checkpoint.json')
  await writeFile(configFile, '{"notify":{"type":"agy","conversationId":"30087960-d7ff-4ef9-a2c1-02f599e0022e"}}')
  await writeFile(updatedState, '{"revision":2}')
  await command('life', 'import-dsh')
  assert.equal(JSON.parse(await readFile(configFile)).notify.type, 'agy')
  assert.equal(JSON.parse(await readFile(updatedState)).revision, 2)
  console.log('PASS import-dsh copies legacy config, life and cursor; repeat preserves new state')

  const preview = await command('notify', '小猫测试通知', '--title', '验收', '--dry')
  assert.match(preview.stdout, /小猫信箱/)
  assert.match(preview.stdout, /验收/)
  console.log('PASS agy mailbox dry run works without host or configured credentials')

  await assert.rejects(command('notify', '离线收件'), /未就绪/)
  Object.assign(process.env, { HOME: root, USERPROFILE: root, WHALE_HOME: data, BILI_WHALE_CONFIG: configFile })
  const { startAgyMailbox } = await import('../lib/agy-mailbox.js')
  const { createAgentApi } = await import('../lib/agentapi.js')
  const fake = path.join(root, 'fake-agentapi.mjs')
  const receipt = path.join(root, 'agentapi-request.json')
  await writeFile(fake, `
    import { writeFileSync } from 'node:fs'
    const args = process.argv.slice(2)
    if (args[1] !== 'send-message') process.exit(2)
    writeFileSync(process.env.WHALE_TEST_RECEIPT, JSON.stringify(args))
    console.log(JSON.stringify({ response: { sendMessage: { recipientId: args[2] } } }))
  `)
  const close = await startAgyMailbox({
    agentApi: createAgentApi({ agentApiExe: fake, env: { ...env, WHALE_TEST_RECEIPT: receipt } }),
    readSettings: () => JSON.parse(readFileSync(configFile, 'utf8')).notify,
  })
  try {
    const reference = path.join(data, 'whale-agy-mailbox.credentials.json')
    const { port } = JSON.parse(await readFile(reference, 'utf8'))
    const unauthorized = await fetch('http://127.0.0.1:' + port + '/', { method: 'POST', body: '{}' })
    assert.equal(unauthorized.status, 401)
    await assert.rejects(readFile(receipt), { code: 'ENOENT' })
    assert.match((await command('notify', '离线收件', '--title', '验收')).stdout, /已送达/)
    const request = JSON.parse(await readFile(receipt, 'utf8'))
    assert.deepEqual(request.slice(0, 3), ['agentapi', 'send-message', '30087960-d7ff-4ef9-a2c1-02f599e0022e'])
    assert.deepEqual(JSON.parse(request[3].split('\n').at(-1)), { title: '验收', text: '离线收件' })
    console.log('PASS agy mailbox authenticates loopback and sends via real agentapi adapter')
  } finally { await close() }
} finally {
  await rm(root, { recursive: true, force: true })
}
