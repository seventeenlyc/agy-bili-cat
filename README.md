# Antigravity B 站鲸鱼（bili-whale）

一条住在 Antigravity 里的「B 站鲸鱼」。

她会按作息自己醒来，找片、看片、看懂内容，把有来源的发现写进两本日记，把值得的分享给你；
她有一套会自我归纳的长期记忆、一个会被真实经历推动的心情与分享欲，也会在你说过话之后补一句、在你久未出现时主动找你。

- 不是"定时发评论的机器人"：没有素材就不说话，判断不了就不发
- 浏览、记忆、心情、日记和分享由 Antigravity Sidecar 或 CLI 常驻进程调度
- 不是黑盒：每条记忆、每个话题、每次发言都带来源事件与可核对的引用

> 插件运行在你自己的机器上，账号凭据只落在本机 `~/.bili-ai/credentials.json`，不上传任何地方。

---

## 目录

- [能力](#能力)
- [安装](#安装)
- [第一次配置](#第一次配置)
- [设置菜单](#设置菜单)
- [她会怎么过日子](#她会怎么过日子)
- [记忆、心情与分享欲](#记忆心情与分享欲)
- [日记](#日记)
- [主动联系你](#主动联系你)
- [命令行工具](#命令行工具)
- [数据与文件位置](#数据与文件位置)
- [安全约定](#安全约定)
- [常见问题](#常见问题)
- [开发与贡献](#开发与贡献)

---

## 能力

### 她会看

| 能力 | 说明 |
| --- | --- |
| 选题 | `feed` / `discover` 按你配置的口味捞候选，排除看过的、评论过的、不喜欢的 |
| 读文字 | `subtitles` 拉官方字幕（WBI 签名、带时间戳、支持多分 P 采样）、`comments` 读热评 |
| 真看画面 | `watch-video` 取直链 → 下载 → ffmpeg 抽帧 → 九宫格 → 交给模型看图 |
| 一条龙 | `debrief` 封面 + 简介 + 字幕 + 弹幕热区 + 热评 + 抽帧，一次拿全 |
| 找片流水线 | `round` / `batch-debrief` + `tools/local/` 下的选片、并发深读、标签统计与相关推荐 |

### 她会记

- **长期记忆**：从真实经历（收到的话、看过的视频、发过的言）归纳成有来源的记忆，带引用片段，可审计
- **动态记忆**：记忆有类型、可见性、适用场景、召回开关与生命周期（当前/近期/情景/稳定偏好/理解）
- **有界上下文**：每次只按场景检索需要的部分，不把整本日记塞进 prompt
- **跨会话续接**：浏览会话与私信会话各自持久，重启后接着聊；记忆与日记永远共享

### 她会过日子

- **生物钟**：按配置的时间窗随机挑时刻醒来，不整点、有跳过的权利
- **心情**：被真实经历推动（发现、被理解、受挫…），衰减有半衰期
- **分享欲**：遇到值得分享的内容会累积，到阈值才开口；被覆盖核对否决会退回
- **两本日记**：一本给你看，一本给自己看
- **自主活动**：主动浏览、公开动态、主动私信（补话 / 久未联系）

### 她会说话

| 出口 | 说明 |
| --- | --- |
| 公开评论 | 点赞/收藏/评论，可 @ 你；带评分卡、理由与匿名可见性回读 |
| 二级回复 | `comment --root/--parent`；别人找你时走草稿审核队列 |
| 私信 | 只发主人、必须互关；多段私信、图文私信 |
| 动态 | 纯文字 / 图文动态，可编辑；可 @ 提及 |
| 弹幕 | 直播间按"只回主人 / 只回艾特她的"两种范围回复 |
| 表情包 | 42 张 480×480，按情绪/场景配图（私信、评论可带图） |
| 推送 | 报备与日记摘要走 `notify`：私信 / webhook / 自定义命令 |

---

## 安装

需要 Antigravity、Node.js `^22.13.0 || >=23.4.0`。抽帧和影音分析使用 `ffmpeg`。在仓库根目录运行：

```powershell
npm run install:agy -- --validate
node tools/bili.mjs deps
node tools/bili.mjs selftest
```

重新打开 Antigravity，在 **Automations / Sidecars** 启用 **Bili Whale（养鱼）**、选择项目并审核权限，再从侧栏打开 **养鱼**。预授权的 `bili-whale_bili/bili` 工具负责鲸鱼会话中的 CLI 操作。

升级时更新源码后重新运行安装命令，再重载 Antigravity 里的 Sidecar。运行数据目录可通过 `WHALE_HOME` 指定。

### 在服务器使用 agy CLI

在服务器用同一个系统用户安装 Node.js、`agy` 和鲸鱼。先在 SSH 终端运行一次 `agy` 完成 Google 登录，再在仓库根目录执行下列命令。[Antigravity CLI 登录说明](https://antigravity.google/docs/install?tab=cli)

```bash
npm run install:agy -- --validate
node tools/whale-host.mjs check
node tools/whale-host.mjs login
```

`check` 通过真实 agy 会话执行一次只读 MCP 调用。`login` 在当前终端显示 B 站二维码，请用养鱼号扫码。已有 B 站登录态的同一系统用户可以跳过扫码。交互使用时，打开 `agy` 并输入「用 bili-whale 查看鲸鱼今天的日记」，按 CLI 提示授权 `bili-whale_bili/bili`。

第一次配置时，参照 `tools/templates/config.example.json` 编辑 `~/.bili-whale/bili-whale.config.json`。扫码会保存 `self`，请在它写出的配置里补全 `owner.mid`（你的 B 站 UID）、`owner.name`（昵称）和作息。使用自定义数据目录时，请在扫码、配置、运行和运维命令中使用同一个绝对路径 `WHALE_HOME`。

后台归纳、日记和心情使用配置中的 `llm`，例如 `{"type":"gemini","model":"你的模型名","apiKeyEnv":"WHALE_BG_GEMINI_KEY"}`，由服务环境提供该变量。Anthropic 用 `type: "anthropic"`，OpenAI 兼容接口用 `type: "openai-compatible"` 并填写 `baseUrl`。鲸鱼浏览及回复会话使用 agy 自己的模型，可用 `WHALE_AGY_MODEL` 指定 `agy models` 列出的模型，也可用 `WHALE_AGY_BIN` 指定 agy 的完整可执行文件路径。

```bash
node tools/bili.mjs session
node tools/bili.mjs night plan
node tools/whale-host.mjs run
# 在同一系统用户的另一个终端检查 lastTickAt
node tools/whale-host.mjs status
```

`run` 前台常驻，可由 systemd 等进程管理器启动。给服务配置同一用户、正确的 HOME、包含 Node.js 和 agy 的 PATH，以及后台模型密钥。按 Ctrl+C 或发送 SIGTERM 可停止。每个数据目录只运行一个调度宿主。复用桌面数据目录前，先在 App 停用对应 Sidecar。CLI 会话 ID 单独保存在 `whale-agy-cli-sessions.json`，配置、日记、记忆沿用原来的目录。

需要鲸鱼信箱时，先用同一用户运行 `agy --print='这是鲸鱼信箱，请回复 OK。' --output-format=json`，把返回的 `conversation_id` 填入 `notify.conversationId`，并设置 `notify.type` 为 `agy`。启动 `run` 后用 `node tools/bili.mjs notify --test --dry` 预览，再换成 `--go` 发送。

### 从 DSH 迁移

先暂停旧宿主的鲸鱼调度，再在新宿主启动前运行：

```powershell
node tools/bili.mjs life import-dsh --dry
node tools/bili.mjs life import-dsh
```

命令默认从 `~/.dsh` 复制配置、旧作息配置、评论监听游标和 `whale-life/`。`--from <绝对路径>` 可指定旧目录。重复运行会跳过目标中已有的条目，`whale-life/` 按目录整体导入。账号凭据、私信游标继续使用同一系统用户的 `~/.bili-ai/`。首次启动前核对导入配置中的 `toolsPath` 和 `home`，特别是原来指向 DSH 安装目录的路径。

---

## 第一次配置

1. **扫码登录**：设置页「角色与账号」→ 扫码，登录你要养的那个号
2. **填主人**：填你的 B 站 UID 与昵称（她只认这个号是你的）
3. **填口味**：`明日方舟`、`猫咪`、`Live2D/模型`… 加上你不想看的词
4. **定作息**：一个或多个时间窗（例如 `04:06–04:09`），每窗醒来次数
5. **选分享出口**：私信 or 公开评论 @ 你
6. **开监听**（可选）：评论回复、你的私信
7. **配置后台模型**：在「后台工作器模型」选择 OpenAI 兼容、Anthropic Messages 或 Gemini 原生 API，填写模型名并保存，再填写 API Key。也可通过 Sidecar 环境变量提供密钥。
8. **跑一次手工验证**：`node tools/bili.mjs night plan` 看今晚会不会醒

---

## 设置菜单

侧栏常用设置如下。

| 分组 | 内容 |
| --- | --- |
| **她是谁** | 名字、怎么称呼你、自称、人设 |
| **你（主人）** | 主人的 UID / 昵称、她的 UID / 昵称 |
| **口味** | 爱看的关键词、不想看的词 |
| **作息** | 时间窗、跳过概率、每轮候选条数 |
| **日记与推送** | 是否推送公开日记、推送渠道 |
| **后台工作器模型** | 模型服务、API 基址、模型名和凭据 |
| **工具链** | 工作目录、工具路径 |

其余开关（监听、分享额度、自主活动、聊天与动态）在各自的子面板里。保存后调度器会使用新值。

Anthropic 和 Gemini 的 API 基址留空时会使用官方服务。有自建网关时可填写对应协议的 API 基址。OpenAI 兼容服务需要填写基址，例如 `https://api.openai.com/v1`。本地 API Key 按服务分别保存，切回原服务可继续使用原密钥。

要接收 Antigravity 通知，先建一个专用会话并命名为 **鲸鱼信箱**。在「监听与通知」选择 **Antigravity 鲸鱼信箱**，填入该会话的 ID，再点 **发条测试**。可用 `agy conversations list` 查会话 ID。

---

## 她会怎么过日子

一次典型的夜晚：

```
按作息醒来
  → 读两本日记（知道昨天想过什么）
  → 选题（按口味与新鲜度）
  → 五条粗看：字幕 / 简介 / 热评
  → 二三条深读：抽帧看图
  → 写下今天的日记（公开 + 私人各一段）
  → 值得的那条：发出去（评论 / 私信 / 动态）
  → 报备给你（说了什么、在哪说的）
  → 收工
```

**她有不看的权利**：跳过概率可配，跳过也会写日记并说明理由。
**时长与条数都有上限**：每次最多 5 条候选、深读 2–3 条、分享有每日额度；撞到平台频率限制会退避并报备。

---

## 记忆、心情与分享欲

三件事互相独立，但都来自**真实发生过的内容**：

```
真实经历（收到的消息 / 看过的视频 / 发过的言）
   ├─ 记忆：后台归纳成条目，带来源事件与逐字引用
   ├─ 心情：分析这批经历带来的情绪变化（可正可负，可全为空）
   └─ 分享欲：值得分享的内容形成"话题"，话题推高分享欲
```

- **归纳**：按批次进行，每天有额度；失败自动降批重试，不硬凑
- **话题**：只有全部来源都是公开材料的话题才可进入"公开分享"投影
- **覆盖核对**：评论真的讲到了这个话题，才把它结算为已表达；没讲到会退回并延迟
- **不做的事**：无素材就不发、判断不了就不说、不为了产出硬加分

---

## 日记

两本，互相独立：

| 文件 | 给谁看 | 特点 |
| --- | --- | --- |
| `whale-diary.md` | 给你 | 散文体正文 + 可核对引用 |
| `whale-diary-private.md` | 她自己 | 不加滤镜，不主动推给你 |

- 由**后台日记工作器**从真实来源生成（公开来源与私人来源分开）
- 两个 Markdown 是**从已提交日记事件派生的视图**，可随时重建（`life diary-render`）
- 私人日记取消每日篇数上限，保留 30 分钟冷却与来源防抖；公开日记维持每日 4 篇上限
- 开启「推送公开日记」后，新的公开日记提交成功会按通知渠道**推送一次**；私人日记永不推送

```powershell
node tools/bili.mjs diary show            # 最近的公开日记
node tools/bili.mjs diary show --private  # 她自己的那本
node tools/bili.mjs life diary-status     # 开关、文件路径、游标、当日用量
```

### 从旧版本升上来（旧的两本手写日记）

旧版本的两本日记是**手写的**，里面常有约定总表、进度、看过表、分享校准。新版不会覆盖它们，也不会自动把它们塞进新记忆。
三条可选的做法（互不冲突）：

```powershell
# ① 当"只读档案"留着，随时按场景检索原文（推荐先做这一步）
node tools/bili.mjs life migrate --apply                  # 快照进 archive（旧文件字节不变，可重复执行）
node tools/bili.mjs life bind-legacy whale-diary.md        # 绑定成可读来源（默认 private）
node tools/bili.mjs life legacy-recall private-reply '{"keyword":"看过"}'

# ② 把想保留的句子写成 observed 事件 → 进归纳（归纳只吃 observed/video-read/sent/received/activity-result）
#    文件里写 {"text":"…","data":{"visibility":"private"}}
node tools/bili.mjs life observe observe.json --origin=legacy-unverified

# ③ 把旧本子里的段落搬进新日记（新日记是从事件派生的视图，原文用词不会被改写）
node tools/bili.mjs life diary diary-import.json
```

> 迁移不会把旧叙事变成"事实记忆"：`life migrate` 只做快照（`legacy-narrative` / 未验证），
> 归纳不会吃它；要进长期记忆，得走 ② 或人工确认。

---

## 主动联系你

三种"她先开口"，都由代码强制的开关与额度约束：

| 类型 | 触发 | 约束 |
| --- | --- | --- |
| **补话** | 她刚回过你，30 秒–5 分钟内 | 只接着"这一轮"说；你发新消息即作废；使用独立的 `chat.dailyMax` 日额度 |
| **久未联系** | 距上次互动 ≥ 配置小时数 | 安静时段（23:00–09:00）不打扰 |
| **公开动态** | 最近 24 小时有真实读片记录 + 概率 | 每日最多 1 条；同一来源只建一单 |

主动私信**不受作息窗口限制**（作息只决定她今晚要不要看视频），但仍受安静时段与每日额度约束。

后台主动分享只从最近 2 小时内的公开视频素材挑话题；对话内容只用于补话和久未联系，不会隔一段时间被当成新分享。普通私信回复不领取分享话题，也不进入话题覆盖核对。

`share.via` 只决定唤醒浏览产生的分享出口：`share.via=comment` 时公开评论与独立主动私信仍按各自条件工作。补话不依赖分享开关，也不刷新普通主动分享的冷却时间；普通主动分享仍使用原有的冷却与日额度。

---

## 命令行工具

所有能力都在 `tools/bili.mjs` 下，`.mjs` 可直接被 agent 调用。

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

- `audio` 用 ffmpeg 分析 EBU R128 响度曲线、静音段与突然变响点；`motion` 用 `signalstats YDIF` 分析运动强度、静止段与淡入淡出。两者只读视频内容，无新增 npm 依赖。
- 两者优先复用 `~/.bili-whale/shots/video/<bvid>-<cid>.mp4`；含 cid 的旧时间戳文件只作只读兜底。0 字节文件、不含 cid 的旧文件和其他分 P 的文件不会复用。
- `memory search` 默认要求多个词在同一行都出现，`--any` 改为任一词命中。`--limit` 为 1–200（默认 20），`--context` 为 0–20（默认 1）。
- 检索范围只有 `whale-diary.md`、`whale-diary-private.md`、`whale-memory-index.md`，不搜对话记录，也不替代现有 life reader / life search。`--dir` 可指定目录，也可用 `WHALE_MEMORY_DIR`；默认读取 `~/.bili-whale/whale-life/`。

写操作一律两段式：

```powershell
node tools/bili.mjs comment <BV> --message "…" --dry   # 只打印请求
node tools/bili.mjs comment <BV> --message "…" --go    # 真的发
node tools/bili.mjs check-comment <rpid>               # 回读复核
```

---

## 数据与文件位置

| 路径 | 内容 |
| --- | --- |
| `~/.bili-whale/bili-whale.config.json` | 配置（可用 `BILI_WHALE_CONFIG` 覆盖） |
| `~/.bili-ai/credentials.json` | B 站登录凭据 |
| `~/.bili-ai/llm-credentials.json` | 侧栏保存的模型 API Key |
| `~/.bili-whale/whale-life/<账号+主人指纹>/` | 记忆库、事件流、两本日记 |
| `~/.bili-whale/whale-listen.json` | 监听游标 |
| `~/.bili-whale/whale-scheduler.json` | 调度器健康（`lastTickAt` 是它真在跑的判据） |
| `~/.bili-whale/shots/` | 抽帧、封面、字幕缓存 |
| `~/.bili-ai/stickers/` | 表情包目录（`index.json` + `small/`，见 [stickers/README.md](stickers/README.md)） |

`WHALE_HOME` 指定 Sidecar、MCP 与 CLI 共用的数据根。旧环境变量 `DSH_HOME` 作为兼容回退。

---

## 安全约定

这套工具**故意**把危险动作做成需要两次确认：

```
① 写操作必须显式 --dry（只打印）或 --go（真的发）
② 发之前先 session 确认是哪个号
③ 发之后必须 check-comment / thread / history 回读
④ 一次一条；批量、定时、多房间铺量不是它的用途
⑤ 撞到平台频率限制（10031 / 12051 / 12015）立刻退避并报备
```

**凭据只在本机**：不写进日志、不写进评论、不写进动态、不外传。
**不冒充人类**：可以扮演这条鱼，但不会用角色去骗人。

---

## 常见问题

**Q：装完设置页没反应？**
A：`node tools/bili.mjs selftest` 看配置/登录态；再确认 Antigravity 的 Sidecar 已启用并已审核权限、`~/.bili-whale/whale-scheduler.json` 的 `lastTickAt` 在增长。

**Q：后台工作器显示模型不可用？**
A：确认「后台工作器模型」已保存有效的基址和模型名。如果使用环境变量提供 API Key，需在启动 Antigravity 的环境中设置。信箱推送失败时，先检查 Sidecar 状态和专用会话 ID。

**Q：她一直不说话？**
A：正常。没素材、没到阈值、判断不值得分享都会导致不说话。查 `life affect-status`（心情/分享欲/话题数）与 `quota status`（额度）。

**Q：二维码生成失败？**
A：本项目已内置 QR 编码器（不依赖宿主解析 CJS 包）。若仍失败，`deps` 会给出具体原因。

**Q：想让她只用文字不抽帧？**
A：设置里关掉画面通道，或调用时加 `--no-frames`；抽帧需要 `ffmpeg`。

**Q：会不会自动发东西？**
A：所有"她先开口"的能力默认关闭或受额度约束；主动动态默认关，开启后每日最多 1 条，且要求本轮真的看过视频。

**Q：怎么让她发表情包？**
A：仓库自带 42 张（`stickers/`，480×480），先复制到 `~/.bili-ai/stickers/`（步骤见 [stickers/README.md](stickers/README.md)），
然后 `stickers list` 看目录、`stickers get 开心` 取路径，再给 `dm` / `comment` 传 `--pic`。没有合适的图就别硬配。

---

## 开发与贡献

### 安装与自检

```powershell
npm ci
node tools/bili.mjs selftest
```

### 完全离线回归

```powershell
npm run verify:offline
```

这些脚本使用临时目录与测试夹具，不读取真实 B 站凭据，也不访问真实 B 站。`verify-affect-topics.mjs` 按上面的方式直接运行，不要添加 `--repair` 参数。

另有一条既有跨版本回归，除 Node.js 依赖外还需要本机可用的 `ffmpeg`；其中网络交互由夹具模拟：

```powershell
node --unhandled-rejections=strict scripts/verify-79-81-85.mjs
```

### 发版完整性校验

```powershell
node --unhandled-rejections=strict scripts/check-release.mjs
node --unhandled-rejections=strict scripts/check-release.mjs <新release.zip>
```

第一条检查当前仓库；第二条检查正式发版流程生成的新 zip，也可传入已解压目录。该检查核对插件资源、JSON 清单、语法和相对依赖。

- **提交 PR 前**：说明改了什么、为什么、怎么验的（贴命令与输出）
- **不要提交**：账号凭据、`whale-life` 数据、抽帧缓存、个人日记
- **行为规范**（给 agent 看的场景规则）在 `behavior/`，改之前先读一遍 `BEHAVIOR.md`
- **架构**：`lib/` 是宿主侧（调度器、唤起、投递、日记/归纳/心情工作器），`tools/` 是 CLI 与数据层，`vendor/` 包含内置 QR 与 React

---

## License

MIT。见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
