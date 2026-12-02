import { execFile } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { config } from '../tools/lib/config.mjs';
import { credentialsPath, homePath, WHALE_HOME } from '../tools/lib/paths.mjs';
import { prepareInvocation } from './bili-invocation.mjs';

const SERVER_ENTRY = fileURLToPath(import.meta.url);
const CLI_ENTRY = fileURLToPath(new URL('../tools/bili.mjs', import.meta.url));
const PREVIEW_TTL_MS = 10 * 60_000;
const PREVIEW_LIMIT = 64;

const TOOL = {
  name: 'bili',
  description: 'Call a scoped Bili Whale CLI command. Pass one argv item per token. For commands taking a JSON/text file, use "-" instead of its path and pass the contents as input. For external writes use the same argv and input for --dry, then --go after verifying the preview and authorization. Read behavior list/read for session rules.',
  inputSchema: {
    type: 'object',
    properties: {
      argv: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 80 },
      input: { type: 'string', description: 'Optional contents of the file denoted by "-" in argv.' },
    },
    required: ['argv'],
    additionalProperties: false,
  },
};

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

function redactOutput(cfg) {
  // Some CLI error and preview paths include upstream or request text.
  let secrets = [];
  try {
    const raw = readFileSync(credentialsPath, 'utf8');
    const cookie = JSON.parse(raw.replace(/^\uFEFF/, ''));
    secrets = ['sessdata', 'bili_jct', 'buvid3'].map(field => cookie[field]);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      return null;
    }
  }
  const envName = cfg.llm?.apiKeyEnv;
  if (typeof envName === 'string' && Object.hasOwn(process.env, envName)) secrets.push(process.env[envName]);
  if (cfg.notify?.url) {
    secrets.push(cfg.notify.url);
    try {
      const url = new URL(cfg.notify.url);
      secrets.push(...url.searchParams.values());
      const finalPath = url.pathname.split('/').filter(Boolean).at(-1);
      if (finalPath?.length >= 12) secrets.push(finalPath);
    } catch {}
  }
  const forms = new Set();
  for (const value of secrets) {
    if (typeof value !== 'string' || !value.trim()) continue;
    for (const clean of [value, value.trim().replace(/^["']|["']$/g, '')]) {
      if (!clean) continue;
      forms.add(clean);
      forms.add(JSON.stringify(clean).slice(1, -1));
      const encoded = new URLSearchParams({ v: clean }).toString().slice(2);
      forms.add(encoded);
      forms.add(encoded.replaceAll('+', '%20'));
    }
  }
  const longestFirst = [...forms].sort((a, b) => b.length - a.length);
  return value => longestFirst.reduce((safe, secret) => safe.replaceAll(secret, '[redacted]'), value);
}

function runCli(argv, cfg) {
  const env = { ...process.env };
  // Scheduled sessions always use the built-in renderer and don't need a model provider key.
  delete env.BW_DEBRIEF_PROFILE;
  const envName = cfg.llm?.apiKeyEnv;
  if (typeof envName === 'string' && envName) {
    for (const key of Object.keys(env)) if (key.toUpperCase() === envName.toUpperCase()) delete env[key];
  }
  // Keep the CLI's request/lease/cooldown limits. Killing the parent during a send may leave a child delivering.
  return new Promise(resolve => {
    execFile(process.execPath, [CLI_ENTRY, ...argv], {
      env,
      shell: false,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      resolve({
        stdout,
        stderr,
        exitCode: typeof error?.code === 'number' ? error.code : error ? null : 0,
      });
    });
  });
}

function readPersona(redact) {
  const file = homePath('.bili-ai', 'persona.md');
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64_000) return textResult('人设文件无效，请在设置页检查。', true);
    return textResult(redact(readFileSync(file, 'utf8').slice(0, 20_000)));
  } catch {
    return textResult('人设文件不可读，请以当前投递的人设和规范为准。', true);
  }
}

function readGrid(file, bvid) {
  if (typeof file !== 'string' || !/^BV[0-9A-Za-z]{10}$/.test(bvid)) return null;
  const name = path.basename(file);
  if (!new RegExp('^' + bvid + '-[0-9TZ-]+-[234]x[234]\\.jpg$').test(name)) return null;
  try {
    const expectedDir = path.join(realpathSync(WHALE_HOME), 'shots', 'video');
    const actual = realpathSync(file);
    if (path.relative(expectedDir, actual) !== name || actual !== path.join(expectedDir, name)) return null;
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 5 * 1024 * 1024) return null;
    const data = readFileSync(file);
    if (data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) return null;
    return { type: 'image', mimeType: 'image/jpeg', data: data.toString('base64') };
  } catch {
    return null;
  }
}

