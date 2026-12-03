import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getSticker } from '../tools/lib/stickers.mjs';

const BV = /^BV[0-9A-Za-z]{10}$/;
const NUMBER_ID = /^\d+$/;

const feed = { values: 'n per pool source kw', repeated: 'kw', flags: 'json' };
const debrief = { positional: [1, 1], values: 'bucket top grid comments tile sample-pages', flags: 'json no-frames score' };
const checkComment = { positional: [2, 3], values: 'type root' };
const memoryFile = { positional: [1, 2], file: 0, input: 'json' };

// Only audited session operations are forwarded. Files and nested argv have separate rules.
const commands = {
  help: {},
  persona: {},
  behavior: { sub: { list: {}, read: { positional: [1, 1] }, reload: {} } },
  config: { sub: { show: {} } },
  deps: { flags: 'json' },
  session: {},
  stickers: { sub: { list: { positional: [0, 1] }, get: { positional: [1, 1] } } },
  traffic: { sub: { status: {} } },
  quota: { sub: { status: {} } },
  night: { sub: { status: {} } },
  feed,
  discover: feed,
  round: { values: 'n kw sample-pages', repeated: 'kw', flags: 'dry json no-frames no-related' },
  'batch-debrief': { positional: [1, 20], values: 'concurrency sample-pages', flags: 'no-frames' },
  debrief,
  'watch-video': { positional: [1, 2], values: 'from to tile', flags: 'uniform full-download refresh' },
  search: { positional: [1, 2] },
  comments: { positional: [1, 1], values: 'ps pn sort max-chars', flags: 'json' },
  subtitles: { positional: [1, 1], values: 'lan print sample-pages page', flags: 'all-pages json' },
  recon: { positional: [1, 1] },
  thread: { positional: [3, 3] },
  video: { positional: [1, 1] },
  'check-comment': checkComment,
  'check-dynamic': { positional: [1, 1] },
  'check-mention': { positional: [1, 3] },
  'comment-digest': { values: 'hours pages', flags: 'only-unread json' },
  'ai-share': { sub: {
    sample: { positional: [1, 1], flags: 'more' },
    record: { positional: [2, 2], file: 1, input: 'json' },
  } },
  diary: { sub: { show: { values: 'days', flags: 'private public' } } },
  life: { sub: {
    status: {}, 'diary-status': {}, 'diary-render': {}, 'affect-status': {}, 'dynamic-status': {},
    context: { positional: [2, 2] },
    'memory-catalog': memoryFile, 'memory-history': memoryFile, 'memory-fetch': memoryFile,
    decision: { positional: [1, 1], file: 0, input: 'json' },
    diary: { positional: [1, 1], file: 0, input: 'json' },
    reflect: { positional: [1, 1], file: 0, input: 'json' },
    propose: { positional: [1, 1], file: 0, input: 'json' },
    close: { positional: [1, 2] },
    'agenda-add': { positional: [1, 1] },
    'agenda-done': { positional: [1, 2] },
    'activity-end': { positional: [1, 1] },
  } },
  expression: { sub: {
    plan: { positional: [1, 2] },
    references: { positional: [1, 2] },
    prepare: { positional: [1, 1], file: 0, input: 'json' },
    revise: { positional: [2, 2], file: 1, input: 'text' },
    finalize: { positional: [1, 1] },
    discard: { positional: [1, 1] },
  } },
  dm: { values: 'msg draft pic target reason score rank', flags: 'auto share status dry go', write: true },
  comment: {
    values: 'oid bvid message type root parent referer draft pic reason score rank',
    flags: 'auto share once-per-person check dry go',
    write: true,
  },
  fav: { positional: [0, 1], values: 'reason kind check', flags: 'better list json dry go', write: true },
  like: { positional: [1, 1], flags: 'dry go check', write: true },
  follow: { positional: [1, 1], flags: 'dry go check', write: true },
  'dm-batch': { values: 'file resume task', flags: 'status dry go', write: true, file: 'file', input: 'json' },
  dynamic: { sub: {
    post: { values: 'draft', flags: 'auto dry go', write: true },
    check: { values: 'id' },
  } },
  'reply-draft': { sub: {
    add: { values: 'oid bvid root parent who message src', flags: 'dry go', write: true, proxyPreview: true },
    list: { flags: 'json' },
    show: { positional: [1, 1], flags: 'json' },
    drop: { positional: [1, 1] },
  } },
  notify: { positional: [1, 1], values: 'title', flags: 'dry go', write: true, stripGo: true },
};

