import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'

const SESSIONS_FILE = 'whale-agy-sessions.json'
const DEFAULT_ROUTE_TIMEOUT_MS = 400_000
const REFRESH_THROTTLE_MS = 10_000
const STALE_ACTIVITY_MS = 15_000
const TOOL_GUIDE = [
  '［Antigravity 工具入口］使用插件技能 bili-whale。投递、人设和行为规范里的 CLI 示例通过 MCP 调用：服务器 bili-whale_bili，工具 bili，传入 {argv:["命令","参数"]}；省略 node 和脚本路径。',
  '例如 bili({argv:["behavior","read","tools"]})。草稿、决策和记忆请求等文件参数写成 "-"，另传字符串 input（JSON 文件传 JSON 文本）。',
  '对外动作核对 --dry 预览后，原样换成 --go；notify 和 reply-draft add 也用这两个阶段。发送结果未知先查回执。debrief 用于收集文字材料。看视频用 watch-video <BV>，再用 Antigravity 原生 read_file 读取返回的 MP4 画面和音轨。评论或私信配表情用 --pic sticker:<ID>。',
].join('\n')

/** Build a recognizable Antigravity conversation title for a whale session role. */
export function buildConversationTitle({ sessionRole, memoryScene, taskKind, requestId } = {}) {
  const shortRequestId = (raw) => {
    let s = String(raw ?? '').trim()
    if (s.startsWith('bili-whale-listen-')) s = s.slice('bili-whale-listen-'.length)
    else if (s.startsWith('bili-whale-')) s = s.slice('bili-whale-'.length)
    return s.slice(0, 12)
  }

  if (sessionRole === 'browse-main') return '🐱 浏览'
  if (sessionRole === 'private-main') return '🐱 私信'
  if (sessionRole === 'public-task') {
    const short = shortRequestId(requestId || taskKind)
    return short ? `🐱 回复 ${short}` : '🐱 回复'
  }

  const req = String(requestId ?? '')
  const scene = String(memoryScene ?? '')
  if (req.startsWith('bili-whale-dm-') || scene.startsWith('private-')) return '🐱 私信'
  if (req.startsWith('bili-whale-listen-') || scene === 'reply') {
    const short = shortRequestId(req)
    return short ? `🐱 回复 ${short}` : '🐱 回复'
  }
  if (req.startsWith('bili-whale-wake:') || req.startsWith('bili-whale-activity-')) return '🐱 浏览'
  return '🐱 小猫'
}

function promptContentToText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return String(content ?? '')
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part.text === 'string') return part.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function readSessionsFile(filePath, log) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (!raw || raw.schema !== 1 || !raw.sessions || typeof raw.sessions !== 'object' || Array.isArray(raw.sessions)) {
      throw new Error('invalid whale-agy-sessions schema')
    }
    return { ...raw.sessions }
  } catch (err) {
    if (err?.code === 'ENOENT') return {}
    log(`[bili-whale] 读取会话映射失败，使用空映射：${err?.message ?? err}`)
    return {}
  }
}

function writeSessionsFile(filePath, sessions) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ schema: 1, sessions }, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, filePath)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

/**
 * Create a DSH-compatible pseudo-ctx adapter backed by Antigravity SidecarApp & agentapi.
 */
