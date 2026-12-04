import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const MCP_SERVER = 'bili-whale_bili'
const MCP_TOOL = 'bili'
const SETTINGS = JSON.stringify({ permissions: { allow: [`mcp(${MCP_SERVER}/${MCP_TOOL})`] } })
const TEXT_SETTINGS = JSON.stringify({
  toolPermission: 'strict',
  modelProvider: '',
  permissions: { deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] },
})
const TURN_TIMEOUT_MS = 300_000

const failure = (code, message) => Object.assign(new Error(message), { code })

export function createAgyCli({
  workDir,
  executable = process.env.WHALE_AGY_BIN || 'agy',
  defaultModel = process.env.WHALE_AGY_MODEL || '',
  env = process.env,
  log = () => {},
  spawnProcess = spawn,
} = {}) {
  const processes = new Set()
  const running = new Set()

  function turn({ conversationId, prompt, model, cwd = workDir, signal, timeoutMs = TURN_TIMEOUT_MS, acceptTimeoutMs }, textOnly = false) {
    signal?.throwIfAborted()
    if (conversationId && running.has(conversationId)) {
      throw failure('WHALE_AGY_BUSY', '这条鲸鱼 CLI 会话还有一轮正在运行。')
    }
    const args = [
      '--input-format=stream-json',
      '--output-format=stream-json',
      `--print-timeout=${Math.ceil(timeoutMs / 1000)}s`,
      '--settings', textOnly ? TEXT_SETTINGS : SETTINGS,
    ]
    if (textOnly) args.push('--disable-slash-commands')
    const selectedModel = model || (textOnly ? '' : defaultModel)
    if (selectedModel) args.push('--model', selectedModel)
    if (conversationId) args.push('--conversation', conversationId)

    const child = spawnProcess(executable, args, {
      cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    })
    const accepted = Promise.withResolvers()
    const done = Promise.withResolvers()
    const exited = new Promise(resolve => child.once('close', resolve))
    // A scheduler waits for acceptance, while a probe waits for the final result.
    void accepted.promise.catch(() => {})
    void done.promise.catch(() => {})

    let id = conversationId
    let submitted = false
    let acknowledged = false
    let whaleToolUsed = false
    let terminal = false
    let completed
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    if (id) running.add(id)

    function fail(error) {
      if (terminal) return
      terminal = true
      if (!textOnly && !acknowledged && submitted) {
        error = failure('DELIVERY_UNCONFIRMED', '鲸鱼 CLI 已接收输入流，但未确认投递，请检查会话。')
      }
      accepted.reject(error)
      done.reject(error)
      if (acknowledged) log('[bili-whale] agy 回合未完成：' + error.code)
      child.kill()
      lines.close()
    }

    const stop = () => fail(failure('WHALE_AGY_ABORTED', '鲸鱼 CLI 回合已取消。'))
    const timeout = setTimeout(() => fail(failure('WHALE_AGY_TIMEOUT', '等待 agy CLI 回合超时。')), timeoutMs)
    // The mailbox's HTTP deadline covers acceptance, then agy can finish the turn.
    const acceptTimeout = acceptTimeoutMs === undefined ? null : setTimeout(() =>
      fail(failure('WHALE_AGY_TIMEOUT', '等待 agy CLI 确认提示超时。')), acceptTimeoutMs)
    const job = { stop, exited }
    processes.add(job)
    signal?.addEventListener('abort', stop, { once: true })
    child.stdin.on('error', () => fail(failure('WHALE_AGY_INPUT', '无法向 agy CLI 写入提示。')))
    child.on('error', error => fail(error.code === 'ENOENT' && executable === 'agy'
      ? failure('WHALE_AGY_NOT_FOUND', '找不到 agy 或鲸鱼工作目录，请检查 PATH 和工作目录。')
      : failure('WHALE_AGY_START', '无法启动 agy CLI，请检查 WHALE_AGY_BIN 和工作目录。')))
    child.once('close', code => {
      clearTimeout(timeout)
      clearTimeout(acceptTimeout)
      signal?.removeEventListener('abort', stop)
      if (id) running.delete(id)
      processes.delete(job)
      if (completed && code === 0 && !terminal) {
        terminal = true
        done.resolve(completed)
      } else {
        fail(failure('WHALE_AGY_EXIT', 'agy CLI 提前退出，请检查 CLI 登录状态和模型设置。'))
      }
    })

    lines.on('line', line => {
      if (terminal) return
      let event
      try { event = JSON.parse(line) } catch { return }
      if (event?.event === 'init' && !submitted) {
        const openedId = event.conversation_id
        if (typeof openedId !== 'string' || !openedId) {
          fail(failure('WHALE_AGY_PROTOCOL', 'agy CLI 未返回会话 ID。'))
          return
        }
        // If a resume target disappeared, agy may open a fresh conversation.
        // Verify the ID before writing any user input, especially for the mailbox.
        if (conversationId && openedId !== conversationId) {
          fail(failure('session/not-found', '原鲸鱼 CLI 会话不存在，未发送内容。'))
          return
        }
        id = openedId
        running.add(id)
        submitted = true
        child.stdin.end(JSON.stringify({ event: 'user', message: { content: String(prompt ?? '') } }) + '\n')
      }

      const step = event?.step_update
      if (textOnly && event?.event === 'step_update' && submitted && step?.conversation_id === id
        && (step.step_type === 'tool' || step.tool_name || step.tool_info || step.subagent_info)) {
        fail(failure('WHALE_AGY_TOOL_CALL', '后台模型请求了工具。'))
        return
      }
      if (event?.event === 'step_update' && submitted && step?.conversation_id === id && step.state === 'DONE') {
        if (step.step_type === 'user_input' && !acknowledged) {
          acknowledged = true
          clearTimeout(acceptTimeout)
          accepted.resolve({ conversationId: id })
        }
        const call = step.tool_info?.parameters
        if (step.tool_name === 'call_mcp_tool' && call?.ServerName === MCP_SERVER && call.ToolName === MCP_TOOL) {
          whaleToolUsed = true
        }
      }

      if (event?.event === 'result') {
        const result = event.result
        if (!acknowledged || result?.conversation_id !== id || result.status !== 'SUCCESS' || result.denied_actions?.length) {
          fail(result?.denied_actions?.length
            ? failure('WHALE_AGY_PERMISSION', 'agy CLI 拒绝了工具调用，请核对 CLI 的权限规则。')
            : failure('WHALE_AGY_TURN_FAILED', 'agy CLI 回合未成功，请检查 CLI 登录状态、模型和权限。'))
          return
        }
        completed = textOnly
          ? { response: result.response, outputTokens: result.usage?.output_tokens }
          : { conversationId: id, response: result.response, whaleToolUsed }
        lines.close()
      }
    })

    return { accepted: accepted.promise, done: done.promise }
  }

  return {
    turn,
    completeText({ prompt, model, signal }) {
      return turn({ prompt, model, signal }, true).done
    },
    async newConversation(options) {
      return turn(options).accepted
    },
    async sendMessage({ message, timeoutMs: acceptTimeoutMs, ...options }) {
      return turn({ ...options, prompt: message, acceptTimeoutMs }).accepted
    },
    async getConversationState(id) {
      const active = running.has(id)
      return { exists: true, running: active, runState: active ? 'RUN_STATE_RUNNING' : 'IDLE', updateTimeMs: null }
    },
    async close() {
      const jobs = [...processes]
      for (const job of jobs) job.stop()
      await Promise.all(jobs.map(job => job.exited))
    },
  }
}
