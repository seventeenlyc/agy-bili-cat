import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { homePath } from '../tools/lib/paths.mjs'
import { protectCredentials } from './credentials.js'

const files = {
  'openai-compatible': homePath('.bili-ai', 'llm-credentials.json'),
  anthropic: homePath('.bili-ai', 'llm-anthropic.credentials.json'),
  gemini: homePath('.bili-ai', 'llm-gemini.credentials.json'),
}
const fileFor = provider => Object.hasOwn(files, provider) ? files[provider] : files['openai-compatible']
const validKey = value => typeof value === 'string' && /^[\x21-\x7e]{1,8192}$/.test(value)

function readFileKey(file) {
  try {
    if (!fs.lstatSync(file).isFile()) throw Error()
    const { apiKey } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!validKey(apiKey)) throw Error()
    return apiKey
  } catch (error) {
    if (error.code !== 'ENOENT') throw Error('无法读取模型 API Key 文件，请重新保存或清除。')
    return null
  }
}

export function currentLlmCredential(apiKeyEnv, provider) {
  const stored = readFileKey(fileFor(provider))
  if (stored) return { apiKey: stored, source: 'file' }
  if (!apiKeyEnv) return null

  const fromEnv = process.env[apiKeyEnv]
  if (!validKey(fromEnv)) throw Error('模型 API Key 环境变量未设置或无效。')
  return { apiKey: fromEnv, source: 'env' }
}

export function llmCredentialState(apiKeyEnv, provider) {
  let source = null
  if (provider !== 'antigravity') {
    try { source = currentLlmCredential(apiKeyEnv, provider)?.source ?? null } catch {}
  }
  return { present: source !== null, source }
}

export function saveLlmCredential(input, provider) {
  const apiKey = typeof input === 'string' ? input.replace(/^ +| +$/g, '') : null
  if (!validKey(apiKey)) return false

  const file = fileFor(provider)
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const fd = fs.openSync(temp, 'wx', 0o600)
    try {
      protectCredentials(temp)
      fs.writeFileSync(fd, JSON.stringify({ apiKey }) + '\n')
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    fs.renameSync(temp, file)
  } catch {
    throw Error('无法保存模型 API Key，请检查凭据文件权限。')
  } finally {
    try { fs.rmSync(temp, { force: true }) } catch {}
  }
  return true
}

export function clearLlmCredential(provider) {
  try { fs.rmSync(fileFor(provider), { force: true }) }
  catch { throw Error('无法清除模型 API Key，请检查凭据文件权限。') }
}
