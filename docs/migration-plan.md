# dsh-bili-whale → Antigravity 插件改造规划

> 目标：把 DSH（cordis 进程内插件）改造成 Antigravity（agy）插件，**保留全部功能**：生物钟自动唤醒、自动刷视频（选片/字幕/抽帧/深读）、两本日记、心情与分享欲、记忆归纳、评论/私信/动态/补话/久未联系、监听回复、设置页、扫码登录、推送。

---

## 1. 现状结论（代码已确认）

| 层 | 与 DSH 的耦合 | 改造量 |
| --- | --- | --- |
| `tools/`（CLI + 数据层，~80% 代码） | **不调用任何宿主 API、不调用 LLM**。只依赖 `DSH_HOME` 路径、DSH/Electron 的 Node 定位（`DSH_NODE`、`dsh-runtimes`），以及 4 处 import `lib/` 的纯函数 | 小：路径与 Node 定位 |
| `behavior/*.md` | 纯提示词，无耦合 | 几乎为零 |
| `lib/`（宿主侧） | 全部宿主耦合都在这里 | **主要工作量** |

`lib/` 用到的 DSH 宿主能力（来自 [index.js](file:///g:/杂项/agy-bili-whale/lib/index.js#L166-L235)、[session-delivery.js](file:///g:/杂项/agy-bili-whale/lib/session-delivery.js#L70-L168)、[host-text-complete.js](file:///g:/杂项/agy-bili-whale/lib/host-text-complete.js)）：

| DSH 能力 | 用途 |
| --- | --- |
| 插件进程常驻 + Node 定时器 | 调度器：60s 主 tick、20s 私信轮询、30s 评论/@轮询、formation/affect/diary/social 工作器 |
| `ctx.sessionController.create/prompt` | 唤醒：建/续会话，把"人设+规范+记忆上下文+任务"作为一条消息投进去（`mode:'queue'`） |
| 会话文件 mtime（`sessions/**/session.v4.jsonl.zstd`） | 判断"她是否还在忙" |
| `ctx.llm.stream` + `agentDefaultModel` | 后台工作器的纯文本 JSON 补全（日记、心情、归纳、社交） |
| `ctx.webServer.register` + `connection` 信任栅栏 | 设置页后端 ~15 个 API |
| `ctx.slots`（React，DSH 模块加载器） | 设置页 UI「设置 → 养鱼」 |
| `ctx.effect` | 卸载清理 |

---

## 2. Antigravity 侧可用能力 → 映射

已在本机确认：插件可内置 **sidecar**（`plugins/<name>/sidecars/<id>/sidecar.json`），sidecar 是由 agy 托管、崩溃自动重启的**常驻进程**，可带 Web UI（侧栏面板），可用 `agentapi` 建会话/续会话/查状态。

| DSH 能力 | agy 替代 | 备注 |
| --- | --- | --- |
| 插件常驻进程 | **command sidecar**（`node main.mjs`，`restart_policy: always`） | 调度器原样跑在里面 |
| `sessionController.create` + `prompt` | `agentapi new-conversation` / `agentapi send-message <id>` | 走 `ANTIGRAVITY_AGENTAPI_EXE`，异步 spawn（不用 SDK 自带的 `execFileSync`，会阻塞调度器） |
| 会话 mtime 忙碌判断 | `agentapi get-conversation-metadata` → `runState` | 比 mtime 更准 |
| `ctx.llm.stream` | **待定，见决策 D1** | agy 没有给 sidecar 的"裸 LLM 补全"公开接口 |
| `webServer.register` + 信任栅栏 | `sidecar_sdk` 的 `SidecarApp.api()`（自带 token 校验，仅绑 127.0.0.1） | |
| `ctx.slots` 设置页 | sidecar Web UI（`has_web_ui` + `SIDECAR_UI_ENTRYPOINT_AUX_PANE`） | 侧栏「养鱼」面板 |
| 给 agent 的工具说明 + 规范 | 插件 `skills/bili-whale/SKILL.md`（引用 `behavior/`） | 不用 always-on rules，避免污染用户其他会话 |
| `ctx.effect` | 进程 `SIGTERM`/`exit` 清理 | |
| 桌面 Toast（AppID "DeepSeek Harness"） | 改 AppID；新增 `notify.type=agy`：向固定的"鲸鱼信箱"会话 `send-message` | 她在 agy 里直接跟你说话 |

---

## 3. 目标架构

```mermaid
flowchart LR
  subgraph Plugin["agy 插件 bili-whale（仓库根即插件根）"]
    SC["sidecar: whale<br/>main.mjs"]
    SK["skills/bili-whale/SKILL.md"]
    T["tools/bili.mjs CLI"]
    B["behavior/*.md"]
  end
  SC -->|"调度器 tick"| SCH["lib/scheduler.js（基本不动）"]
  SCH --> SHIM["lib/agy-host.js<br/>伪 ctx 适配层"]
  SHIM -->|"new-conversation / send-message"| AG["agentapi"]
  SHIM -->|"runState"| AG
  SHIM -->|"complete()"| LLM["LLM 提供者（D1）"]
  SC -->|"Web UI + /api/*"| UI["侧栏「养鱼」面板"]
  AG --> CONV["鲸鱼会话：browse-main / private-main / public-task"]
  CONV -->|"run_command"| T
  CONV -->|"按需读取"| SK
  T --> DATA[("WHALE_HOME 数据目录")]
  SCH --> DATA
```

**核心策略：伪 ctx 适配层（shim）**。新建 `lib/agy-host.js`，对 `scheduler.js` / `session-delivery.js` / workers 提供与 DSH 同形的 `ctx`：

- `sessionController.create({sessionId})`：只登记本地 UUID，不真正建会话（agentapi 建会话必须带首条消息）
- `sessionController.prompt({sessionId, content})`：查 `本地UUID → agy conversationId` 映射；无映射则 `new-conversation`（带 `--title`）并落盘映射，有映射则 `send-message --as-user`；会话被删时抛 `code:'session/not-found'`，复用现有的重建逻辑（[session-delivery.js#L158-L165](file:///g:/杂项/agy-bili-whale/lib/session-delivery.js#L158-L165)）
- `llm.stream` + `agentDefaultModel`：包装 D1 选定的提供者，保持 `text-delta / finish` 流协议，[host-text-complete.js](file:///g:/杂项/agy-bili-whale/lib/host-text-complete.js) 零改动
- `webServer.register`：转成 `SidecarApp.api()`，把 `(req,res)` 风格 handler 适配成 SDK 的 `(data) => result`
- `connection`：恒定可信（SDK 已校验 token）
- `effect`：注册到进程退出清理

这样 `scheduler.js`（804 行）、`session-delivery.js`、四个 worker 只需改**忙碌判断**和**路径**两处，回归风险最低。

---

## 4. 分阶段计划

### P0 平台验证（先做，决定后面能不能这么走）
写一个一次性的最小 sidecar，逐项验证并记录结论：

1. sidecar 进程拿得到 `ANTIGRAVITY_AGENTAPI_EXE`、`ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_SIDECAR_WEB_PORT`、`ANTIGRAVITY_EXECUTABLE_DATA_DIR`
2. `new-conversation` 返回的 JSON 结构（拿到 conversationId）；`projectId` 怎么配（sidecar 在 `config.json` 里的 `projectId`）
3. `send-message` 带/不带 `--as-user` 的区别：会不会触发新一轮、会话正在运行时是否排队（对应 DSH 的 `mode:'queue'`）
4. `get-conversation-metadata` 的 `runState` 字段
5. **无人值守权限**：sidecar 建的会话里 `run_command node .../bili.mjs` 会不会被自动拒绝；`sidecar.json` 里的 `agent_permissions.access_grants` 对 command sidecar 是否生效
6. `sidecar.json` 的 `args/env` 能不能用 `${PLUGIN_ROOT}`（决定怎么定位仓库根）
7. 会话里 `read_file` 看抽帧九宫格图片是否正常

> [!IMPORTANT]
> 第 5 条若不通过，退路是加一个插件内 MCP 服务器 `bili`，暴露单个工具 `bili(argv[])` 包装 `tools/bili.mjs`，权限改授 `mcp(bili-whale_bili/bili)`。规划里把它列为可选件。

### P1 插件骨架 + 去 DSH 化（tools 层）
- 仓库根新增 `plugin.json`、`assets/logo.svg`；安装方式：把仓库 junction 到 `~/.gemini/config/plugins/bili-whale`（或 `plugins.json` 声明路径）
- `tools/lib/paths.mjs`：`DSH_HOME` → `WHALE_HOME`（默认值见 D2），`DSH_HOME` 仍作兼容回退；`dshPath` 保留别名
- `tools/lib/runtime.mjs` / `nodebin.mjs`：删除 Electron/`dsh-runtimes` 探测，sidecar 下 `process.execPath` 就是真 Node
- 把被 `tools/` 引用的 4 个纯函数模块（`night-trigger`、`scheduler-health`、`delivery-state`、`qr`）留在 `lib/`（不移动，避免破坏 import），仅改路径来源
- 品牌文案：`selftest`/`deps` 提示、Toast AppID、`user-agent: dsh-recon`
- 删除 `cordis.patch.yml`、`package.json` 的 `dsh` 字段和 `exports`

### P2 宿主适配层 + 调度器迁移
- 新建 `lib/agy-host.js`（第 3 节的 shim）和 `lib/agentapi.js`（异步 spawn、超时、JSON 解析、错误码归一）
- 新建 `sidecars/whale/sidecar.json` + `main.mjs`：构造 shim ctx → 调用原 `lib/index.js` 的 `apply(ctx)` → `app.run()`
- `scheduler.js#L151-L199`：mtime 扫描换成 `runState` 查询（保留 90s 冷却语义）
- 会话工作目录：沿用 `WHALE_HOME/whale-work`，作为建会话的 workspace
- 会话标题：`🐋 浏览` / `🐋 私信` / `🐋 回复 <taskId>`，便于在会话列表里识别、归档

### P3 后台工作器的 LLM 来源（按 D1 实现）
- 新建 `lib/llm-provider.js`，实现 `stream()` 协议；配置项 `llm.{type, baseUrl, model, apiKeyEnv}` 写进设置页
- 凭据同 B 站 cookie 的做法：单独文件、不回显、不进日志

### P4 设置页迁到 sidecar 侧栏
- `client.js` 只用 `createElement`（无 JSX），方案：vendored React UMD + 一个 `require` 垫片 + 把 `slots.register` 换成直接 `render` 到根节点；API 基址改为 sidecar 相对路径，请求头带 `x-sidecar-token`（`preload.js` 提供）
- DSH 主题变量 `--dsw-alias-*` 映射到 agy 宿主变量（`--color-background-primary` 等）
- 扫码登录：二维码渲染逻辑不变（纯前端 + 内置 qrcode）
- 新增状态卡片：sidecar 健康、下次醒来时间、当前鲸鱼会话链接

### P5 Agent 侧：技能与提示
- `skills/bili-whale/SKILL.md`：CLI 用法速查（来自 `behavior/tools.md`）、两段式写操作、规范索引；`behavior/` 原样保留，SKILL 以相对路径引用
- 人设/规范/记忆上下文仍由 `session-delivery` 拼进每条投递消息（逻辑不变），不依赖 always-on 规则
- 可选：`hooks.json` 的 `SessionStart`：仅当 `conversationId` 在鲸鱼会话登记表里时注入"先读 SKILL"提示
- `sidecar.json` 的 `agent_permissions`：按 P0 结论授予 `command(node <root>/tools/bili.mjs)`、`read_file(<WHALE_HOME>)`、`write_file(<WHALE_HOME>/whale-work)` 等最小集合

### P6 推送、迁移、文档、测试
- `notify.mjs` 新增 `agy` 类型（向"鲸鱼信箱"会话发消息）
- 新增 `life import-dsh`：从 `~/.dsh` 一次性复制配置、`whale-life/`、监听游标到新目录（只复制、不删原件，可重复执行）
- 改 `README.md` / `CLAUDE.md` 安装与排障章节
- 测试：`verify-*.mjs` 里的 `DSH_HOME` 换成 `WHALE_HOME`；`check-release.mjs` 加 `plugin.json`、`sidecars/` 检查；新增 `scripts/verify-agy-host.mjs`（用假的 agentapi 可执行文件测 shim 的建会话/续会话/not-found 重建/忙碌判断）

### P7 端到端验收
| 功能 | 验收方法 |
| --- | --- |
| 自动唤醒 | 设一个 3 分钟后的时间窗，`night status` 显示已执行，会话列表出现 `🐋 浏览` |
| 自动刷视频 | 该会话内依次调用了 feed → debrief（含抽帧看图） |
| 写日记 | `life diary-status` 游标前进，`whale-diary.md` 有新条目 |
| 心情/分享欲/归纳 | `life affect-status` 有变化，formation 有提交记录 |
| 说话 | 用测试号走一次 `comment --dry/--go` + `check-comment` 回读；私信补话 |
| 监听 | 给鲸鱼号发私信，20s 内 `🐋 私信` 会话收到投递并回复 |
| 设置页 | 侧栏面板保存配置后下一 tick 生效；扫码登录成功 |
| 离线回归 | 全部 `verify-*.mjs` + 新增 `verify-agy-host.mjs` 通过 |

---

## 5. 需要老大拍板的决策

**D1 后台工作器用哪个模型**（日记/心情/归纳/社交，每天几十次短 JSON 调用）
- A（推荐）OpenAI 兼容 API（DeepSeek / Gemini OpenAI 兼容端点 / 其他），自填 key。快、便宜、输出可控，和原来"宿主默认模型直出 JSON"最接近
- B 不要 key：每次开一个隐藏 agy 会话（`flash_lite`）让它把 JSON 写到文件再读回。慢（几十秒/次）、会话列表会被刷屏、模型可能乱调工具，只适合当兜底
- 可以 A 为主、B 兜底

**D2 数据目录**
- A（推荐）新目录 `~/.bili-whale/`（`WHALE_HOME` 可覆盖），提供 `life import-dsh` 一键导入；DSH 版和 agy 版可以同时存在、互不踩
- B 直接沿用 `~/.dsh/`：零迁移，但两边同时运行会抢同一份游标和额度

**D3 原仓库怎么处理**
- A（推荐）原地改造成纯 agy 插件（当前目录名就是 `agy-bili-whale`）
- B 双宿主兼容（保留 DSH 入口，加 agy 入口），维护成本高

> [!WARNING]
> 平台层面的已知风险：sidecar 默认关闭，装好后需要老大手动在 Automations/Sidecar 面板里启用并指定 project；无人值守会话对未授权命令会自动拒绝，P0 第 5 条必须先过。
