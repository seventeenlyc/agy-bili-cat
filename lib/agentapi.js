import { execFile } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'

const NOT_FOUND_RE =
  /\bnot[_\s-]?found\b|conversation.*does not exist|no such conversation|unknown conversation|status\s*404|code\s*=\s*NotFound/i
const FLAG_ERROR_RE = /flag provided but not defined|unknown flag|usage of /i
const TIMEOUT_RE = /timed out|ETIMEDOUT/i
const EXISTING_CONV_OPS = new Set(['send-message', 'get-conversation', 'get-conversation-metadata'])

/** Extract a conversationId from agentapi CLI JSON or Connect-RPC responses. */
export function extractConversationId(parsed) {
  if (!parsed || typeof parsed !== 'object') return ''
  const candidates = [
    parsed.response?.newConversation?.conversationId,
    parsed.response?.new_conversation?.conversation_id,
    parsed.conversationId,
    parsed.conversation_id,
    parsed.id,
    parsed.conversation?.id,
    parsed.conversation?.conversationId,
    parsed.response?.conversationId,
    parsed.response?.conversation?.id,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return ''
}

/** Extract runState and updateTime from GetConversation / state payloads. */
export function extractRunState(data) {
  const state =
    data?.state ??
    data?.conversation?.state ??
    data?.response?.conversationMetadata ??
    data ??
    {}
  const rawState =
    typeof state?.runState === 'string' && state.runState
      ? state.runState
      : typeof state?.run_state === 'string' && state.run_state
        ? state.run_state
        : 'UNKNOWN'
  const updateTime =
    typeof state?.updateTime === 'string' && state.updateTime
      ? state.updateTime
      : typeof state?.update_time === 'string' && state.update_time
        ? state.update_time
        : null
  let updateTimeMs = null
  if (typeof state?.updateTime === 'number' && Number.isFinite(state.updateTime)) {
    updateTimeMs = state.updateTime
  } else if (updateTime) {
    const parsedMs = Date.parse(updateTime)
    if (Number.isFinite(parsedMs)) updateTimeMs = parsedMs
  }
  return {
    runState: rawState,
    running: rawState === 'RUN_STATE_RUNNING',
    updateTime,
    updateTimeMs,
  }
}

/** Normalize CLI / RPC failures into stable error codes for delivery & scheduler. */
export function normalizeAgentApiError(
  err,
  { stdout = '', stderr = '', parsed = null, op = '', conversationId = '', signal = null } = {},
) {
  const parsedError = typeof parsed?.error === 'string' ? parsed.error : ''
  const combined = [parsedError, stderr, stdout, err?.message].filter(Boolean).join('\n').trim()
  let code = 'AGENTAPI_FAILED'

  if (signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
    code = 'AGENTAPI_ABORTED'
  } else if (err?.code === 'ENOENT') {
    code = 'AGENTAPI_NOT_FOUND'
  } else if ((err?.killed && err?.signal) || TIMEOUT_RE.test(combined)) {
    code = 'AGENTAPI_TIMEOUT'
  } else if (EXISTING_CONV_OPS.has(op) && !FLAG_ERROR_RE.test(combined) && NOT_FOUND_RE.test(combined)) {
    code = 'session/not-found'
  }

  const message = parsedError || err?.message || combined || `agentapi ${op || 'call'} failed`
  return Object.assign(new Error(message), {
    code,
    op,
    conversationId,
    stdout: String(stdout ?? '').slice(0, 2000),
    stderr: String(stderr ?? '').slice(0, 2000),
    parsed,
  })
}

function parseJsonLoose(text) {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

/**
 * Create an async Antigravity agentapi & Language Server RPC client.
 */
export function createAgentApi(options = {}) {
  const baseEnv = options.env ?? process.env
  const agentApiExe = String(options.agentApiExe ?? baseEnv.ANTIGRAVITY_AGENTAPI_EXE ?? '').trim()
  const lsAddress = String(options.lsAddress ?? baseEnv.ANTIGRAVITY_LS_ADDRESS ?? '').trim()
  const csrfToken = String(options.csrfToken ?? baseEnv.ANTIGRAVITY_CSRF_TOKEN ?? '').trim()
  const defaultProjectId = String(options.projectId ?? baseEnv.ANTIGRAVITY_PROJECT_ID ?? '').trim()
  const defaultModel = String(options.defaultModel ?? baseEnv.WHALE_AGY_MODEL ?? '').trim()
  const defaultTimeoutMs = Number.isFinite(Number(options.defaultTimeoutMs))
    ? Number(options.defaultTimeoutMs)
    : 30_000
  const lsTimeoutMs = Number.isFinite(Number(options.lsTimeoutMs))
    ? Number(options.lsTimeoutMs)
    : 10_000
  const platform = options.platform ?? process.platform
  const execPath = options.execPath ?? process.execPath

  function resolveExecCommand(args) {
    if (!agentApiExe) {
      return { file: 'agentapi', execArgs: args }
    }
    if (/\.(?:mjs|js|cjs)$/i.test(agentApiExe)) {
      return { file: execPath, execArgs: [agentApiExe, 'agentapi', ...args] }
    }
    return { file: agentApiExe, execArgs: ['agentapi', ...args] }
  }

  function execAgentApi(args, { projectId, timeoutMs = defaultTimeoutMs, signal, op = '', conversationId = '' } = {}) {
    if (signal?.aborted) {
      return Promise.reject(
        normalizeAgentApiError(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }), {
          op,
          conversationId,
          signal,
        }),
      )
    }
    const { file, execArgs } = resolveExecCommand(args)
    const childEnv = { ...baseEnv }
    const effectiveProjectId = projectId !== undefined && projectId !== null ? String(projectId).trim() : defaultProjectId
    if (effectiveProjectId) childEnv.ANTIGRAVITY_PROJECT_ID = effectiveProjectId

    return new Promise((resolve, reject) => {
      execFile(
        file,
        execArgs,
        {
          env: childEnv,
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
          signal,
        },
        (err, stdout, stderr) => {
          const outStr = String(stdout ?? '')
          const errStr = String(stderr ?? '')
          const parsed = parseJsonLoose(outStr)
          const hasJsonError = typeof parsed?.error === 'string' && parsed.error.trim().length > 0
          if (err || hasJsonError) {
            reject(
              normalizeAgentApiError(err, {
                stdout: outStr,
                stderr: errStr,
                parsed,
                op,
                conversationId,
                signal,
              }),
            )
            return
          }
          resolve({ parsed: parsed ?? {}, stdout: outStr, stderr: errStr })
        },
      )
    })
  }

  function callLsJson(servicePath, body = {}, { timeoutMs = lsTimeoutMs, signal } = {}) {
    if (!lsAddress || !csrfToken) {
      return Promise.resolve({
        ok: false,
        status: 0,
        data: null,
        rawText: '',
        error: 'Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN',
      })
    }
    if (signal?.aborted) {
      return Promise.reject(
        normalizeAgentApiError(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }), {
          op: servicePath,
          signal,
        }),
      )
    }
    const base = new URL(lsAddress.startsWith('http://') || lsAddress.startsWith('https://') ? lsAddress : `http://${lsAddress}`)
    const payload = JSON.stringify(body ?? {})
    const transport = base.protocol === 'https:' ? https : http

    return new Promise((resolve, reject) => {
      let settled = false
      const cleanup = () => signal?.removeEventListener('abort', onAbort)
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        cleanup()
        fn(value)
      }

      const req = transport.request(
        {
          hostname: base.hostname,
          port: base.port,
          path: servicePath,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': csrfToken,
            'x-codeium-csrf-token': csrfToken,
            'Content-Length': Buffer.byteLength(payload),
          },
          timeout: timeoutMs,
          rejectUnauthorized: false,
        },
        (res) => {
          let text = ''
          res.on('data', (chunk) => {
            text += chunk
          })
          res.on('end', () => {
            const parsed = parseJsonLoose(text)
            const ok = res.statusCode >= 200 && res.statusCode < 300
            finish(resolve, {
              ok,
              status: res.statusCode ?? 0,
              data: parsed,
              rawText: parsed ? undefined : text.slice(0, 1000),
              error: ok ? null : (parsed?.message || parsed?.error || `HTTP ${res.statusCode}: ${text.slice(0, 400)}`),
            })
          })
        },
      )

      const onAbort = () => {
        const reason = signal?.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' })
        req.destroy(reason)
        finish(reject, normalizeAgentApiError(reason, { op: servicePath, signal }))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      req.on('timeout', () => {
        req.destroy(Object.assign(new Error(`LS timeout after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }))
      })
      req.on('error', (err) => {
        if (signal?.aborted) {
          finish(reject, normalizeAgentApiError(err, { op: servicePath, signal }))
          return
        }
        finish(resolve, {
          ok: false,
          status: 0,
          data: null,
          rawText: '',
          error: String(err?.message ?? err),
        })
      })
      req.end(payload)
    })
  }

  async function newConversation({ prompt, title, model, profile, projectId, timeoutMs, signal } = {}) {
    const text = String(prompt ?? '')
    const effectiveModel = model ?? defaultModel
    const effectiveProjectId = projectId !== undefined && projectId !== null ? String(projectId).trim() : defaultProjectId

    if (platform === 'win32' && text.length > 26_000 && lsAddress && csrfToken) {
      const rpcBody = {
        ...(title ? { title: String(title) } : {}),
        ...(effectiveModel ? { model: String(effectiveModel) } : {}),
        ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
        prompt: [{ text }],
      }
      const rpcRes = await callLsJson('/product.v1.ConversationService/CreateConversation', rpcBody, { timeoutMs, signal })
      if (!rpcRes.ok) {
        throw Object.assign(new Error(rpcRes.error || 'CreateConversation RPC failed'), {
          code: 'LS_RPC_ERROR',
          status: rpcRes.status,
        })
      }
      const conversationId = extractConversationId(rpcRes.data)
      if (!conversationId) {
        throw Object.assign(new Error('CreateConversation response missing conversationId'), {
          code: 'AGENTAPI_INVALID_RESPONSE',
          raw: rpcRes.data,
        })
      }
      return { conversationId, raw: rpcRes.data }
    }

    const args = ['new-conversation']
    if (effectiveModel) args.push(`--model=${effectiveModel}`)
    if (title) args.push(`--title=${title}`)
    if (profile) args.push(`--profile=${profile}`)
    args.push(text)

    const { parsed } = await execAgentApi(args, {
      projectId: effectiveProjectId,
      timeoutMs,
      signal,
      op: 'new-conversation',
    })
    const conversationId = extractConversationId(parsed)
    if (!conversationId) {
      throw Object.assign(new Error('new-conversation response missing conversationId'), {
        code: 'AGENTAPI_INVALID_RESPONSE',
        raw: parsed,
      })
    }
    return { conversationId, raw: parsed }
  }

  async function sendMessage({ conversationId, message, title, projectId, timeoutMs, signal } = {}) {
    const id = String(conversationId ?? '').trim()
    if (!id) throw Object.assign(new Error('sendMessage requires conversationId'), { code: 'AGENTAPI_INVALID_ARGUMENT' })
    const args = ['send-message']
    if (title) args.push(`--title=${title}`)
    args.push(id, String(message ?? ''))

    const { parsed } = await execAgentApi(args, {
      projectId,
      timeoutMs,
      signal,
      op: 'send-message',
      conversationId: id,
    })
    const recipientId = parsed?.response?.sendMessage?.recipientId || id
    return { recipientId, raw: parsed }
  }

  async function getConversationMetadata(conversationId, { projectId, timeoutMs, signal } = {}) {
    const id = String(conversationId ?? '').trim()
    if (!id) {
      throw Object.assign(new Error('getConversationMetadata requires conversationId'), {
        code: 'AGENTAPI_INVALID_ARGUMENT',
      })
    }
    const { parsed } = await execAgentApi(['get-conversation-metadata', id], {
      projectId,
      timeoutMs,
      signal,
      op: 'get-conversation-metadata',
      conversationId: id,
    })
    return parsed
  }

  async function getConversationState(conversationId, { timeoutMs = lsTimeoutMs, signal } = {}) {
    const id = String(conversationId ?? '').trim()
    if (!id) {
      throw Object.assign(new Error('getConversationState requires conversationId'), {
        code: 'AGENTAPI_INVALID_ARGUMENT',
      })
    }
    if (!lsAddress || !csrfToken) {
      return {
        exists: true,
        runState: 'UNKNOWN',
        running: false,
        updateTime: null,
        updateTimeMs: null,
        raw: null,
      }
    }
    const res = await callLsJson('/product.v1.ConversationService/GetConversation', { conversationId: id }, { timeoutMs, signal })
    if (res.ok) {
      return {
        exists: true,
        ...extractRunState(res.data),
        raw: res.data,
      }
    }
    const errText = [res.error, res.rawText, res.data?.message, res.data?.error].filter(Boolean).join(' ')
    if (res.status === 404 || NOT_FOUND_RE.test(errText)) {
      return {
        exists: false,
        runState: 'NOT_FOUND',
        running: false,
        updateTime: null,
        updateTimeMs: null,
        raw: res.data ?? res.rawText ?? null,
      }
    }
    throw Object.assign(new Error(res.error || 'GetConversation RPC failed'), {
      code: 'LS_RPC_ERROR',
      status: res.status,
      conversationId: id,
    })
  }

  return {
    execAgentApi,
    callLsJson,
    newConversation,
    sendMessage,
    getConversationMetadata,
    getConversationState,
  }
}