const words = value => new Set(value?.split(' ') ?? []);
const owns = (map, key) => Object.hasOwn(map, key) && map[key];

function validateArgs(args, spec) {
  const values = words(spec.values);
  const flags = words(spec.flags);
  const repeated = words(spec.repeated);
  const positions = [];
  const options = new Map();
  for (let i = 0; i < args.length; i++) {
    const value = args[i];
    if (!value.startsWith('-')) {
      positions.push(i);
      continue;
    }
    if (value === '-' && typeof spec.file === 'number') {
      positions.push(i);
      continue;
    }
    const name = value.slice(2);
    if (!value.startsWith('--') || (!values.has(name) && !flags.has(name))) throw Error('该会话工具不支持这个参数');
    if (options.has(name) && !repeated.has(name)) throw Error('参数重复');
    if (values.has(name)) {
      const next = args[++i];
      if (!next || (next.startsWith('-') && !(name === spec.file && next === '-'))) throw Error('参数缺少值');
    }
    options.set(name, i);
    // Keep positions before flags so boolean flags cannot absorb a positional argument.
    if (flags.has(name) && args[i + 1] && !args[i + 1].startsWith('-')) throw Error('请将位置参数放在选项前');
  }
  const [min, max] = spec.positional ?? [0, 0];
  if (positions.length < min || positions.length > max) throw Error('位置参数数量不符');
  if (typeof spec.file === 'number' && args[positions[spec.file]] !== '-') throw Error('用 - 标记正文位置，并通过 input 传入内容');
  return { positions, options };
}

function accessMode(command, subcommand, options, args, positions) {
  const readOnly = options.has('status') || options.has('list') || options.has('check');
  const dry = options.has('dry');
  const go = options.has('go');
  if (readOnly && (dry || go)) throw Error('查询与写入模式必须分别调用');
  if (command === 'fav' && readOnly && positions.length) throw Error('收藏查询与收藏动作必须分别调用');
  if (dry === go && !readOnly) throw Error('必须明确选择 --dry 或 --go');
  if (command === 'reply-draft' && subcommand === 'add') {
    for (const flag of ['oid', 'root', 'parent']) {
      if (!NUMBER_ID.test(args[options.get(flag)] ?? '')) throw Error('待审回复需要数字 oid、root 和 parent');
    }
    const message = args[options.get('message')]?.trim();
    if (!message || message.length > 500) throw Error('待审回复正文需要 1–500 字');
  }
  return dry ? 'dry' : go ? 'go' : 'read';
}