export function createAgyHost(options = {}) {
  const {
    app = null,
    agentApi,
    whaleHome,
    workDir = path.join(whaleHome, 'whale-work'),
    projectId = process.env.ANTIGRAVITY_PROJECT_ID || '',
    llm = null,
    agentDefaultModel = null,
    sessionsFile = SESSIONS_FILE,
    routeTimeoutMs = DEFAULT_ROUTE_TIMEOUT_MS,
    now = Date.now,
    log = () => {},
  } = options

  if (!agentApi) throw new Error('createAgyHost requires agentApi')
  if (!whaleHome) throw new Error('createAgyHost requires whaleHome')

  const sessionsPath = path.join(whaleHome, sessionsFile)
  const sessions = readSessionsFile(sessionsPath, log)
  const pendingLocalSessions = new Map()
  const activityCache = new Map()
  const inFlight = new Map()
  const cleanups = []
  let disposed = false

  function persistSessions() {
    writeSessionsFile(sessionsPath, sessions)
  }

  async function refreshSessionActivity(localSessionId, { force = false, timeoutMs = 4000 } = {}) {
    if (disposed || !localSessionId) return null
    const mapped = sessions[localSessionId]
    if (!mapped?.conversationId) return null

    const prev = activityCache.get(localSessionId)
    const t = now()
    if (!force && prev && t - prev.checkedAt < REFRESH_THROTTLE_MS) {
      return prev
    }
    if (inFlight.has(localSessionId)) {
      return inFlight.get(localSessionId)
    }

    const convId = mapped.conversationId
    const job = (async () => {
      try {
        const res = await agentApi.getConversationState(convId, { timeoutMs })
        const currentMapped = sessions[localSessionId]
        if (!currentMapped || currentMapped.conversationId !== convId) {
          return null
        }
        const checkedAt = now()
        const old = activityCache.get(localSessionId)
        let next
        if (!res.exists) {
          next = {
            conversationId: convId,
            runState: 'NOT_FOUND',
            running: false,
            lastActiveAt: 0,
            updateTimeMs: null,
            checkedAt,
          }
        } else if (res.running) {
          next = {
            conversationId: convId,
            runState: res.runState,
            running: true,
            lastActiveAt: checkedAt,
            updateTimeMs: res.updateTimeMs ?? checkedAt,
            checkedAt,
          }
        } else {
          next = {
            conversationId: convId,
            runState: res.runState,
            running: false,
            lastActiveAt: res.updateTimeMs ?? old?.lastActiveAt ?? 0,
            updateTimeMs: res.updateTimeMs ?? old?.updateTimeMs ?? null,
            checkedAt,
          }
        }
        activityCache.set(localSessionId, next)
        return next
      } catch (err) {
        const currentMapped = sessions[localSessionId]
        if (!currentMapped || currentMapped.conversationId !== convId) {
          return null
        }
        const checkedAt = now()
        const old = activityCache.get(localSessionId)
        const fallback = old
          ? { ...old, checkedAt }
          : {
              conversationId: convId,
              runState: 'UNKNOWN',
              running: false,
              lastActiveAt: currentMapped.lastPromptAt ?? 0,
              updateTimeMs: null,
              checkedAt,
            }
        activityCache.set(localSessionId, fallback)
        log(`[bili-whale] 查询会话状态失败（${convId}）：${err?.message ?? err}`)
        return fallback
      } finally {
        inFlight.delete(localSessionId)
      }
    })()

    inFlight.set(localSessionId, job)
    return job
  }

  function isSessionWorking(localSessionId, idleMs = 90_000) {
    if (!localSessionId) return false
    const mapped = sessions[localSessionId]
    if (!mapped?.conversationId) return false

    const t = now()
    const cached = activityCache.get(localSessionId)
    if (!cached || t - cached.checkedAt >= STALE_ACTIVITY_MS) {
      void refreshSessionActivity(localSessionId).catch(() => {})
    }

    if (!cached) {
      return mapped.lastPromptAt && t - mapped.lastPromptAt < idleMs ? 'still-working' : false
    }
    if (cached.runState === 'NOT_FOUND') return false
    if (cached.running === true) return 'still-working'
    if (cached.lastActiveAt && t - cached.lastActiveAt < idleMs) return 'still-working'
    return false
  }

  const sessionController = {
    async create({ sessionId, cwd, sessionRole } = {}) {
      const localId = String(sessionId ?? '').trim() || crypto.randomUUID()
      const resolvedCwd = String(cwd || workDir)
      fs.mkdirSync(resolvedCwd, { recursive: true })
      pendingLocalSessions.set(localId, {
        cwd: resolvedCwd,
        sessionRole: sessionRole ?? null,
      })
      return { sessionId: localId }
    },

    async prompt(request = {}, signal) {
      const localId = String(request.sessionId ?? '').trim()
      if (!localId) {
        throw Object.assign(new Error('prompt requires sessionId'), { code: 'INVALID_SESSION_ID' })
      }
      const content = promptContentToText(request.content)
      const text = content ? TOOL_GUIDE + '\n' + content : content
      const pending = pendingLocalSessions.get(localId)
      const existing = sessions[localId]

      if (!existing?.conversationId) {
        const sessionRole = request.sessionRole ?? pending?.sessionRole ?? null
        const title = buildConversationTitle({
          sessionRole,
          memoryScene: request.memoryScene,
          taskKind: request.taskKind,
          requestId: request.requestId,
        })
        const created = await agentApi.newConversation({
          prompt: text,
          title,
          model: request.model,
          cwd: pending?.cwd ?? workDir,
          projectId: request.projectId ?? projectId,
          signal,
        })
        const t = now()
        sessions[localId] = {
          conversationId: created.conversationId,
          title,
          sessionRole,
          cwd: pending?.cwd ?? workDir,
          createdAt: t,
          lastPromptAt: t,
        }
        persistSessions()
        pendingLocalSessions.delete(localId)
        activityCache.set(localId, {
          conversationId: created.conversationId,
          runState: 'RUN_STATE_RUNNING',
          running: true,
          lastActiveAt: t,
          updateTimeMs: t,
          checkedAt: t,
        })
        return { sessionId: localId, conversationId: created.conversationId }
      }

      try {
        await agentApi.sendMessage({
          conversationId: existing.conversationId,
          message: text,
          model: request.model,
          cwd: existing.cwd ?? workDir,
          projectId: request.projectId ?? projectId,
          signal,
        })
      } catch (err) {
        if (err?.code === 'session/not-found') {
          delete sessions[localId]
          activityCache.delete(localId)
          persistSessions()
        }
        throw err
      }

      const t = now()
      sessions[localId] = {
        ...existing,
        lastPromptAt: t,
      }
      persistSessions()
      activityCache.set(localId, {
        conversationId: existing.conversationId,
        runState: 'RUN_STATE_RUNNING',
        running: true,
        lastActiveAt: t,
        updateTimeMs: t,
        checkedAt: t,
      })
      return { sessionId: localId, conversationId: existing.conversationId }
    },

    refreshSessionActivity,
    isSessionWorking,
  }

  const connection = {
    isTrusted: () => true,
    requestRejection: () => null,
  }

  const webServer = {
    register({ path: pathname, handler } = {}) {
      let routeDisposed = false
      const makeAdapter = (method) => async (data = {}) => {
        if (routeDisposed || disposed) {
          return {
            status: 404,
            contentType: 'application/json; charset=utf-8',
            headers: {},
            body: JSON.stringify({ ok: false, error: 'Not found' }),
          }
        }

        let reqUrl = pathname
        let bodyChunks = []
        if (method === 'GET') {
          const entries = Object.entries(data ?? {}).filter(([, v]) => v !== undefined && v !== null)
          if (entries.length) {
            const qs = new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()
            if (qs) reqUrl = `${pathname}?${qs}`
          }
        } else {
          bodyChunks = [Buffer.from(JSON.stringify(data ?? {}), 'utf8')]
        }

        const fakeReq = Readable.from(bodyChunks)
        fakeReq.method = method
        fakeReq.url = reqUrl
        fakeReq.headers = {
          host: '127.0.0.1',
          'content-type': 'application/json',
        }

        let statusCode = 200
        const headerBag = {}
        const chunks = []
        let ended = false
        let timer = null

        let resolveEnd
        const endedPromise = new Promise((resolve) => {
          resolveEnd = resolve
        })

        const finishResponse = () => {
          if (ended) return
          ended = true
          if (timer) clearTimeout(timer)
          let contentType = 'application/json; charset=utf-8'
          const extraHeaders = {}
          for (const [k, v] of Object.entries(headerBag)) {
            if (k.toLowerCase() === 'content-type') contentType = String(v)
            else extraHeaders[k] = v
          }
          resolveEnd({
            status: statusCode,
            contentType,
            headers: extraHeaders,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        }

        const fakeRes = {
          get statusCode() {
            return statusCode
          },
          set statusCode(code) {
            statusCode = Number(code) || 200
          },
          writeHead(code, hdrs = {}) {
            statusCode = Number(code) || 200
            if (hdrs && typeof hdrs === 'object') {
              Object.assign(headerBag, hdrs)
            }
            return fakeRes
          },
          setHeader(k, v) {
            headerBag[k] = v
          },
          getHeader(k) {
            return headerBag[k]
          },
          write(chunk) {
            if (ended || chunk === undefined || chunk === null) return true
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
            return true
          },
          end(chunk) {
            if (ended) return fakeRes
            if (chunk !== undefined && chunk !== null) {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
            }
            finishResponse()
            return fakeRes
          },
        }

        timer = setTimeout(() => {
          if (!ended) {
            statusCode = 504
            headerBag['Content-Type'] = 'application/json; charset=utf-8'
            chunks.length = 0
            chunks.push(Buffer.from(JSON.stringify({ ok: false, error: 'Route handler timeout' }), 'utf8'))
            finishResponse()
          }
        }, routeTimeoutMs)
        if (timer.unref) timer.unref()

        Promise.resolve()
          .then(() => handler(fakeReq, fakeRes))
          .catch((err) => {
            if (!ended) {
              fakeRes.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
              fakeRes.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }))
            }
          })

        return endedPromise
      }

      if (app && typeof app.api === 'function') {
        // The Sidecar SDK bypasses its token check for every HTTP GET.
        app.api('/api/whale/read' + pathname, makeAdapter('GET'), 'POST')
        app.api(pathname, makeAdapter('POST'), 'POST')
      }

      return () => {
        routeDisposed = true
      }
    },
  }

  const ctx = {
    sessionController,
    webServer,
    connection,
    llm,
    agentDefaultModel,
    get(key) {
      return Object.prototype.hasOwnProperty.call(ctx, key) ? ctx[key] : null
    },
    effect(fn) {
      if (typeof fn !== 'function') return () => {}
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
  }

  function listSessions() {
    return Object.entries(sessions).map(([localSessionId, info]) => {
      const cached = activityCache.get(localSessionId) ?? null
      return {
        localSessionId,
        ...info,
        runState: cached?.runState ?? null,
        running: cached?.running ?? null,
        lastActiveAt: cached?.lastActiveAt ?? null,
        checkedAt: cached?.checkedAt ?? null,
      }
    })
  }

  function getSessionMap() {
    return JSON.parse(JSON.stringify(sessions))
  }

  function dispose() {
    if (disposed) return
    disposed = true
    while (cleanups.length) {
      const fn = cleanups.pop()
      try {
        fn()
      } catch (err) {
        log(`[bili-whale] 清理钩子执行失败：${err?.message ?? err}`)
      }
    }
  }

  return {
    ctx,
    dispose,
    listSessions,
    getSessionMap,
    refreshSessionActivity,
    isSessionWorking,
  }
}
