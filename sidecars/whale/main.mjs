import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WHALE_HOME } from '../../tools/lib/paths.mjs'
import { createAgentApi } from '../../lib/agentapi.js'
import { createAgyHost } from '../../lib/agy-host.js'
import { createLlmProvider } from '../../lib/llm-provider.js'
import plugin from '../../lib/index.js'
import { lockScheduler, readSchedulerHealth } from '../../lib/scheduler-health.js'
import { isPending } from '../../tools/lib/night-plan.mjs'
import { config } from '../../tools/lib/config.mjs'
import { startAgyMailbox } from '../../lib/agy-mailbox.js'

const { SidecarApp, Response } = await import('sidecar_sdk')

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = realpathSync(resolve(HERE, '..', '..'))
const WORK_DIR = join(WHALE_HOME, 'whale-work')

process.env.WHALE_HOME = WHALE_HOME

if (process.argv.includes('--smoke-check')) {
  console.log(
    JSON.stringify({
      ok: true,
      sdkLoaded: typeof SidecarApp === 'function' && typeof Response === 'function',
      pluginLoaded: typeof plugin?.apply === 'function',
      hostLoaded: typeof createAgyHost === 'function',
      agentApiLoaded: typeof createAgentApi === 'function',
      pluginRoot: PLUGIN_ROOT,
      whaleHome: WHALE_HOME,
      workDir: WORK_DIR,
    }),
  )
  process.exit(0)
}

if (!process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN) {
  throw new Error('Antigravity did not supply the Whale sidecar UI token')
}

mkdirSync(WORK_DIR, { recursive: true })

const app = new SidecarApp()
const agentApi = createAgentApi({
  projectId: process.env.ANTIGRAVITY_PROJECT_ID || '',
})
const host = createAgyHost({
  ...createLlmProvider(),
  app,
  agentApi,
  whaleHome: WHALE_HOME,
  workDir: WORK_DIR,
  projectId: process.env.ANTIGRAVITY_PROJECT_ID || '',
  log: (msg) => {
    try {
      console.log(msg)
    } catch {}
  },
})

const releaseScheduler = await lockScheduler(WHALE_HOME)
plugin.apply(host.ctx)

let closeMailbox
try {
  closeMailbox = await startAgyMailbox({ agentApi, readSettings: () => config({ fresh: true }).notify })
} catch (error) {
  console.warn('[bili-whale] 小猫信箱服务无法启动：' + (error.code ?? error.name))
}

const javascript = 'application/javascript; charset=utf-8'
for (const [url, file, contentType] of [
  ['/', join(HERE, 'index.html'), 'text/html; charset=utf-8'],
  ['/whale.css', join(HERE, 'styles.css'), 'text/css; charset=utf-8'],
  ['/whale-client.js', join(PLUGIN_ROOT, 'lib', 'client.js'), javascript],
  ['/react.js', join(PLUGIN_ROOT, 'vendor', 'react', 'react.production.min.js'), javascript],
  ['/react-dom.js', join(PLUGIN_ROOT, 'vendor', 'react', 'react-dom.production.min.js'), javascript],
]) {
  const content = readFileSync(file)
  app.page(url, () => new Response(content, { contentType }))
}

function pendingWake() {
  try {
    const plan = JSON.parse(readFileSync(join(WHALE_HOME, 'whale-night.json'), 'utf8'))
    if (isPending(plan)) return { atMs: plan.atMs, action: plan.action }
    return null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    return { error: '无法读取生物钟计划，请查看运行诊断' }
  }
}

app.api('/api/whale/host', () => {
  const diagnostic = readSchedulerHealth(WHALE_HOME)
  const scheduler = diagnostic?.pid === process.pid
    ? { status: diagnostic.status, lastTickAt: diagnostic.lastTickAt, lastReason: diagnostic.lastReason }
    : null
  const sessions = host.listSessions()
    .filter(session => session.conversationId && session.runState !== 'NOT_FOUND')
    .sort((a, b) => (b.lastPromptAt ?? 0) - (a.lastPromptAt ?? 0))
    .map(({ localSessionId, conversationId, title }) => ({ localSessionId, conversationId, title }))
  return { ok: true, scheduler, nextWake: pendingWake(), sessions }
}, 'POST')

let shuttingDown = false
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (shuttingDown) return
    shuttingDown = true
    try {
      host.dispose()
    } catch {}
    void Promise.allSettled([app.close(), closeMailbox?.()]).finally(async () => {
      await releaseScheduler()
      process.exit(0)
    })
  })
}

await app.run()
