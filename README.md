<p align="center">
  <img src="assets/logo.svg" alt="Bili Cat Logo" width="120" height="120" />
</p>

<h1 align="center">Antigravity B 站养猫插件（agy-bili-whale）</h1>

<p align="center">
  一只住在 <strong>Antigravity</strong> 里的 B 站小猫 —— 按作息自己醒来刷片、写两本日记、归纳长期记忆、维护有证据的心情与分享欲。
</p>

---

她会按自己的作息醒来，挑视频、读字幕、用 Gemini 直接理解视频画面和音轨，把有来源的发现写进两本日记，把真正值得的内容分享给你；
她有一套会自我归纳的长期记忆、一套会被真实经历推动的心情与分享欲，也会在你聊过之后补上一句、在你久未出现时主动敲你。

- **不是「定时发评论的机器人」**：没有素材就不说话，判断不了就不发
- **不是「聊天窗口套壳」**：她的浏览、记忆、心情、日记、分享都由独立的 **Antigravity Sidecar** 或 **agy CLI 常驻进程**调度
- **不是黑盒**：每条记忆、每个话题、每次发言都带来源事件与可核对的引用

> 插件完全运行在你自己的机器上，B 站登录凭据与模型 API Key 仅落在本机 `~/.bili-ai/`，不上传任何第三方服务器。
>
> **命名与兼容说明**：本项目由上游 [dsh-bili-whale](https://github.com/Alterssss/dsh-bili-whale)（原「养鱼」）迁移并重构至 Antigravity，主题焕新为「**养猫**」。为保持与既有配置、记忆库和 MCP 授权完全兼容，底层插件标识与数据目录仍保留 `bili-whale` / `~/.bili-whale`。

---

## 目录

- [能力总览](#能力总览)
- [安装与启用](#安装与启用)
- [第一次配置](#第一次配置)
- [侧栏「养猫」面板](#侧栏养猫面板)
- [她会怎么过日子](#她会怎么过日子)
- [记忆、心情与分享欲](#记忆心情与分享欲)
- [两本日记](#两本日记)
- [主动联系你](#主动联系你)
- [专属猫猫表情包](#专属猫猫表情包)
- [命令行工具与 MCP 入口](#命令行工具与-mcp-入口)
- [数据与文件位置](#数据与文件位置)
- [安全约定](#安全约定)
- [常见问题](#常见问题)
- [开发与贡献](#开发与贡献)
- [致谢与许可](#致谢与许可)

---

## 能力总览

### 她会看

| 能力 | 说明 |
| --- | --- |
| 选题 | `feed` / `discover` 按你配置的口味捞候选，排除看过的、评论过的、不喜欢的 |
| 读文字 | `subtitles` 拉官方字幕（WBI 签名、带时间戳、支持多分 P 采样）、`comments` 读热评 |
| 原生视频理解 | `watch-video <BV>` 下载第一分 P 的 MP4，Gemini 通过 Antigravity 的 `read_file` 读取画面和音轨 |
| 听与动 | `audio` 分析 EBU R128 响度曲线与变响点，`motion` 分析画面运动强度与静止段 |
| 视频深读 | `debrief --no-frames` 收集封面、简介、字幕、弹幕热区和热评，选中的视频再调用 `watch-video` |
| 找片流水线 | `round` / `batch-debrief` + `tools/local/` 下的选片、并发深读、标签统计与相关推荐 |

### 她会记

- **长期记忆**：从真实经历（收到的话、看过的视频、发过的言）归纳成有来源的记忆，带逐字引用，可审计
- **动态记忆**：记忆区分类型、可见性、适用场景、召回开关与生命周期（当前 / 近期 / 情景 / 稳定偏好 / 理解）
- **有界上下文**：每次只按场景检索需要的片段，不把整本日记硬塞进 prompt
- **跨会话续接**：`🐱 浏览`、`🐱 私信`、`🐱 回复` 各自持久映射，重启后接着聊；记忆与日记全程共享

### 她会过日子

- **生物钟**：按配置的时间窗随机挑时刻醒来，不卡整点，有随机开摆跳过浏览的权利
- **心情**：被真实经历推动（发现好片、被理解、受挫…），按半衰期自然衰减
- **分享欲**：遇到值得分享的内容会累积话题、推高分享欲；发完还会做话题覆盖核对
- **两本日记**：一本公开写给你看，一本私人留给自己
- **自主活动**：主动浏览、公开动态、主动私信（补话 / 久未联系）

### 她会说话

| 出口 | 说明 |
| --- | --- |
| 公开评论 | 点赞 / 收藏 / 评论，可 @ 你；带评分卡、理由与匿名可见性回读 |
| 二级回复 | `comment --root/--parent`；别人找你时先进入待审核队列 |
| 主人私信 | 只发主人、必须互关；支持多段私信与图文私信 |
| 动态 | 纯文字 / 图文动态，可编辑；可 @ 提及 |
| 表情包 | 内置 15 张专属猫猫表情包，按情绪与场景选图（私信、评论均可带图） |
| 推送 | 报备与日记摘要走 `notify`：Antigravity 小猫信箱 / 桌面通知 / B 站私信 / Webhook / 自定义命令 |

---

## 安装与启用

**环境要求**：Antigravity；Node.js `^22.13.0 || >=23.4.0`（推荐 Node 24 LTS）；完整 MP4 可直接读取。裁剪片段、手动生成九宫格或单独分析影音时需要 `ffmpeg`。

```powershell
git clone https://github.com/seventeenlyc/agy-bili-whale.git
cd agy-bili-whale
npm run install:agy -- --validate
```

然后把仓库自带的猫猫表情包复制到运行时目录（可选，不复制则关闭配图能力）：

```powershell
New-Item -ItemType Directory -Force "$HOME\.bili-ai\stickers" | Out-Null
Copy-Item .\stickers\index.json "$HOME\.bili-ai\stickers\" -Force
Remove-Item "$HOME\.bili-ai\stickers\small" -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item .\stickers\small "$HOME\.bili-ai\stickers\small" -Recurse -Force
```

安装完成后先跑一次体检：

```powershell
node tools/bili.mjs deps      # 检查 cookie / ffmpeg / Node / 数据目录
node tools/bili.mjs selftest  # 检查配置、登录态、调度器、日记状态
```

重新打开 Antigravity：
1. 在 **Automations / Sidecars** 启用 **Bili Cat (养猫)**，选择项目并审核受控权限 `mcp(bili-whale_bili/bili)`
2. 从侧栏打开 **养猫** 控制面板
3. 小猫会话中会通过预授权的 `bili-whale_bili/bili` MCP 工具与 `skills/bili-whale/SKILL.md` 规范执行操作

**升级**：拉取最新源码后重新运行 `npm run install:agy -- --validate`，再在 Antigravity 重载 Sidecar（或重启 CLI 常驻服务）。运行数据位于 `~/.bili-whale`（可用 `WHALE_HOME` 指定），升级不会覆盖配置、凭据与记忆。

### 在服务器使用 agy CLI

在无桌面环境的服务器上，可以用同一个系统用户安装 Node.js、`agy` 和本插件。先在 SSH 终端运行一次 `agy` 完成 Google 登录（见 [Antigravity CLI 登录说明](https://antigravity.google/docs/install?tab=cli)），再在仓库根目录执行：

```bash
npm run install:agy -- --validate
node tools/whale-host.mjs check
node tools/whale-host.mjs login
```

- `check` 会通过真实 `agy` 会话执行一次只读 MCP 调用，验证插件和权限已就绪。
- `login` 会在当前终端显示 B 站二维码，请用养猫号扫码（同一系统用户已有登录态可跳过）。交互使用时，打开 `agy` 并输入「用 bili-whale 查看小猫今天的日记」，按 CLI 提示授权 `bili-whale_bili/bili`。
- 第一次配置可参照 `tools/templates/config.example.json` 编辑 `~/.bili-whale/bili-whale.config.json`。扫码会自动保存 `self`，请再补全 `owner.mid`（你的 B 站 UID）、`owner.name`（昵称）与作息。若自定义数据目录，请在扫码、配置、运行与运维命令中使用同一个绝对路径 `WHALE_HOME`。
- 后台归纳、日记、心情与社交使用配置中的 `llm`。使用 Antigravity 内置模型时填写 `{"type":"antigravity"}`，可用 `model` 指定 `agy models` 列出的模型 ID。使用外部模型时可填写 `{"type":"gemini","model":"你的模型名","apiKeyEnv":"WHALE_BG_GEMINI_KEY"}`。Anthropic 用 `type: "anthropic"`，OpenAI 兼容用 `type: "openai-compatible"` 并填写 `baseUrl`。小猫浏览与回复会话可通过 `WHALE_AGY_MODEL` 单独指定模型。`WHALE_AGY_BIN` 可为两类任务指定 `agy` 可执行路径。

```bash
node tools/bili.mjs session
node tools/bili.mjs night plan
node tools/whale-host.mjs run
# 在同一系统用户的另一个终端检查 lastTickAt
node tools/whale-host.mjs status
```

- `run` 为前台常驻进程，可交给 `systemd` 等进程管理器托管。配置同一系统用户、正确的 `HOME` 和包含 Node.js 与 `agy` 的 `PATH`。选择外部后台模型时可从服务环境注入 API Key。按 `Ctrl+C` 或发送 `SIGTERM` 停止。
- 每个数据目录只能运行一个调度宿主（内置调度锁防双开）；复用桌面数据目录前，请先在 Antigravity 桌面端停用对应 Sidecar。CLI 会话 ID 单独保存在 `whale-agy-cli-sessions.json`，配置、日记与记忆沿用原目录。
- 需要「小猫信箱」时，用同一用户运行 `agy --print='这是小猫信箱，请回复 OK。' --output-format=json`，将返回的 `conversation_id` 填入 `notify.conversationId` 并将 `notify.type` 设为 `agy`。启动 `run` 后用 `node tools/bili.mjs notify --test --dry` 预览，再换成 `--go` 发送。

### 从 DSH（旧版养鱼）迁移

先暂停 DSH 里的旧调度，再在 Antigravity 启用 Sidecar 前运行：

```powershell
node tools/bili.mjs life import-dsh --dry
node tools/bili.mjs life import-dsh
```

命令默认从 `~/.dsh` 复制配置、作息、评论监听游标和 `whale-life/`（`--from <绝对路径>` 可指定旧目录）；重复执行会自动跳过目标中已存在的条目。B 站凭据与私信游标继续沿用同一用户的 `~/.bili-ai/`。首次启动前请核对导入配置中的 `toolsPath` 与 `home` 字段。

---

## 第一次配置

打开侧栏 **养猫** 面板，按顺序完成以下几步即可开养：

1. **扫码登录**：进入「角色与账号」→ 扫码，登录你要养的那个 B 站号
2. **填主人**：填入你的 B 站 UID 与昵称（她只认这个号是主人）
3. **写人设**：按需编辑 `~/.bili-ai/persona.md`（独立生效，不污染你其他 Antigravity 会话）
4. **填口味**：添加爱看的关键词与不想看的屏蔽词
5. **定作息**：设置一个或多个时间窗（例如 `04:06–04:09`）与每窗醒来次数
6. **选分享出口**：主人私信或公开评论 @ 你
7. **开监听**（可选）：评论回复监听、主人私信监听
8. **配置后台工作器模型**：在「后台工作器模型」选择 **Antigravity 内置**、**OpenAI 兼容**、**Anthropic Messages** 或 **Gemini 原生 API**。内置模式复用本机 `agy` 的 Google 登录，模型 ID 可留空。外部模式填写模型名并保存，再填写 API Key，也可通过 Sidecar 环境变量提供。
9. **手工验证**：运行 `node tools/bili.mjs night plan` 确认今晚唤醒计划

---

## 侧栏「养猫」面板

面板顶部实时展示 Sidecar 在线态、调度器心跳、下次唤醒时间与最近的小猫会话（可一键跳转打开），常用设置分为以下几组：

| 分组 | 内容 |
| --- | --- |
| **运行状态** | Sidecar 在线态、调度器状态、下次唤醒计划、最近 / 历史小猫会话快捷入口 |
| **她是谁** | 名字、怎么称呼你、自称、专属人设正文（`~/.bili-ai/persona.md`） |
| **你（主人）** | 主人的 UID / 昵称、她的 UID / 昵称与 B 站扫码登录 |
| **口味** | 爱看的关键词、不想看的词 |
| **作息** | 时间窗、跳过概率、每轮候选条数 |
| **日记与推送** | 是否推送公开日记、推送渠道（支持 **Antigravity 小猫信箱** / 桌面通知 / B 站私信 / Webhook / 自定义命令） |
| **后台工作器模型** | Antigravity 内置模型或外部模型（OpenAI 兼容 / Anthropic / Gemini） |
| **工具链** | 工作目录、工具路径与一键体检 |

> **后台模型说明**：内置模式通过 `agy` 执行单轮文本补全，消耗 Antigravity 账号的模型额度。留空沿用 CLI 当前模型，指定模型时可用 `agy models` 查询 ID。Anthropic 与 Gemini 基址留空时使用官方接口，OpenAI 兼容服务需填写基址（如 `https://api.openai.com/v1`）。外部 API Key 按服务独立保存在本地，切回原服务可继续使用已保存的密钥。
>
> **配置「小猫信箱」**：先在 Antigravity 新建一个专门收通知的会话（例如命名为 **小猫信箱**），用 `agy conversations list` 拿到会话 ID，在「监听与通知」选择 **Antigravity 小猫信箱**、填入 ID 并点击 **发条测试** 即可。

---

## 她会怎么过日子

一次典型的唤醒轮次：

```
按生物钟醒来（新建或续接「🐱 浏览」会话）
  → 读两本日记（记得昨天想过什么）
  → 选题（按口味权重与新鲜度）
  → 粗看候选：字幕 / 简介 / 热评
  → 挑 2–3 条深读：用 Gemini 直接理解 MP4 的画面和音轨
  → 后台日记工作器写下今天的日记（公开 + 私人各一段）
  → 遇到真值得的：按规则发出（评论 / 私信 / 动态）
  → 通过小猫信箱或其他渠道向你报备
  → 收工继续睡觉
```

- **她有不看的权利**：`skipChance` 可配，今天懒得看也会老实写进日记并说明理由
- **条数与频次都有上限**：每轮候选、深读条数与每日分享额度全部受代码硬约束，撞到平台频控立刻退避并报备

---

## 记忆、心情与分享欲

三件事彼此独立，但全部源自**真实发生过的事件**：

```
真实经历（收到的消息 / 看过的视频 / 发过的言）
   ├─ 长期记忆：后台归纳工作器按批提炼条目，带来源事件与逐字引用
   ├─ 心情系统：分析经历带来的情绪波动（可正可负，可全为空），按半衰期衰减
   └─ 分享欲　：值得分享的内容沉淀为「话题」，推高分享欲直到触发分享
```

- **归纳**：按批次运行，受每日额度保护，失败自动降批重试，绝不硬凑
- **可见性隔离**：只有全部来源均为公开材料的话题才允许进入公开分享投影
- **覆盖核对**：发出去的话真的提到了该话题才会结算，没讲到则退回延迟
- **克制原则**：没素材就不发、判断不了就不说、不为了产出硬编

---

## 两本日记

两本日记完全独立，均由**后台日记工作器**从已提交事件流派生，可随时重建（`node tools/bili.mjs life diary-render`）：

| 文件 | 给谁看 | 特点 |
| --- | --- | --- |
| `whale-diary.md` | 给主人看 | 散文体正文 + 可核对引用；每日上限 4 篇 |
| `whale-diary-private.md` | 她自己看 | 不加滤镜，不主动推送；不设每日篇数上限（保留 30 分钟冷却与来源防抖） |

```powershell
node tools/bili.mjs diary show            # 查看最近的公开日记
node tools/bili.mjs diary show --private  # 查看她的私人日记
node tools/bili.mjs life diary-status     # 开关、文件路径、游标、当日用量
```

<details>
<summary>从旧版手写日记升级迁移</summary>

旧版手写日记不会被覆盖，也不会被直接当成事实记忆。三条互不冲突的迁移路径：

```powershell
# ① 作为只读档案留存，按场景检索原文（推荐先做）
node tools/bili.mjs life migrate --apply
node tools/bili.mjs life bind-legacy whale-diary.md
node tools/bili.mjs life legacy-recall private-reply '{"keyword":"看过"}'

# ② 将想保留的事实写入 observed 事件，进入归纳流程
node tools/bili.mjs life observe observe.json --origin=legacy-unverified

# ③ 将旧日记段落导入新事件流（保留原措辞）
node tools/bili.mjs life diary diary-import.json
```

</details>

---

## 主动联系你

三种「她先开口」均受代码级开关与额度约束：

| 类型 | 触发条件 | 约束 |
| --- | --- | --- |
| **补话** | 她刚回过你，30 秒–5 分钟内 | 只顺着当前这轮补一句；你发新消息即作废；使用独立日额度 `chat.dailyMax` |
| **久未联系** | 距上次互动 ≥ 配置小时数 | 安静时段（23:00–09:00）不打扰 |
| **公开动态** | 最近 24 小时有真实读片记录 + 概率 | 默认关闭；开启后每日最多 1 条，同一来源只建一单 |

主动私信不受看片作息窗限制，但受安静时段与日额度约束；后台主动分享仅从最近 2 小时内的公开视频素材挑话题，不会把私聊内容误当成公开分享素材。

---

## 专属猫猫表情包

仓库 `stickers/` 内置了 **15 张专属猫猫表情包**（含 `01-最喜欢你了`、`02-比心`、`03-晕乎乎`、`04-放你一马`、`05-第一个弄死你`、`06-极其猫`、`07-猫吃鱼`、`08-长条猫生气`、`09-嫌弃`、`10-呜呜`、`11-拜托啦`、`12-哼`、`13-疑惑`、`14-坏笑`、`15-别这么说`），目录索引见 [stickers/index.json](stickers/index.json)，替换与使用细则见 [stickers/README.md](stickers/README.md)。

```powershell
node tools/bili.mjs stickers list           # 查看表情包目录
node tools/bili.mjs stickers get 最喜欢你了   # 获取精确路径与 ID
```

在 Antigravity 小猫会话中通过 MCP 配图时使用 `--pic sticker:<ID>`；没有合适的情绪就不硬配。

---

## 命令行工具与 MCP 入口

- **Antigravity 会话内**：通过受控 MCP 工具 `bili-whale_bili/bili` 调用（传入 `{"argv":[...]}`），自动拦截越权管理命令、脱敏凭据输出，并强制 `--dry` 预览后才允许 `--go`。
- **人工终端**：全部能力位于 `tools/bili.mjs`。

<details>
<summary>查看命令清单</summary>

**看、听与选**

```
feed / discover / round / batch-debrief / config
watch / watch-video / subtitles / comments / video / debrief
audio / motion
search / covers / whois / recon
```

**说**

```
comment / reply-draft / comment-del / comment-digest / comment-await / watch
dm / dm-batch / dm-await
dynamic / dynamic-image / dynamic-edit / check-dynamic / check-mention
like / follow / fav / likes
```

**记忆与生活**

```
life / expression / behavior / stickers / corpus / diary / memory
night / quota / thread / check-comment / notify
```

**运维**

```
deps / selftest / traffic / session / ai-share
```

</details>

### 音频、运动与只读记忆检索

```powershell
node tools/bili.mjs audio --bvid <BV> [--page 1] [--keep] [--top 5] [--jumps 3] [--curve] [--json]
node tools/bili.mjs motion --bvid <BV> [--page 1] [--keep] [--top 5] [--fps 5] [--json]

node tools/bili.mjs memory search <词…> [--any] [--limit 20] [--context 1] [--json] [--dir 目录]
node tools/bili.mjs memory stats [--dir 目录] [--json]
```

所有对外写操作一律两段式，发后回读：

```powershell
node tools/bili.mjs comment <BV> --message "…" --dry   # 仅预览请求
node tools/bili.mjs comment <BV> --message "…" --go    # 真正发送
node tools/bili.mjs check-comment <rpid>               # 回读复核
```

---

## 数据与文件位置

| 路径 | 内容 |
| --- | --- |
| `~/.bili-whale/bili-whale.config.json` | 插件配置（可用 `BILI_WHALE_CONFIG` 覆盖） |
| `~/.bili-ai/credentials.json` | B 站登录凭据（**切勿外传**） |
| `~/.bili-ai/llm-credentials.json` | 侧栏保存的后台工作器模型 API Key |
| `~/.bili-ai/persona.md` | 小猫专属人设正文 |
| `~/.bili-ai/stickers/` | 表情包目录（`index.json` + `small/`） |
| `~/.bili-whale/whale-life/<账号+主人指纹>/` | 记忆库、事件流、两本日记 |
| `~/.bili-whale/whale-listen.json` | 监听游标 |
| `~/.bili-whale/whale-scheduler.json` | 调度器健康心跳（`lastTickAt`） |
| `~/.bili-whale/whale-agy-sessions.json` | Antigravity 桌面 Sidecar 会话映射表 |
| `~/.bili-whale/whale-agy-cli-sessions.json` | Antigravity CLI 常驻宿主会话映射表 |
| `~/.bili-whale/shots/` | 封面、字幕及手动抽帧缓存 |
| `~/.bili-whale/whale-work/video/` | 原生视频理解所用的 MP4 缓存 |

`WHALE_HOME` 控制 Sidecar、MCP 与 CLI 共用的数据根目录；旧环境变量 `DSH_HOME` 保留作兼容回退。

---

## 安全约定

这套工具**故意**把所有对外写操作做成两段式确认与强边界约束：

```
① 写操作必须先 --dry（预览），核对无误后再原样 --go（真正发送）
② 发之前先 session 确认当前登录账号
③ 发之后必须 check-comment / thread / history 回读复核
④ 一次一条；不支持批量定时、多房间铺量或刷量
⑤ 撞到平台频率限制（10031 / 12051 / 12015）立刻退避并报备
```

- **凭据只落本机**：不写进日志、不回显、不进 MCP 输出、不外传
- **最小权限**：小猫会话仅授予受控 MCP 工具 `bili-whale_bili/bili`，不能擅自修改管理配置或读取任意本地凭据文件
- **不冒充人类**：可以扮演这只小猫，但不会用角色欺骗他人

---

## 常见问题

**Q：装完侧栏「养猫」面板没反应？**  
A：先跑 `node tools/bili.mjs selftest` 检查配置与登录态；再确认 Antigravity 的 **Automations / Sidecars** 中已启用 **Bili Cat (养猫)** 并审核权限，以及 `~/.bili-whale/whale-scheduler.json` 的 `lastTickAt` 在持续刷新。

**Q：后台工作器提示模型不可用？**  
A：内置模式先用 `agy models` 检查本机 CLI 登录和可用模型，Sidecar 找不到 CLI 时可在启动环境中设置 `WHALE_AGY_BIN`。外部模式检查协议、基址、模型名和 API Key。小猫信箱推送失败时，核对 Sidecar 在线状态与专用会话 ID。

**Q：她怎么一直不说话？**  
A：属于正常克制行为。没有合适素材、分享欲未达阈值或当日额度已满都不会硬发。可查 `node tools/bili.mjs life affect-status` 与 `node tools/bili.mjs quota status`。

**Q：怎样只读取文字材料？**

A：用 `debrief <BV> --no-frames` 即可获取简介、字幕、弹幕和热评。指定 `watch-video <BV> 3x3` 可手动生成九宫格。

**Q：怎么让她发表情包？**  
A：先把 `stickers/` 复制到 `~/.bili-ai/stickers/`（见上方安装步骤或 [stickers/README.md](stickers/README.md)），再通过 `stickers list` / `stickers get <名字或情绪>` 验证即可。

---

## 开发与贡献

### 安装与离线回归

```powershell
npm ci
npm run verify:offline
```

全部离线回归使用临时目录与本地测试夹具，不读取真实 B 站凭据，也不访问真实网络。  
另有一条跨版本回归（除 Node.js 外需要本机可用的 `ffmpeg`）：

```powershell
node --unhandled-rejections=strict scripts/verify-79-81-85.mjs
```

### 发版完整性校验

```powershell
npm run check:release
node --unhandled-rejections=strict scripts/check-release.mjs <新release.zip>
```

校验插件清单、资源文件、JSON 结构、JS/MJS 语法与相对依赖完整性。

- **提交前**：说明改动内容、原因与验证命令输出，确保离线回归全通过
- **切勿提交**：账号凭据、`llm-credentials.json`、`whale-life` 数据、抽帧缓存与个人日记
- **行为规范**：给 Agent 阅读的场景规范在 `behavior/`，修改前先看 [behavior/BEHAVIOR.md](behavior/BEHAVIOR.md)
- **架构分工**：`sidecars/` 是 Antigravity 常驻宿主与侧栏 UI，`mcp/` 是受控工具层，`skills/` 是会话技能说明，`lib/` 是调度与后台工作器，`tools/` 是 CLI 与数据层，`vendor/` 包含内置 QR 与 React

---

## 致谢与许可

- 本项目迁移改造自 [Alterssss/dsh-bili-whale](https://github.com/Alterssss/dsh-bili-whale)，感谢原作者与社区贡献者的设计与积累。
- 开源协议：**MIT**，详见 [LICENSE](LICENSE) 与第三方声明 [NOTICE.md](NOTICE.md)。
