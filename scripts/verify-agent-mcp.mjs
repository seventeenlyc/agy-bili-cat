import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = fileURLToPath(new URL('../', import.meta.url));
const fixture = fs.mkdtempSync(path.join(tmpdir(), 'bili-whale-p5-'));
const privateDir = path.join(fixture, '.bili-ai');
const dataDir = path.join(fixture, 'data');
const configFile = path.join(dataDir, 'bili-whale.config.json');
const credentialsFile = path.join(privateDir, 'credentials.json');
const fakeCookie = 'fixture-cookie-scope%value';
const fakeCsrf = 'fixture-csrf-should-not-appear';
const fakeProviderKey = 'fixture-provider-key-should-not-appear';
const fakeWebhookKey = 'fixture-webhook-token';
const originalEnv = {
  USERPROFILE: process.env.USERPROFILE,
  HOME: process.env.HOME,
  WHALE_HOME: process.env.WHALE_HOME,
  BILI_WHALE_CONFIG: process.env.BILI_WHALE_CONFIG,
  WHALE_MCP_TEST_KEY: process.env.WHALE_MCP_TEST_KEY,
};
const BVID = 'BV12ab34cd56';

try {
  fs.mkdirSync(privateDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(credentialsFile, JSON.stringify({ sessdata: fakeCookie, bili_jct: fakeCsrf }));
  fs.writeFileSync(path.join(privateDir, 'llm-credentials.json'), JSON.stringify({ apiKey: fakeProviderKey }));
  fs.writeFileSync(path.join(privateDir, 'persona.md'), 'P5 测试人设');
  fs.writeFileSync(configFile, JSON.stringify({
    notify: { type: 'none', url: 'https://example.invalid/hooks/' + fakeWebhookKey },
    llm: { apiKeyEnv: 'WHALE_MCP_TEST_KEY' },
    chat: { multi: true },
    self: { mid: '100', name: '测试鲸鱼' },
    owner: { mid: '200', name: '测试主人' },
  }));
  Object.assign(process.env, {
    USERPROFILE: fixture,
    HOME: fixture,
    WHALE_HOME: dataDir,
    BILI_WHALE_CONFIG: configFile,
    WHALE_MCP_TEST_KEY: fakeProviderKey,
  });

  const { prepareInvocation } = await import('../mcp/bili-invocation.mjs');
  const { createBiliTool } = await import('../mcp/bili-mcp.mjs');

  const sidecar = JSON.parse(fs.readFileSync(path.join(plugin, 'sidecars/whale/sidecar.json'), 'utf8'));
  assert.deepEqual(sidecar.agent_permissions, { access_grants: ['mcp(bili-whale_bili/bili)'] });
  const skill = fs.readFileSync(path.join(plugin, 'skills/bili-whale/SKILL.md'), 'utf8');
  for (const [, link] of skill.matchAll(/\]\((\.\.\/\.\.\/behavior\/[^)]+)\)/g)) {
    assert.ok(fs.existsSync(path.resolve(plugin, 'skills/bili-whale', link)), link);
  }
  assert.ok(skill.includes('bili-whale_bili'));
  console.log('PASS manifest grants only bili and skill links resolve');

  const { createAgyHost } = await import('../lib/agy-host.js');
  const prompts = [];
  const host = createAgyHost({
    whaleHome: dataDir,
    agentApi: {
      async newConversation({ prompt }) { prompts.push(prompt); return { conversationId: 'whale' }; },
      async sendMessage({ message }) { prompts.push(message); },
    },
  });
  const sendPrompt = content => host.ctx.sessionController.prompt({ sessionId: 'local', content });
  await sendPrompt([{ type: 'text', text: '投递的人设和规范' }]);
  await sendPrompt([{ type: 'text', text: '本轮记忆和任务' }]);
  await sendPrompt([]);
  host.dispose();
  assert.match(prompts[0], /^［Antigravity 工具入口］.*bili-whale_bili/);
  assert.ok(prompts[0].endsWith('投递的人设和规范'));
  assert.match(prompts[1], /^［Antigravity 工具入口］.*bili-whale_bili/);
  assert.ok(prompts[1].endsWith('本轮记忆和任务'));
  assert.equal(prompts[2], '');
  console.log('PASS new and resumed whale prompts carry the scoped tool entry and preserve delivered context');

  for (const args of [
    { argv: ['notify', '--test'] },
    { argv: ['config', 'set', 'windows', '[]'] },
    { argv: ['traffic', 'resume', '--go'] },
    { argv: ['night', 'trigger', '--go'] },
    { argv: ['__proto__'] },
    { argv: ['life', 'export'] },
    { argv: ['behavior', 'read', '../../credentials'] },
    { argv: ['life', 'decision', credentialsFile] },
    { argv: ['expression', 'revise', 'draft', path.join(privateDir, 'llm-credentials.json')] },
    { argv: ['dm-batch', '--file', credentialsFile, '--dry'] },
    { argv: ['dm', '--pic', credentialsFile, '--dry'] },
    { argv: ['debrief', BVID, '--profile', 'arbitrary'] },
    { argv: ['watch-video', BVID, '3x3', privateDir] },
    { argv: ['batch-debrief', '--from', credentialsFile] },
    { argv: ['comment', '--referer', 'https://example.invalid/', '--dry'] },
    { argv: ['dynamic', 'post', '--text', '未定稿内容', '--go'] },
    { argv: ['life', 'activity-read', 'lease', 'dm', '--go'] },
    { argv: ['life', 'activity-read', 'lease', 'debrief', BVID, '--profile', 'arbitrary'] },
    { argv: ['dm', '--msg', '正文', '--dry', '--go'] },
  ]) {
    if (args.argv[0] === 'behavior') continue; // The behavior command implements its own chapter allowlist.
    assert.throws(() => prepareInvocation(args), JSON.stringify(args));
  }
  assert.deepEqual(
    prepareInvocation({ argv: ['life', 'activity-read', 'lease', 'feed', '--n', '3'] }).argv,
    ['life', 'activity-read', 'lease', 'feed', '--n', '3'],
  );
  console.log('PASS administrative changes, arbitrary file options and nested argv blocked');

  let clock = 10;
  const invoked = [];
  const call = createBiliTool({ now: () => clock, run: async argv => {
    invoked.push(argv);
    if (argv[0] === 'dm-batch' && argv.includes('--file')) {
      const file = argv[argv.indexOf('--file') + 1];
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), ['第一句', '第二句']);
    }
    const previewFailed = argv.includes('bad preview');
    return { exitCode: previewFailed ? 2 : 0, stdout: 'scope ' + encodeURIComponent(fakeCookie) + ' ' + fakeProviderKey, stderr: fakeCsrf + ' ' + fakeWebhookKey };
  } });

  async function invoke(argv, input) {
    return call({ argv, ...(input === undefined ? {} : { input }) });
  }
  const prepareBatch = ['dm-batch', '--file', '-', '--task', 'task', '--dry'];
  const sendBatch = prepareBatch.with(-1, '--go');
  const messageInput = '["第一句","第二句"]';
  const refused = await invoke(sendBatch, messageInput);
  assert.ok(refused.isError);
  assert.equal(invoked.length, 0);
  const preview = await invoke(prepareBatch, messageInput);
  assert.equal(preview.isError, false);
  assert.equal(fs.existsSync(invoked[0][2]), false, 'temporary file cleanup');
  const emitted = JSON.stringify(preview);
  assert.match(emitted, /\[redacted\]/);
  for (const secret of [fakeCookie, encodeURIComponent(fakeCookie), fakeCsrf, fakeProviderKey, fakeWebhookKey]) {
    assert.ok(!emitted.includes(secret), 'credential exposed');
  }
  assert.ok((await invoke(sendBatch, '["更换正文"]')).isError);
  assert.equal((await invoke(sendBatch, messageInput)).isError, false);
  assert.ok((await invoke(sendBatch, messageInput)).isError);
  assert.equal(invoked.length, 2);

  assert.ok((await invoke(['notify', 'bad preview', '--dry'])).isError);
  assert.ok((await invoke(['notify', 'bad preview', '--go'])).isError);
  assert.equal((await invoke(['notify', '另一个正文', '--dry'])).isError, false);
  clock += 11 * 60_000;
  assert.ok((await invoke(['notify', '另一个正文', '--go'])).isError);
  assert.equal(invoked.length, 4);
  console.log('PASS dry required, input bound, preview one-use and expires, stdout/stderr redacted');

  const review = ['reply-draft', 'add', '--oid', '1', '--root', '2', '--parent', '3', '--message', '回复内容', '--dry'];
  assert.equal((await invoke(review)).isError, false);
  assert.equal(invoked.length, 4, 'review preview must use neither CLI nor notifier');
  assert.equal((await invoke(review.with(-1, '--go'))).isError, false);
  assert.ok(!invoked.at(-1).includes('--go'));
  const note = ['notify', '通知正文', '--title', '预览', '--dry'];
  assert.equal((await invoke(note)).isError, false);
  assert.equal((await invoke(note.with(-1, '--go'))).isError, false);
  assert.ok(!invoked.at(-1).includes('--go'));
  console.log('PASS outgoing legacy commands honor MCP preview before CLI dispatch');

  const shots = path.join(dataDir, 'shots', 'video');
  const grid = path.join(shots, BVID + '-2026-12-02T13-04-16-638Z-3x3.jpg');
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(grid, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  let imageFile = grid;
  const imageCall = createBiliTool({ run: async () => ({
    exitCode: 0, stdout: JSON.stringify({ schema: 'bw.debrief.report/1', frames: { sheet: imageFile } }),
  }) });
  await invoke(['debrief', BVID]);
  assert.deepEqual(invoked.at(-1), ['debrief', BVID, '--json', '--no-frames']);
  const videoArgs = ['watch-video', BVID, '--from', '1', '--to', '3', '--refresh'];
  assert.equal((await invoke(videoArgs)).isError, false);
  assert.deepEqual(invoked.at(-1), videoArgs);
  const image = await imageCall({ argv: ['debrief', BVID, '--grid', '3x3'] });
  assert.deepEqual(image.content[1], { type: 'image', mimeType: 'image/jpeg', data: '/9j/2Q==' });
  const external = path.join(privateDir, path.basename(grid));
  fs.copyFileSync(grid, external);
  imageFile = external;
  assert.equal((await imageCall({ argv: ['debrief', BVID] })).content.length, 1, 'files outside generated artifact directory are not returned');
  fs.unlinkSync(grid);
  fs.linkSync(external, grid);
  imageFile = grid;
  assert.equal((await imageCall({ argv: ['debrief', BVID] })).content.length, 1, 'linked files are not returned');
  console.log('PASS tool returns a generated grid as an image and confines artifact access');

  // The running stdio server invokes the real CLI for these offline-only calls.
  const fixtures = [
    ['initialize', { protocolVersion: '2024-11-05' }],
    ['tools/list', {}],
    ['tools/call', { name: 'bili', arguments: { argv: ['config', 'show'] } }],
    ['tools/call', { name: 'bili', arguments: { argv: ['behavior', 'read', 'tools'] } }],
    ['tools/call', { name: 'bili', arguments: { argv: ['behavior', 'read', '../../credentials'] } }],
    ['tools/call', { name: 'bili', arguments: { argv: ['persona'] } }],
    ['tools/call', { name: 'bili', arguments: { argv: ['life', 'diary', '-'], input: '{"text":"离线日记","data":{"visibility":"private"}}' } }],
    ['tools/call', { name: 'bili', arguments: { argv: ['dm-batch', '--file', '-', '--task', 'fixture-task', '--dry'], input: messageInput } }],
  ];
  const input = fixtures.map(([method, params], i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, method, params })).join('\n') + '\n';
  const server = spawnSync(process.execPath, [path.join(plugin, 'mcp', 'bili-mcp.mjs')], {
    cwd: fixture, // Test locating the CLI from the plugin, independent of the agent working directory.
    input,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(server.status, 0, server.stderr);
  const replies = new Map(server.stdout.trim().split(/\r?\n/).map(line => {
    const response = JSON.parse(line);
    return [response.id, response.result];
  }));
  const output = id => replies.get(id)?.content?.[0]?.text ?? '';
  assert.equal(replies.get(1).serverInfo.name, 'bili-whale-bili');
  assert.deepEqual(replies.get(2).tools.map(tool => tool.name), ['bili']);
  assert.ok(JSON.parse(output(3)).windows.length > 0);
  assert.match(output(4), /工具详细索引/);
  assert.equal(replies.get(5).isError, true);
  assert.match(output(6), /P5 测试人设/);
  assert.match(output(7), /离线日记/);
  assert.match(output(8), /未创建草稿或发送/);
  console.log('PASS MCP stdio calls real CLI for config, behavior, diary and offline DM preview');
} finally {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(fixture, { recursive: true, force: true });
}
