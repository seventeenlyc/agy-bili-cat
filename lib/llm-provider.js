import fs from 'node:fs'
import { isIPv4 } from 'node:net'
import { configPath } from '../tools/lib/paths.mjs'
import { currentLlmCredential } from './llm-credentials.js'

const OPENAI_COMPATIBLE = 'openai-compatible'
const DEFAULTS = Object.freeze({ type: 'none', baseUrl: '', model: '', apiKeyEnv: '' })
const FINISH_REASONS = new Set(['stop', 'length', 'content_filter', 'tool_calls', 'function_call'])
const MAX_EVENT_SIZE = 256 * 1024

function parseBaseUrl(value) {
  try {
    const url = new URL(value)
    const loopback = url.hostname === 'localhost' || url.hostname === '[::1]'
      || (isIPv4(url.hostname) && url.hostname.startsWith('127.'))
    if (url.username || url.password || url.href.includes('?') || url.href.includes('#')) return null
    if (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) return url
  } catch {}
  return null
}

const validModel = model => typeof model === 'string' && model.length <= 256 && !/[\u0000-\u001f\u007f]/.test(model)
const validEnvName = name => typeof name === 'string' && (name === '' || /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(name))

/** The public shape is also used for hand-edited settings. Drop any extra fields. */
export function publicLlmSettings(value) {
  const { type, baseUrl, model, apiKeyEnv } = value ?? {}
  return {
    type: type === OPENAI_COMPATIBLE ? type : DEFAULTS.type,
    baseUrl: typeof baseUrl === 'string' && baseUrl.length <= 2048 && parseBaseUrl(baseUrl) ? baseUrl.trim() : '',
    model: validModel(model) ? model.trim() : '',
    apiKeyEnv: validEnvName(apiKeyEnv) ? apiKeyEnv : '',
  }
}

export function updateLlmSettings(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)
    || Object.keys(patch).some(key => !Object.hasOwn(DEFAULTS, key) || typeof patch[key] !== 'string')) {
    throw Error('模型设置只接受类型、API 地址、模型和 API Key 环境变量。')
  }
  const { type, baseUrl, model, apiKeyEnv } = { ...current, ...patch }
  if (type !== 'none' && type !== OPENAI_COMPATIBLE) throw Error('不支持此模型接口类型。')
  if (baseUrl.length > 2048 || (baseUrl.trim() && !parseBaseUrl(baseUrl.trim()))) {
    throw Error('模型 API 地址须使用 HTTPS 或本机 HTTP，且不能包含账号、密码、查询参数或片段。')
  }
  if (!validModel(model) || !validEnvName(apiKeyEnv.trim())) throw Error('模型名称或 API Key 环境变量名称无效。')
  if (type === OPENAI_COMPATIBLE && (!baseUrl.trim() || !model.trim())) throw Error('请填写模型 API 地址和模型名称。')
  return publicLlmSettings({ type, baseUrl, model, apiKeyEnv: apiKeyEnv.trim() })
}

function configuredModel() {
  const value = JSON.parse(fs.readFileSync(configPath, 'utf8'))?.llm
  const { type, baseUrl, model, apiKeyEnv } = publicLlmSettings(value)
  if (type !== OPENAI_COMPATIBLE || !baseUrl || !model || (value.apiKeyEnv !== undefined && !validEnvName(value.apiKeyEnv))) {
    return null
  }
  const endpoint = parseBaseUrl(baseUrl)
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/chat/completions'
  return { provider: type, model, endpoint, apiKey: currentLlmCredential(apiKeyEnv)?.apiKey }
}

class ProviderError extends Error {
  constructor(code, message) {
    super(message)
    this.code = 'WHALE_LLM_' + code
  }
}

function invalidStream() {
  return new ProviderError('PROTOCOL', '模型接口返回了无效的流式响应。')
}

