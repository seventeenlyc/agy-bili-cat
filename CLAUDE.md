# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

**agy-bili-whale**（插件 ID `bili-whale`，展示名「Bili Cat · 养猫」）是一个 Antigravity 插件，由 `dsh-bili-whale` 迁移改造而来，模拟一只 B 站账号的"小猫"，具备持续浏览、动态记忆、自我归纳、心情与分享欲的独立后台流程。核心特点：
- **数据完全本地**：账号凭据存储在 `~/.bili-ai/credentials.json`，不外传
- **有证据的记忆**：每条记忆和行为都带来源事件与可核查引用
- **模块化架构**：宿主侧（lib/ + sidecars/）处理调度和设置，受控 MCP 层（mcp/）与工具侧（tools/）处理 API 和数据层

## 环境和依赖

- **Node.js**：`^22.13.0 || >=23.4.0`（推荐 Node 24 LTS）
- **ffmpeg**（可选）：用于视频抽帧、音频分析和运动检测
- **安装**：在仓库根目录运行 `npm run install:agy -- --validate`。在 Antigravity 的 Automations / Sidecars 启用 **Bili Cat (养猫)**、选择项目并审核 MCP 授权。

### 快速自检

```bash
node tools/bili.mjs deps        # 检查 cookie / ffmpeg / Node / 数据目录
node tools/bili.mjs selftest    # 检查配置、登录态、调度器、日记状态
```

## 核心架构

### 文件结构

```
lib/                      # 宿主侧（Antigravity Sidecar）
  ├─ index.js            # 插件入口、设置页路由、依赖体检
  ├─ client.js           # 前端：设置页表单 UI
  ├─ scheduler.js        # 生物钟：按作息自动醒来、触发任务
  ├─ auth.js             # B 站登录（扫码 + cookie 存储）
  ├─ credentials.js      # 凭据管理（单独文件、不回显）
  ├─ *-worker.js         # 后台工作器（日记、心情、记忆、社交等）
  └─ *.js                # 配置读写、送达状态、会话管理等

tools/                    # 工具侧（CLI）
  ├─ bili.mjs            # 统一入口，分发到 commands/ 或 verify/
  ├─ lib/                # 数据层：B 站 API、文件 I/O、配置读写
  ├─ commands/           # 命令实现：看、听、选片、记忆、生活
  ├─ verify/             # 只读验证：复核评论、查动态、导出线程
  └─ local/              # 本地脚本：批量处理、测试工具

behavior/                 # 场景规则（给 agent 看的行为规范）
  ├─ BEHAVIOR.md         # 索引与公共规则
  ├─ common.md           # 共有场景（人设、语气、态度）
  ├─ private-*.md        # 私信规则
  ├─ public-*.md         # 公开发言规则
  ├─ diary.md            # 日记规则
  └─ *.md                # 其他场景

tests/                    # 离线回归测试
scripts/verify-*.mjs      # 完全离线的单元测试
```

### 三层关键概念

1. **凭据与配置分离**
   - 凭据：`~/.bili-ai/credentials.json`（B 站 cookie，单独存储，不回显）
   - 配置：`~/.bili-whale/bili-whale.config.json`（用户偏好、时间窗、选片参数等）

2. **后台工作器（lib/ 中的 *-worker.js）**
   - `diary-worker.js`：从事件流生成两本日记（公开与私人）
   - `affect-worker.js`：分析情绪与分享欲变化
   - `formation-worker.js`：从经历归纳成记忆条目
   - `social-worker.js`：处理评论、私信、动态的发送与回读

3. **生物钟与调度（scheduler.js）**
   - 按配置的时间窗随机醒来
   - 一次典型的"夜晚"：读日记 → 选片 → 粗看 → 深读 → 记日记 → 分享
   - 调度健康状态写入 `~/.bili-whale/whale-scheduler.json`（`lastTickAt` 判据）

## 常用命令

### 开发与测试

```bash
# 运行完整的离线回归测试（无需 B 站凭据或网络）
npm run verify:offline

# 跨版本回归（需要 ffmpeg + Node 依赖）
node --unhandled-rejections=strict scripts/verify-79-81-85.mjs

# 发版完整性校验
node --unhandled-rejections=strict scripts/check-release.mjs
node --unhandled-rejections=strict scripts/check-release.mjs <release.zip>
```