export function prepareInvocation(parameters) {
  if (!parameters || typeof parameters !== 'object' ||
      Object.keys(parameters).some(key => !['argv', 'input'].includes(key))) throw Error('参数需要 argv 和可选 input');
  const { argv, input } = parameters;
  if (!Array.isArray(argv) || argv.length < 1 || argv.length > 80 ||
      argv.some(arg => typeof arg !== 'string' || !arg.length || arg.includes('\0')) ||
      JSON.stringify(argv).length > 16_000) throw Error('argv 需要 1–80 个非空字符串');
  const [command, subcommand] = argv;
  // life invokes a second CLI for leased reads. Validate its argv with the same rules.
  if (command === 'life' && subcommand === 'activity-read') {
    const [, , lease, nestedCommand, ...nestedArgs] = argv;
    if (!lease || lease.startsWith('-') || !['feed', 'debrief', 'comments', 'search'].includes(nestedCommand) || input !== undefined) {
      throw Error('自主活动需要有效令牌与白名单读取命令');
    }
    validateArgs(nestedArgs, commands[nestedCommand]);
    return { argv: [...argv], mode: 'read' };
  }

  const commandSpec = owns(commands, command);
  const spec = commandSpec?.sub ? owns(commandSpec.sub, subcommand) : commandSpec;
  if (!spec) throw Error('该命令或子命令需要在设置页或人工 CLI 中操作');
  const offset = commandSpec.sub ? 2 : 1;
  const args = argv.slice(offset);
  const { positions, options } = validateArgs(args, spec);
  const mode = spec.write ? accessMode(command, subcommand, options, args, positions) : 'read';
  const fileIndex = typeof spec.file === 'number' ? positions[spec.file] : options.get(spec.file);
  if (fileIndex !== undefined) {
    if (args[fileIndex] !== '-' || typeof input !== 'string' || !input || Buffer.byteLength(input) > 128_000) {
      throw Error('用 - 标记本地文件参数，并在 input 提供不超过 128 KB 的内容');
    }
    if (spec.input === 'json') {
      try { JSON.parse(input); } catch { throw Error('input 需要有效的 JSON 文本'); }
    }
  } else if (input !== undefined) {
    throw Error('这个命令不需要 input');
  }
  if (command === 'dynamic' && subcommand === 'post' && !options.has('draft')) throw Error('公开动态需要已定稿的 --draft');
  if (command === 'dm-batch' && mode !== 'read' && options.has('file') === options.has('resume')) throw Error('--file 和 --resume 需要二选一');
  if (command === 'life' && subcommand === 'context' && args[1] !== 'public-recommendation') throw Error('仅开放浏览用的 public-recommendation 上下文');
  if (command === 'ai-share' && !BV.test(args[0])) throw Error('需要有效 BV 号');
  if (command === 'watch-video' && (!BV.test(args[positions[0]]) ||
      (positions.length === 2 && !/^[234]x[234]$/.test(args[positions[1]])))) {
    throw Error('请提供 BV 号及可选网格规格，例如 3x3');
  }
  if (command === 'comment' && options.has('referer')) {
    if (!/^https:\/\/(?:www\.bilibili\.com\/opus\/|t\.bilibili\.com\/)\d+\/?$/.test(args[options.get('referer')])) throw Error('referer 需要 B 站动态原帖 URL');
  }

  const translated = [...argv];
  const pic = options.get('pic');
  let imageHash;
  if (pic !== undefined) {
    const ref = args[pic];
    if (!ref.startsWith('sticker:') || ref.length > 100) throw Error('--pic 使用 stickers get 查到的 sticker:<ID>');
    const sticker = getSticker(ref.slice(8));
    translated[pic + offset] = sticker.path;
    imageHash = createHash('sha256').update(readFileSync(sticker.path)).digest('hex');
  }
  if ((command === 'debrief' || command === 'round') && !options.has('json')) translated.push('--json');
  if (command === 'debrief' && !['no-frames', 'grid', 'tile'].some(flag => options.has(flag))) {
    translated.push('--no-frames');
  }

  const phaseFlag = '--' + mode;
  const key = mode === 'read' ? null : createHash('sha256')
    .update(JSON.stringify([argv.filter(arg => arg !== phaseFlag), input, imageHash]))
    .digest('hex');
  return {
    argv: (mode === 'go' && (spec.stripGo || spec.proxyPreview)) ? translated.filter(arg => arg !== '--go') : translated,
    fileIndex: fileIndex === undefined ? undefined : fileIndex + offset,
    fileType: spec.input,
    input,
    mode,
    key,
    previewText: mode === 'dry' && spec.proxyPreview
      ? '[dry] 待审回复预览（尚未入队或通知）\n' + JSON.stringify(Object.fromEntries(Array.from(options, ([name, index]) => [name, args[index]]).filter(([name]) => name !== 'dry')))
      : null,
  };
}