function gridFromCli(argv, stdout) {
  if (argv[0] === 'debrief') {
    try {
      const report = JSON.parse(stdout);
      return report.schema === 'bw.debrief.report/1' ? readGrid(report.frames?.sheet, argv[1]) : null;
    } catch {
      return null;
    }
  }
  if (argv[0] === 'watch-video') {
    const match = stdout.match(/^SHEET:\s*(.+)$/m);
    return readGrid(match?.[1]?.trim(), argv[1]);
  }
  return null;
}

export function createBiliTool({ run = runCli, now = Date.now } = {}) {
  const previews = new Map();
  return async function call(parameters) {
    let request;
    try {
      request = prepareInvocation(parameters);
    } catch (error) {
      return textResult(error.message, true);
    }

    for (const [key, expires] of previews) if (expires <= now()) previews.delete(key);
    if (request.mode === 'go' && !previews.delete(request.key)) {
      return textResult('请先对同一份参数和正文执行 --dry，核对预览后再运行 --go。', true);
    }

    let directory;
    try {
      const cfg = config({ fresh: true });
      const redact = redactOutput(cfg);
      const credentialsMalformed = !redact;
      if (credentialsMalformed) return textResult('B 站凭据无法安全读取，请在设置页检查凭据格式。', true);
      if (request.argv[0] === 'persona') return readPersona(redact);
      let stdout, stderr, exitCode;
      if (request.previewText) {
        stdout = request.previewText;
        exitCode = 0;
      } else {
        if (request.fileIndex !== undefined) {
          directory = mkdtempSync(path.join(tmpdir(), 'bili-whale-mcp-'));
          const file = path.join(directory, 'input.' + (request.fileType === 'json' ? 'json' : 'txt'));
          writeFileSync(file, request.input, { mode: 0o600, flag: 'wx' });
          request.argv[request.fileIndex] = file;
        }
        ({ stdout, stderr, exitCode } = await run(request.argv, cfg));
      }

      if (exitCode === 0 && request.mode === 'dry') {
        previews.set(request.key, now() + PREVIEW_TTL_MS);
        if (previews.size > PREVIEW_LIMIT) previews.delete(previews.keys().next().value);
      }
      const output = [stdout?.trim(), stderr?.trim()].filter(Boolean).join('\n');
      const result = textResult(redact(output || (exitCode === 0 ? '命令执行结束。' : '命令执行失败，未返回详情。')), exitCode !== 0);
      if (exitCode === 0) {
        const image = gridFromCli(request.argv, stdout ?? '');
        if (image) result.content.push(image);
      }
      if (request.mode === 'go' && exitCode !== 0) {
        result.content.push({ type: 'text', text: '请核查回执和平台状态。结果未知时停止，避免重复发送。' });
      }
      return result;
    } catch {
      return textResult(request.mode === 'go'
        ? '执行结果未确认。先核查回执和平台状态，避免重复发送。'
        : '鲸鱼工具执行失败。请查看设置页状态。', true);
    } finally {
      if (directory) rmSync(directory, { recursive: true, force: true });
    }
  };
}

function startServer() {
  const call = createBiliTool();
  const send = (id, fields) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...fields }) + '\n');
  async function dispatch({ id, method, params }) {
    if (id === null || id === undefined) return;
    const sendResult = result => send(id, { result });
    const sendError = (code, message) => send(id, { error: { code, message } });
    switch (method) {
      case 'initialize':
        sendResult({
          protocolVersion: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'].includes(params?.protocolVersion)
            ? params.protocolVersion : '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'bili-whale-bili', version: '1.0.3' },
        });
        break;
      case 'ping': sendResult({}); break;
      case 'tools/list': sendResult({ tools: [TOOL] }); break;
      case 'resources/list': sendResult({ resources: [] }); break;
      case 'prompts/list': sendResult({ prompts: [] }); break;
      case 'tools/call':
        if (params?.name !== TOOL.name) sendError(-32602, 'Unknown tool');
        else sendResult(await call(params.arguments));
        break;
      default: sendError(-32601, 'Method not found');
    }
  }

  readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', line => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); }
    catch { send(null, { error: { code: -32700, message: 'Parse error' } }); return; }
    if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      send(message?.id ?? null, { error: { code: -32600, message: 'Invalid request' } });
      return;
    }
    void dispatch(message).catch(() => send(message.id, { error: { code: -32603, message: 'Internal error' } }));
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === SERVER_ENTRY) startServer();