/** Assemble SSE data fields across UTF-8, line and HTTP chunk boundaries. */
async function* eventData(body) {
  let pending = '', skipLf = false, fields = [], size = 0
  for await (let chunk of body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))) {
    if (skipLf && chunk.startsWith('\n')) chunk = chunk.slice(1)
    skipLf = chunk.endsWith('\r')
    pending += chunk.replace(/\r\n?/g, '\n')
    for (let newline = pending.indexOf('\n'); newline !== -1; newline = pending.indexOf('\n')) {
      const line = pending.slice(0, newline)
      pending = pending.slice(newline + 1)
      if (line.length > MAX_EVENT_SIZE) throw invalidStream()
      if (line === '') {
        if (fields.length) yield fields.join('\n')
        fields = []
        size = 0
      } else if (line === 'data' || line.startsWith('data:')) {
        const field = line.slice(5).replace(/^ /, '')
        size += field.length + 1
        if (size > MAX_EVENT_SIZE) throw invalidStream()
        fields.push(field)
      }
    }
    if (pending.length > MAX_EVENT_SIZE) throw invalidStream()
  }
}

async function* completionEvents(body) {
  for await (const data of eventData(body)) {
    if (data === '[DONE]') return
    let event
    try { event = JSON.parse(data) } catch { throw invalidStream() }
    if (event?.error || !Array.isArray(event?.choices)) throw invalidStream()
    const choice = event.choices.find(item => item?.index === 0)
    if (!choice) continue // Usage-only events have an empty choices array.

    const delta = choice.delta
    if (delta?.tool_calls?.length || delta?.function_call) {
      yield { type: 'tool-call' }
      return
    }
    if (typeof delta?.reasoning_content === 'string') yield { type: 'reasoning-delta', text: delta.reasoning_content }
    if (typeof delta?.content === 'string') yield { type: 'text-delta', text: delta.content }
    if (choice.finish_reason != null) {
      const kind = FINISH_REASONS.has(choice.finish_reason) ? choice.finish_reason : 'other'
      yield { type: 'finish', reason: { kind } }
      return
    }
  }
}

/** Adapts Chat Completions to the host stream protocol shared by all four workers. */
export function createLlmProvider() {
  return {
    agentDefaultModel: {
      currentSelection() {
        try {
          const selected = configuredModel()
          return selected ? { provider: selected.provider, model: selected.model } : null
        } catch { return null }
      },
    },
    llm: {
      async *stream({ provider, model, system, messages, maxTokens, signal }) {
        let selected
        try { selected = configuredModel() } catch {}
        if (!selected || selected.provider !== provider || selected.model !== model) {
          throw new ProviderError('UNAVAILABLE', '模型接口未配置或凭据不可用。')
        }

        const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
        if (selected.apiKey) headers.Authorization = 'Bearer ' + selected.apiKey
        const requestMessages = [
          { role: 'system', content: system },
          ...messages.map(({ role, content }) => ({ role, content: content.map(part => part.text).join('') })),
        ]

        let response
        try {
          response = await fetch(selected.endpoint, {
            method: 'POST', headers, redirect: 'manual', signal,
            body: JSON.stringify({ model, stream: true, max_tokens: maxTokens, messages: requestMessages }),
          })
        } catch {
          signal?.throwIfAborted()
          throw new ProviderError('NETWORK', '模型接口连接失败。')
        }

        try {
          if (response.status >= 300 && response.status < 400) {
            throw new ProviderError('REDIRECT', '模型接口返回了重定向，请检查 API 地址。')
          }
          if (!response.ok) throw new ProviderError('HTTP', '模型请求失败（HTTP ' + response.status + '）。')
          if (!response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
            throw invalidStream()
          }
          yield* completionEvents(response.body)
        } catch (error) {
          signal?.throwIfAborted()
          if (error instanceof ProviderError) throw error
          throw invalidStream()
        } finally {
          await response.body?.cancel().catch(() => {})
        }
      },
    },
  }
}
