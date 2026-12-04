import fs from 'node:fs'
import { isIPv4 } from 'node:net'
import { configPath, whalePath } from '../tools/lib/paths.mjs'
import { createAgyCli } from './agy-cli.js'
import { currentLlmCredential } from './llm-credentials.js'

const OPENAI_COMPATIBLE = 'openai-compatible'
const ANTIGRAVITY = 'antigravity'
const NATIVE_BASE_URLS = {
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
}
const DEFAULTS = Object.freeze({ type: 'none', baseUrl: '', model: '', apiKeyEnv: '' })
const FINISH_REASONS = new Set(['stop', 'length', 'content_filter', 'tool_calls', 'function_call'])
const MAX_EVENT_SIZE = 256 * 1024
const supported = type => typeof type === 'string' &&
  (type === ANTIGRAVITY || type === OPENAI_COMPATIBLE || Object.hasOwn(NATIVE_BASE_URLS, type))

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
const geminiModel = model => model.replace(/^models\//, '')
const validGeminiModel = model => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(geminiModel(model))

/** The public shape is also used for hand-edited settings. Drop any extra fields. */
export function publicLlmSettings(value) {
  const { type, baseUrl, model, apiKeyEnv } = value ?? {}
  if (type === ANTIGRAVITY) {
    return { ...DEFAULTS, type, model: validModel(model) ? model.trim() : '' }
  }
  return {
    type: supported(type) ? type : DEFAULTS.type,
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
  const previous = Object.hasOwn(patch, 'type') && patch.type !== current.type ? DEFAULTS : current
  const { type, baseUrl, model, apiKeyEnv } = { ...previous, ...patch }
  if (type !== 'none' && !supported(type)) throw Error('不支持此模型接口类型。')
  if (type === ANTIGRAVITY) {
    if (!validModel(model)) throw Error('模型名称无效。')
    return publicLlmSettings({ type, model })
  }
  if (baseUrl.length > 2048 || (baseUrl.trim() && !parseBaseUrl(baseUrl.trim()))) {
    throw Error('模型 API 地址须使用 HTTPS 或本机 HTTP，且不能包含账号、密码、查询参数或片段。')
  }
  if (!validModel(model) || !validEnvName(apiKeyEnv.trim())) throw Error('模型名称或 API Key 环境变量名称无效。')
  if (supported(type) && !model.trim()) throw Error('请填写模型名称。')
  if (type === OPENAI_COMPATIBLE && !baseUrl.trim()) throw Error('请填写模型 API 地址。')
  if (type === 'gemini' && !validGeminiModel(model.trim())) throw Error('Gemini 模型名称无效，请填写模型 ID。')
  return publicLlmSettings({ type, baseUrl, model, apiKeyEnv: apiKeyEnv.trim() })
}

function configuredModel() {
  const value = JSON.parse(fs.readFileSync(configPath, 'utf8'))?.llm
  const { type, baseUrl, model, apiKeyEnv } = publicLlmSettings(value)
  if (type === ANTIGRAVITY) {
    if (value.model !== undefined && !validModel(value.model)) return null
    return { provider: type, model: model || 'default', cliModel: model }
  }
  if (!supported(type) || !model || (value.apiKeyEnv !== undefined && !validEnvName(value.apiKeyEnv))) {
    return null
  }
  // An invalid, hand-edited URL must never cause a fallback to an official host.
  const endpoint = parseBaseUrl(value.baseUrl?.trim() ? baseUrl : NATIVE_BASE_URLS[type])
  if (!endpoint || (type === 'gemini' && !validGeminiModel(model))) return null
  return { provider: type, model, endpoint, apiKey: currentLlmCredential(apiKeyEnv, type)?.apiKey }
}

function buildRequest(selected, { system, messages, maxTokens }) {
  const { provider, model, endpoint, apiKey } = selected
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
  const turns = messages.map(({ role, content }) => ({ role, content: content.map(part => part.text).join('') }))
  const prefix = endpoint.pathname.replace(/\/+$/, '')

  if (provider === 'anthropic') {
    endpoint.pathname = prefix.endsWith('/messages') ? prefix : prefix + (prefix.endsWith('/v1') ? '/messages' : '/v1/messages')
    headers['anthropic-version'] = '2023-06-01'
    if (apiKey) headers['x-api-key'] = apiKey
    return { headers, body: { model, system, messages: turns, max_tokens: maxTokens, stream: true } }
  }
  if (provider === 'gemini') {
    const version = /\/v1(?:beta|alpha)?$/.test(prefix) ? prefix : prefix + '/v1beta'
    endpoint.pathname = version + '/models/' + geminiModel(model) + ':streamGenerateContent'
    endpoint.searchParams.set('alt', 'sse')
    if (apiKey) headers['x-goog-api-key'] = apiKey
    return {
      headers,
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map(({ role, content }) => ({
          role: role === 'assistant' ? 'model' : role, parts: [{ text: content }],
        })),
        generationConfig: { maxOutputTokens: maxTokens },
      },
    }
  }
  endpoint.pathname = prefix + '/chat/completions'
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey
  return { headers, body: {
    model, stream: true, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, ...turns],
  } }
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

async function* jsonEvents(body) {
  for await (const data of eventData(body)) {
    if (data === '[DONE]') return
    let event
    try { event = JSON.parse(data) } catch { throw invalidStream() }
    if (!event || typeof event !== 'object' || Array.isArray(event) || event.error) throw invalidStream()
    yield event
  }
}

async function* openAiEvents(body) {
  for await (const event of jsonEvents(body)) {
    if (!Array.isArray(event.choices)) throw invalidStream()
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

const finish = kind => ({ type: 'finish', reason: { kind } })
const ANTHROPIC_FINISH = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', refusal: 'content_filter' }
const GEMINI_FINISH = { STOP: 'stop', MAX_TOKENS: 'length', SAFETY: 'content_filter', BLOCKLIST: 'content_filter' }
const knownFinish = (reasons, reason) => typeof reason === 'string' && Object.hasOwn(reasons, reason) ? reasons[reason] : 'other'

async function* anthropicEvents(body) {
  let reason
  for await (const event of jsonEvents(body)) {
    if (event.type === 'error') throw invalidStream()
    const { content_block: block, delta } = event
    if (['tool_use', 'server_tool_use'].includes(block?.type) || delta?.type === 'input_json_delta') {
      yield { type: 'tool-call' }
      return
    }
    if (event.type === 'content_block_start' && block?.type === 'text' && block.text) {
      yield { type: 'text-delta', text: block.text }
    }
    if (event.type === 'content_block_delta') {
      if (delta?.type === 'text_delta') yield { type: 'text-delta', text: delta.text }
      if (delta?.type === 'thinking_delta') yield { type: 'reasoning-delta', text: delta.thinking }
    }
    if (event.type === 'message_delta' && delta?.stop_reason) reason = delta.stop_reason
    if (event.type === 'message_stop') {
      if (reason === 'tool_use') yield { type: 'tool-call' }
      else if (reason) yield finish(knownFinish(ANTHROPIC_FINISH, reason))
      return
    }
  }
}

async function* geminiEvents(body) {
  for await (const event of jsonEvents(body)) {
    const block = event.promptFeedback?.blockReason
    if (block && block !== 'BLOCK_REASON_UNSPECIFIED') {
      yield finish('content_filter')
      return
    }
    const candidate = event.candidates?.find(item => item && (item.index ?? 0) === 0)
    if (!candidate) continue
    for (const part of candidate.content?.parts ?? []) {
      if (part.functionCall || part.executableCode) {
        yield { type: 'tool-call' }
        return
      }
      if (typeof part.text === 'string') {
        yield { type: part.thought === true ? 'reasoning-delta' : 'text-delta', text: part.text }
      }
    }
    const reason = candidate.finishReason
    if (reason && reason !== 'FINISH_REASON_UNSPECIFIED') {
      yield finish(knownFinish(GEMINI_FINISH, reason))
      return
    }
  }
}

const streams = { [OPENAI_COMPATIBLE]: openAiEvents, anthropic: anthropicEvents, gemini: geminiEvents }

async function* antigravityEvents(agy, { model, system, messages, maxTokens, signal }) {
  const prompt = [
    '这是小猫后台工作器的文本补全。请直接输出要求的 JSON，勿调用工具。输出尽量控制在 ' + maxTokens + ' 个 token 内。',
    system,
    ...messages.map(({ role, content }) => role + ':\n' + content.map(part => part.text).join('')),
  ].join('\n\n')
  let result
  try { result = await agy.completeText({ prompt, model, signal }) }
  catch (error) {
    signal?.throwIfAborted()
    if (['WHALE_AGY_TOOL_CALL', 'WHALE_AGY_PERMISSION'].includes(error.code)) {
      yield { type: 'tool-call' }
      return
    }
    throw error
  }
  if (typeof result.response !== 'string') throw invalidStream()
  if (result.outputTokens > maxTokens) {
    yield finish('length')
    return
  }
  yield { type: 'text-delta', text: result.response }
  yield finish('stop')
}

/** Adapts provider responses to the text stream shared by all background workers. */
export function createLlmProvider({ agy = createAgyCli({ workDir: whalePath('whale-work') }) } = {}) {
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
        if (provider === ANTIGRAVITY) {
          yield* antigravityEvents(agy, { model: selected.cliModel, system, messages, maxTokens, signal })
          return
        }

        const { headers, body } = buildRequest(selected, { system, messages, maxTokens })

        let response
        try {
          response = await fetch(selected.endpoint, {
            method: 'POST', headers, redirect: 'manual', signal,
            body: JSON.stringify(body),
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
          yield* streams[provider](response.body)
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