### 浏览与选片

```bash
# 只读：按新鲜度选片、看热评、音频/运动分析
node tools/bili.mjs feed <BV> [--n 6] [--per 2]
node tools/bili.mjs debrief <BV> [--bucket 30] [--top 5] [--grid 3x3] [--no-frames]
node tools/bili.mjs subtitles <BV> [--lan ai-zh] [--all-pages]
node tools/bili.mjs audio --bvid <BV> [--top 5] [--json]
node tools/bili.mjs motion --bvid <BV> [--top 5] [--json]
node tools/bili.mjs comments <BV> [--ps 20] [--sort hot|time]

# 本地批量脚本
node tools/local/round.mjs --n 6 --dry|--no-frames
node tools/local/batch-debrief.mjs <BV...> [--concurrency 2]
```

### 发言与记忆

所有写操作采用**两步式**：
```bash
# 第一步：--dry（只打印）
node tools/bili.mjs comment <BV> --message "…" --dry

# 第二步：确认无误后 --go（真的发）
node tools/bili.mjs comment <BV> --message "…" --go

# 第三步：发后必须复核
node tools/bili.mjs check-comment <rpid>
```

### 记忆与生活

```bash
# 查看记忆与心情状态
node tools/bili.mjs memory search <词…> [--limit 20]
node tools/bili.mjs life affect-status
node tools/bili.mjs life diary-status

# 日记操作
node tools/bili.mjs diary show [--private]
node tools/bili.mjs life diary-render

# 生物钟调试
node tools/bili.mjs night plan                # 今晚会不会醒 + 时间戳
node tools/bili.mjs night status              # 计划与实际运行
```

## 关键设计模式

### 1. 事件驱动的日记与记忆

- **事件来源**：观看视频 (`video-read`)、收到消息 (`received`)、发言 (`sent`)、动态 (`activity-result`)
- **日记工作器**：从事件流派生 Markdown 两本（`whale-diary.md` + `whale-diary-private.md`）
- **归纳工作器**：从公开来源的事件批量归纳成"记忆条目"，带引用片段

### 2. 两次确认的写操作安全

所有发言操作都是强制两步式：
1. `--dry`：只打印请求内容，不调用 API
2. `--go`：真的发送，然后强制复核 (`check-comment`/`thread`/`watch`)

### 3. 分离可见性与行为规则

- **behavior/ 中的规则文件**：给 agent 看的场景规范（人设、语气、表达建议）
- **代码中的配置**：账号级硬约束（频率限制、额度、时间窗、风险应对）
- 修改规则只需编辑 `.md`，下次任务自动生效

### 4. 本地优先，网络最小化

- 凭据、日记、记忆都在本地，不依赖云服务
- API 调用由统一的 `guardedFetch`（`tools/lib/traffic.mjs`）管理，遇到频率限制自动退避
- 离线回归测试完全不需要真实账号

## 文件读写约定

### 配置文件

- `~/.bili-whale/bili-whale.config.json`：用户配置、偏好、时间窗（LISTEN_DEFAULTS + LIFE_DEFAULTS）
- `~/.bili-ai/credentials.json`：B 站 cookie 和访问令牌（**永远不回显**）
- `~/.bili-whale/whale-life/<账号指纹>/`：记忆库、事件流、日记文件（`whale-diary.md` + `whale-diary-private.md`）

### 临时与缓存

- `~/.bili-whale/whale-scheduler.json`：调度器健康检查（`lastTickAt` 是判据）
- `~/.bili-whale/whale-listen.json`：监听游标（上次读到的评论/私信位置）
- `~/.bili-whale/shots/video/<bvid>-<cid>.mp4`：抽帧缓存、封面、字幕

### 代码中的常量

- `LIFE_DEFAULTS`（tools/lib/life-config.mjs）：心情半衰期、记忆批量大小、日记文件路径
- `LISTEN_DEFAULTS`（tools/lib/config.mjs）：作息窗、跳过概率、选片参数
- `CHAT_DEFAULTS`（tools/lib/chat-config.mjs）：私信额度、补话冷却、主动动态规则

