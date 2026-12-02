import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WHALE_HOME } from '../../tools/lib/paths.mjs'
import { createAgentApi } from '../../lib/agentapi.js'
import { createAgyHost } from '../../lib/agy-host.js'
import { createLlmProvider } from '../../lib/llm-provider.js'
import plugin from '../../lib/index.js'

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

plugin.apply(host.ctx)

app.page('/', () => {
  return new Response(readFileSync(join(HERE, 'index.html'), 'utf8'), {
    contentType: 'text/html; charset=utf-8',
  })
})

app.api(
  '/api/whale/host',
  () => ({
    ok: true,
    whaleHome: WHALE_HOME,
    workDir: WORK_DIR,
    pluginRoot: PLUGIN_ROOT,
    projectId: process.env.ANTIGRAVITY_PROJECT_ID || '',
    sessions: host.listSessions(),
  }),
  'GET',
)

let shuttingDown = false
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (shuttingDown) return
    shuttingDown = true
    try {
      host.dispose()
    } catch {}
    void Promise.resolve(app.close()).finally(() => process.exit(0))
  })
}

await app.run()
