#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { QrAuth } from '../lib/auth.js'
import { createAgyCli } from '../lib/agy-cli.js'
import { createAgyHost } from '../lib/agy-host.js'
import { startAgyMailbox } from '../lib/agy-mailbox.js'
import { createLoginSaver, startWhaleScheduler } from '../lib/index.js'
import { createLlmProvider } from '../lib/llm-provider.js'
import { lockScheduler, readSchedulerHealth } from '../lib/scheduler-health.js'
import { config } from './lib/config.mjs'
import { configPath, WHALE_HOME } from './lib/paths.mjs'
import qrcode from '../vendor/qrcode/qrcode.mjs'

const workDir = path.resolve(WHALE_HOME, 'whale-work')
const executable = process.env.WHALE_AGY_BIN || 'agy'
const log = msg => console.error(msg)

function renderTerminalQr(url) {
  const qr = qrcode(0, 'M')
  qr.addData(url, 'Byte')
  qr.make()
  const count = qr.getModuleCount()
  const margin = 4
  const width = count + 2 * margin
  if (process.stdout.columns && process.stdout.columns < width) {
    throw Error(`终端至少需要 ${width} 列，扩大窗口后重新扫码。`)
  }
  const dark = (row, col) => row >= 0 && row < count && col >= 0 && col < count && qr.isDark(row, col)
  let output = ''
  for (let row = -margin; row < count + margin; row += 2) {
    let previous = ''
    for (let col = -margin; col < count + margin; col++) {
      const colors = `\x1b[${dark(row, col) ? 30 : 97};${dark(row + 1, col) ? 40 : 107}m`
      if (colors !== previous) output += colors
      previous = colors
      output += '▀'
    }
    output += '\x1b[0m\n'
  }
  process.stdout.write(output)
}

async function login() {
  if (!process.stdout.isTTY) throw Error('请在支持颜色的交互终端中运行 login。通过 SSH 时可分配 TTY。')
  const qr = new QrAuth({ render: renderTerminalQr, save: createLoginSaver() })
  const signal = new AbortController()
  const cancel = () => { qr.dispose(); signal.abort() }
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    let state = await qr.start()
    console.log('请用 B 站手机 App 扫码并确认登录。')
    while (state.status === 'waiting' || state.status === 'scanned') {
      await sleep(2000, null, { signal: signal.signal })
      const previous = state.status
      state = await qr.poll(state.id)
      if (state.status === 'scanned' && previous !== 'scanned') console.log('已扫码，请在手机上确认。')
    }
    if (state.status !== 'success') throw Error(state.error || '二维码已过期或取消，请重新运行 login。')
    console.log(`已登录 B 站，小猫 UID ${state.account.mid}。`)
    if (state.account.warn) log(state.account.warn)
  } finally {
    qr.dispose()
    process.removeListener('SIGINT', cancel)
    process.removeListener('SIGTERM', cancel)
  }
}

function createCli() {
  fs.mkdirSync(workDir, { recursive: true })
  return createAgyCli({ workDir, executable, log })
}

async function check() {
  const cli = createCli()
  const abort = () => { void cli.close() }
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  try {
    const { done } = cli.turn({
      prompt: 'Call the bili tool on the bili-whale_bili MCP server with only argv ["behavior","list"]. Use no other tools. Reply OK after the call.',
      timeoutMs: 90_000,
    })
    const result = await done
    if (!result.whaleToolUsed) throw Error('没有观察到成功的小猫 MCP 调用，请检查插件是否安装启用和 CLI 权限。')
    console.log(JSON.stringify({ ok: true, conversationId: result.conversationId, tool: 'bili-whale_bili/bili' }))
  } finally {
    await cli.close()
    process.removeListener('SIGINT', abort)
    process.removeListener('SIGTERM', abort)
  }
}

function status() {
  const health = readSchedulerHealth(WHALE_HOME)
  if (health?.error) throw Error(health.error)
  let running = false
  if (Number.isInteger(health?.pid) && health.pid > 0 && health.status !== 'stopped') {
    try { process.kill(health.pid, 0); running = true }
    catch (error) { if (error.code === 'EPERM') running = true }
  }
  console.log(JSON.stringify({
    running, whaleHome: WHALE_HOME, configPath,
    pid: running ? health.pid : null, status: running ? health.status : 'stopped',
    lastTickAt: health?.lastTickAt || null, lastReason: health?.lastReason ?? null,
  }, null, 2))
}

async function run() {
  try { execFileSync(executable, ['--version'], { stdio: 'ignore', timeout: 10000, windowsHide: true }) }
  catch { throw Error('无法运行 agy --version，请检查 PATH 或 WHALE_AGY_BIN。') }

  const release = await lockScheduler(WHALE_HOME)
  const stopped = Promise.withResolvers()
  const stop = () => stopped.resolve()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  let cli, host, scheduler, closeMailbox
  try {
    cli = createCli()
    host = createAgyHost({
      ...createLlmProvider(),
      agentApi: cli,
      whaleHome: WHALE_HOME,
      workDir,
      sessionsFile: 'whale-agy-cli-sessions.json',
      log,
    })
    scheduler = startWhaleScheduler(host.ctx, { log, dedicatedWorkDir: true })
    closeMailbox = await startAgyMailbox({ agentApi: cli, readSettings: () => config({ fresh: true }).notify })
    log(`[bili-whale] agy CLI 调度已启动，PID ${process.pid}，数据目录 ${WHALE_HOME}`)
    await stopped.promise
  } finally {
    scheduler?.stop()
    host?.dispose()
    await Promise.allSettled([cli?.close(), closeMailbox?.()])
    await release()
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
}

const [command, ...extra] = process.argv.slice(2)
const commands = { check, login, run, status }
try {
  if (extra.length || !Object.hasOwn(commands, command)) {
    console.log('用法：node tools/whale-host.mjs <login | check | run | status>')
    if (extra.length || command && command !== '--help' && command !== '-h') process.exitCode = 2
  } else {
    await commands[command]()
  }
} catch (error) {
  log('[bili-whale] ' + error.message)
  process.exitCode = error.name === 'AbortError' ? 130 : 1
}
