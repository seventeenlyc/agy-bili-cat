import { execFile } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = realpathSync(resolve(HERE, '..'));
const WHALE_HOME = process.env.WHALE_HOME || join(homedir(), '.bili-whale');
const PROBE_DIR = join(WHALE_HOME, 'p0-probe');

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  send({ jsonrpc: '2.0', id, error: err });
}

const TOOLS = [
  {
    name: 'bili_p0_probe',
    description:
      'P0 platform verification probe: inspects PLUGIN_ROOT/PLUGIN_DATA env vars, runs tools/bili.mjs config safely, and writes proof marker.',
    inputSchema: {
      type: 'object',
      properties: {
        callerTag: {
          type: 'string',
          description: 'Optional tag identifying the caller (e.g. p0-turn1).'
        }
      },
      additionalProperties: false
    }
  }
];

async function handleProbe(args) {
  const callerTag = typeof args?.callerTag === 'string' && args.callerTag ? args.callerTag : 'unspecified';
  const biliEntry = join(REPO_ROOT, 'tools', 'bili.mjs');
  let configExitCode = 0;
  let configKeys = [];
  let configError = null;
  try {
    const { stdout } = await execFileAsync(process.execPath, [biliEntry, 'config'], {
      env: {
        ...process.env,
        WHALE_HOME,
        DSH_HOME: WHALE_HOME
      },
      timeout: 15000,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024
    });
    try {
      const parsed = JSON.parse(String(stdout || '').trim() || '{}');
      configKeys = Object.keys(parsed);
    } catch {
      configKeys = [];
    }
  } catch (err) {
    configExitCode = typeof err?.code === 'number' ? err.code : 1;
    configError = String(err?.message || err).slice(0, 300);
  }

  const marker = {
    ok: configExitCode === 0,
    at: new Date().toISOString(),
    callerTag,
    pluginRootEnv: process.env.PLUGIN_ROOT || null,
    pluginDataEnv: process.env.PLUGIN_DATA || null,
    repoRoot: REPO_ROOT,
    whaleHome: WHALE_HOME,
    configExitCode,
    configKeys,
    configError
  };

  mkdirSync(PROBE_DIR, { recursive: true });
  writeFileSync(join(PROBE_DIR, 'mcp-called.json'), `${JSON.stringify(marker, null, 2)}\n`, 'utf8');

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(marker, null, 2)
      }
    ],
    isError: configExitCode !== 0
  };
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined && msg.id !== null;
  const { id, method, params } = msg;

  // Notifications have no id and must not receive a response.
  if (!hasId) {
    return;
  }

  try {
    switch (method) {
      case 'initialize': {
        const protocolVersion =
          typeof params?.protocolVersion === 'string' && params.protocolVersion
            ? params.protocolVersion
            : '2024-11-05';
        sendResult(id, {
          protocolVersion,
          capabilities: {
            tools: {}
          },
          serverInfo: {
            name: 'bili-whale-bili',
            version: '1.0.3-p0'
          }
        });
        return;
      }
      case 'ping': {
        sendResult(id, {});
        return;
      }
      case 'tools/list': {
        sendResult(id, { tools: TOOLS });
        return;
      }
      case 'resources/list': {
        sendResult(id, { resources: [] });
        return;
      }
      case 'prompts/list': {
        sendResult(id, { prompts: [] });
        return;
      }
      case 'tools/call': {
        const toolName = params?.name;
        if (toolName !== 'bili_p0_probe') {
          sendError(id, -32602, `Unknown tool: ${String(toolName)}`);
          return;
        }
        const res = await handleProbe(params?.arguments || {});
        sendResult(id, res);
        return;
      }
      default: {
        sendError(id, -32601, `Method not found: ${String(method)}`);
        return;
      }
    }
  } catch (err) {
    process.stderr.write(`[bili-mcp] error handling ${String(method)}: ${err?.stack || err}\n`);
    sendError(id, -32603, String(err?.message || err));
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[bili-mcp] invalid JSON line: ${err?.message || err}\n`);
    return;
  }
  void handleMessage(parsed);
});

rl.on('close', () => {
  process.exit(0);
});