## 场景规范（behavior/ 文件）

每个命令或任务会读取对应的规则文件（如 `private-reply.md` 给私信模板，`public-comment.md` 给评论建议）。修改规则时：
1. 编辑对应的 `.md` 文件
2. 下次任务自动生效（无需重启）
3. 通过 `node tools/bili.mjs behavior read <章节>` 验证

规则只是**参考与建议**，代码中的硬约束（频率、额度、时间）才是强制的。

## 迁移与版本升级

### DSH 数据导入

暂停旧端调度后运行 `node tools/bili.mjs life import-dsh --dry` 查看清单，再移除 `--dry` 执行复制。默认来源为 `~/.dsh`，目标使用 `WHALE_HOME` 或 `~/.bili-whale`。已有目标条目会被跳过。确认 `toolsPath` 和 `home` 适合新宿主，之后启用 Sidecar。

### 旧版本日记迁移

旧版本的"手写日记"不会被自动覆盖。可选操作：

```bash
# 备份旧日记进 archive 文件夹（字节不变，可重复执行）
node tools/bili.mjs life migrate --apply

# 把想保留的句子写成 observed 事件（进长期记忆）
node tools/bili.mjs life observe observe.json --origin=legacy-unverified

# 把旧日记段落导入新日记
node tools/bili.mjs life diary diary-import.json
```

### 升级流程

1. 替换源码目录（或 `git pull`）
2. 运行 `npm run install:agy -- --validate`，重载 Antigravity Sidecar
3. 配置、凭据、日记数据都不会被动

## 安全与权限

### 核心原则

1. **凭据隔离**：cookie 存在单独的 `credentials.json`，永不回显、永不写日志
2. **离线优先**：测试用夹具模拟 API，不需要真实账号
3. **显式确认**：写操作必须 `--dry` 再 `--go`，之后必须复核
4. **一次一条**：不支持批量定时、多房间铺量
5. **平台尊重**：遇到 10031/12051/12015（频率限制）立刻退避并报备

### 权限模型

- 读操作（浏览、查询、分析）：无限制
- 写操作（评论、私信、动态）：强制两步式 + 账号级配额
- 删除操作（删评论、删动态）：完全禁用（防误操作）

## 常见问题排查

| 问题 | 排查命令 |
|-----|--------|
| 插件安装后设置页没反应 | `node tools/bili.mjs selftest` 看配置/登录态；确认 `~/.bili-whale/whale-scheduler.json` 的 `lastTickAt` 在增长 |
| "她"一直不说话 | `node tools/bili.mjs life affect-status` 看心情/分享欲/话题数；`node tools/bili.mjs quota status` 看额度 |
| 后台模型或信箱不可用 | 检查 Sidecar 是否启用，模型基址/模型名/API Key 是否已配置，信箱会话 ID 是否有效 |
| 二维码生成失败 | `node tools/bili.mjs deps` 会给出具体原因；已内置 QR 编码器 |
| 评论或私信发不出去 | `node tools/bili.mjs traffic` 查看请求保护状态；遇到频率限制会自动退避 |
| 视频不能抽帧 | 安装 ffmpeg；或在命令中加 `--no-frames`；或设置里关掉"画面通道" |

## PR 与提交规范

- **提交前**：说明改了什么、为什么、怎么验的（贴命令与输出）
- **不要提交**：账号凭据、`whale-life` 数据、抽帧缓存、个人日记
- **行为规范**：修改 `behavior/` 时先读 `behavior/BEHAVIOR.md`
- **测试通过**：运行完整的离线回归（见"开发与测试"部分）
- **Co-Author 属性**：提交末尾添加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`

## 相关文档

- [README.md](README.md)：功能介绍、安装、使用指南
- [behavior/BEHAVIOR.md](behavior/BEHAVIOR.md)：场景规范索引
- [LIFE-STATE-CONTRACT.md](LIFE-STATE-CONTRACT.md)：事件、记忆、日记的数据契约
- [NOTICE.md](NOTICE.md)：依赖声明与开源协议
