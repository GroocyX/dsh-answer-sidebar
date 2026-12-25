# dsh-answer-sidebar 架构说明

> 版本 0.33.2（`package.json:3`）。本文所有 `文件:行号` 均相对 REPO 根（`dsh-answer-sidebar/`），行号取自源码实测。
> 凡标注「未验证」的条目，是没有从源码或实测中拿到直接证据的推断。

---

## 1. 插件形态

一个 DSH bundle 由三部分组成：

| 部分 | 载体 | 入口 | 位置 |
|---|---|---|---|
| bundle 描述 | `package.json` | `dsh.bundle.patch` | `package.json:43-46` |
| Cordis 挂载补丁 | `cordis.patch.yml` | 向插件树 `insert` 一行 | `cordis.patch.yml:1-3` |
| 宿主半 | `index.js` | `export function apply(ctx)` | `index.js:669` |
| 客户端半 | `client.js` | `window.__ModuleLoader__.load({...})` | `client.js:15` |

- `cordis.patch.yml` 只有三行：`- insert:` 下挂 `id: answer-sidebar` / `name: dsh-answer-sidebar`（`cordis.patch.yml:1-3`）。它决定宿主半在插件树里的位置，不决定客户端。
- `package.json` 的 `exports` 把 `./client` 指到 `client.js`、`./locale/*.json` 指到语言包（`package.json:28-33`）；`dsh.client` 声明平台 `web`、`immediately: true`，并 `inject` 三个客户端包：`@deepseek-ai/dsh-client-ui-conversation`、`@deepseek-ai/dsh-client-ui-sidebar-right`、`@deepseek-ai/dsh-api-session-controller`（`package.json:47-54`）。
- `engines.dsh` 要求 `>=0.2.0`（`package.json:25-26`）。

宿主半只做三件事：注册 7 条 HTTP 路由、注入一行系统提示、挂一个 `agent/pre-step` 闸。所有 UI 与本地状态都在客户端半。

---

## 2. 目录与文件职责

| 路径 | 行数 | 职责 |
|---|---|---|
| `index.js` | 958 | 宿主半：路由、引用解析、摘要生成、子会话创建、同步作业、pre-step 闸 |
| `client.js` | 1612 | 客户端半：右栏 tab、划选浮层、动作行按钮、草稿编辑器、覆盖范围模型、同步轮询、排序、归档 |
| `package.json` | 58 | bundle 元数据、导出映射、客户端注入声明 |
| `cordis.patch.yml` | 3 | 插件树插入点 |
| `dev-host.ps1` | 22 | 宿主开发脚本：语法检查 + 打印重装步骤 |
| `dev-client.ps1` | 21 | 客户端开发脚本：语法检查 + 轻触 mtime 触发 HMR |
| `PROGRESS.md` | 131 | 版本里程碑、复用原则、踩坑结论、已知限制 |
| `locale/zh.json`、`locale/en.json` | — | 本地化文案（本文未展开） |
| `icon.svg` | — | 插件图标 |
| `docs/` | — | 本目录，仅放架构与开发文档 |

宿主半的函数分区（供检索）：

| 区域 | 函数 | 行号 |
|---|---|---|
| 常量 | `MAX_BODY` … `SYNC_BATCH_TURNS` | `index.js:18-40` |
| HTTP 工具 | `send` / `readBody` / `textOfBlocks` | `index.js:42-72` |
| 轮次解析 | `turnTextParts` / `isQuotable` / `formatQuote` | `index.js:86-129` |
| 引用解析 | `resolveQuote` / `locateSelectionTurn` | `index.js:142-166`、`index.js:518-543` |
| 提示词合成 | `composePrompt` / `composeDigestPrompt` | `index.js:174-186`、`index.js:463-473` |
| 最新轮 | `lastAnsweredTurn` | `index.js:215-233` |
| 增量与分批 | `buildDelta` / `batchItems` | `index.js:244-276`、`index.js:279-294` |
| 存活子会话 | `existingChildren` | `index.js:304-322` |
| 覆盖实测 | `childCoverage` | `index.js:333-360` |
| 可引用轮次 | `quotableTurns` | `index.js:370-392` |
| 摘要 | `summarizeText` / `buildDigest` | `index.js:403-424`、`index.js:434-453` |
| 自身活跃时间 | `childOwnActivity` | `index.js:483-507` |
| 创建子会话 | `startAnswerChild` | `index.js:551-652` |
| 结算提示文案 | `SETTLEMENT_NOTE` | `index.js:659-663` |
| 路由与闸 | `apply` | `index.js:669-957` |

客户端半的分区：

| 区域 | 内容 | 行号 |
|---|---|---|
| 常量与存储键 | `TAB_ID` / `STORE_KEY` / `TURNS_KEY` / `SORT_KEY` | `client.js:35-51` |
| 覆盖范围模型 | `turns` / `normalizeEntry` / `rememberTurn` / `advanceSpan` / `spanLabel` / `seedCoverage` | `client.js:53-171` |
| 草稿常量 | `EMPTY_DRAFT` / `MODES` | `client.js:174-180` |
| 面板 store | `state` / `load` / `persist` / `emit` / `bucket` / `setDraft` / `useBucket` | `client.js:182-256` |
| 样式 | `ANSWER_CSS` / `chipStyle` | `client.js:286-350` |
| 划选浮层 | `SelectionEntry` | `client.js:361-534` |
| 内嵌对话 | `EmbeddedView` / `ConversationHost` | `client.js:540-555` |
| 动作行按钮 | `AnswerAction` | `client.js:557-622` |
| 草稿编辑器 | `DraftEditor` | `client.js:644-775` |
| 面板 | `PanelBody`（主体）/ `Panel`（带错误边界） | `client.js:806-1307`、`client.js:1339-1341` |
| 归档提示 | `ArchivedHint` | `client.js:1314-1336` |
| API 与槽位注册 | `api` 对象 + `ctx.slots.*` | `client.js:1344-1609` |

---

## 3. 数据流

从「用户做了一个手势」到「子会话收到第一问」：

```mermaid
flowchart TD
    A["划选正文"] --> B["SelectionEntry 浮层<br/>client.js:361"]
    C["回复动作行按钮"] --> D["AnswerAction<br/>client.js:557"]
    B --> E["api.openDraft(...)<br/>client.js:508"]
    D --> E
    E --> F["草稿写入 localStorage<br/>STORE_KEY = dsh-answer-sidebar:v4"]
    F --> G["右栏 tab 的常驻 DraftEditor<br/>client.js:644"]
    G --> H["POST /answer-sidebar/create"]
    H --> I["startAnswerChild<br/>index.js:551"]
    I --> J{"mode"}
    J -->|quote| K["resolveQuote / locateSelectionTurn<br/>index.js:142 / 510"]
    J -->|digest| L["buildDigest + llm.stream<br/>index.js:434 / 395"]
    J -->|full| M["provider: fork 全量 seed<br/>index.js:624"]
    K --> N["subagents.startActivation<br/>index.js:623"]
    L --> N
    M --> N
    N --> O["子会话 answer-xxxxxxxx"]
    O --> P["结算后 dispose<br/>index.js:645-650"]
    P --> Q["父会话历史里出现结算记录"]
    Q --> R["agent/pre-step 闸 reject<br/>index.js:949"]
```

### 3.1 划选路径

1. `SelectionEntry` 监听 `pointerup` / `keyup`（`client.js:469-473`），在选区稳定后计算浮层位置（`client.js:365-453`）。
2. 选区必须满足：非折叠、非空、长度 ≤ 1200（`client.js:372`），祖先节点命中 `[data-chat-flow]` 或 `[data-conversation-scroll]`（`client.js:385`），且不在输入框内（`client.js:392`）。
3. 轮次号直接从 `[data-chat-turn]` 读（`client.js:388-390`），不再靠文本反查。
4. 浮层优先贴在官方引用胶囊容器 `[data-text-interaction-surface]` 的右侧或左侧，取不到才退回锚点定位（`client.js:411-453`）。
5. 点击后调用 `api.openDraft(parentId, chip.turn, '', '解释下面这段内容…', chip.text)`（`client.js:508`）：第三个参数为空引用，第四个是预填问题，第五个才是选区原文。

### 3.2 动作行按钮路径

`AnswerAction` 从 `[data-turn-tail]` 的 `dataset.turnTail` 取轮号（`client.js:575-577`），调用 `api.openDraft(sessionId, turn)`（`client.js:579`）。按钮外观运行时借用同级按钮的 `className`（`client.js:564-572`），借不到才落到自绘兜底样式。

### 3.3 草稿 → 发送

`openDraft` 把草稿写进面板 store 并打开右栏（`client.js:1394-1404`）。`DraftEditor` 用 `draft.at` 作为「新草稿到达」的信号重置模式与文本（`client.js:655-658`）。发送时 `api.startChild` 组装请求体（`client.js:669-685`、`client.js:1362-1393`）。

注意：请求体里带 `cwd`（`client.js:679`），但宿主半 `startAnswerChild` 从不读取该字段（`index.js:551-652` 全文中无 `cwd`）——它是无效参数。

---

## 4. 宿主路由表

7 条路由全部在同一个 `ctx.inject(['webServer', 'agents', 'subagents'])` 作用域内注册（`index.js:670`），因此三项服务任一缺失时整组路由都不存在。

| 方法 | 路径 | 参数 | 成功返回 | 用途 | 位置 |
|---|---|---|---|---|---|
| POST | `/answer-sidebar/create` | JSON body | `{ok, sessionId, turn}` | 建答疑子会话并投递第一问 | `index.js:671-695` |
| GET | `/answer-sidebar/progress` | `?parent=` | `{ok, turn, children}` | 父会话最新有答轮次 + 存活子会话 id | `index.js:698-724` |
| GET | `/answer-sidebar/coverage` | `?children=a,b` | `{ok, coverage}` | 一次性实测子会话覆盖的轮次区间 | `index.js:728-750` |
| GET | `/answer-sidebar/activity` | `?children=a,b` | `{ok, activity}` | 子会话「自身最后回答」时间戳 | `index.js:754-776` |
| GET | `/answer-sidebar/turns` | `?parent=&limit=` | `{ok, turns, total}` | 可引用轮次选择器数据 | `index.js:778-800` |
| POST | `/answer-sidebar/sync` | JSON body | `{ok, jobId, count, batches, first, last, chars}` | 启动增量同步作业 | `index.js:806-904` |
| GET | `/answer-sidebar/sync/state` | `?job=` | `{ok, status, done, total, error, resumeFrom, deliveredLast}` | 轮询同步作业进度 | `index.js:907-932` |

统一约定：响应一律 `content-type: application/json; charset=utf-8`（`index.js:42-45`）；请求体上限 `MAX_BODY = 1_000_000` 字节，超限直接 `destroy`（`index.js:47-63`）；所有路径都是 `kind: 'exact'` 精确匹配。

### 4.1 POST /answer-sidebar/create

- 请求体字段：`parentSessionId`（必填，`index.js:555-557`）、`question`（必填、trim 非空，`index.js:558-560`）、`mode`（`quote` / `digest` / `full`，非法值归一为 `quote`，`index.js:567`）、`turn`（可选轮号，`index.js:574`）、`quote`（可选，显式引用文本）、`selection`（可选，选区原文）、`label`（可选，子会话可见标签，`index.js:625`）。
- 校验顺序：方法非 POST → 405（`index.js:675-678`）；body 非 JSON → 400 `invalid-json`（`index.js:681-686`）；`agents` / `subagents` 缺失 → 500（`index.js:552-554`）；父会话不在活动表 → 500「主会话当前不是活动状态」（`index.js:562-565`）。
- 返回：`{ok: true, sessionId, turn}`（`index.js:689`）。`turn` 是**实际采用的轮次**，可能与请求里的 `turn` 不同（见 4.1.1）。
- `delivery: 'caller'`（`index.js:636`）保证子会话的回答不回传父会话上下文。

#### 4.1.1 引用解析优先级

`startAnswerChild` 按以下顺序决定 `quote` 与 `effectiveTurn`（`index.js:571-597`）：

1. `quote` 非空 → 直接截到 `QUOTE_BUDGET`（3000 字符），不再解析（`index.js:575-576`）。
2. `mode === 'quote'` 且给了 `turn` → `resolveQuote`；若该轮**没有助手正文**，自动回退到最新有答轮，并回传回退后的轮次（`index.js:577-581`、`index.js:156-164`）。
3. `mode === 'quote'` 且给了 `selection` → `locateSelectionTurn` 在父会话日志中找**包含该选区**的轮次（`index.js:582-592`）；找不到就只引用选区原文，标签记为「答疑 · 选区」，绝不引用无关的新轮（`index.js:585-588`）。
4. 其余 `quote` 情况 → `resolveQuote` 取最新有答轮（`index.js:593-597`）。

`full` 与 `digest` 会覆盖 `effectiveTurn`：前者取父会话最后有答轮（`index.js:602-606`），后者取同一值（`index.js:609-615`）。因为这两档在创建时已经吃下「全部历史」，快照点必须是历史的末尾而不是点击轮。

### 4.2 GET /answer-sidebar/progress

- 参数：`parent`（必填，缺失 → 400 `parent is required`，`index.js:708-711`）。
- 返回：`{ok: true, turn, children}`；`turn` 无有答轮时为 `null`（`index.js:712-719`）；`children` 仅在目录可读时出现（`index.js:718`）。
- `turn` 来自 `lastAnsweredTurn`（`index.js:215-233`）：遍历所有轮，只认同「有助手正文」的轮，取最大轮号——空轮/被闸拦掉的轮不计入。
- `children` 来自 `existingChildren`（`index.js:304-322`）：遍历 `sessionQuery.listSessions()`，按 `header.parentSession === parentSessionId` 过滤。它比父会话的 `subagentCatalog` 更可信——目录是只追加的，删掉的子会话仍留创建记录（`index.js:296-303`）。

### 4.3 GET /answer-sidebar/coverage

- 参数：`children` 逗号分隔，最多取前 40 个（`index.js:738`）。
- 返回：`{ok: true, coverage: { [childId]: [[first, last], ...] }}`，只包含**实测到非空区间**的子会话（`index.js:740-746`）。
- 实现：`childCoverage` 读子会话自身日志，正则 `/【第 (\d+) 轮】/g` 收集轮号（`index.js:344`），排序后把连续轮号压成区间（`index.js:349-355`）。
- 用途：只给「本地没有记录的旧子会话」一次性播种 x/y（`client.js:1091-1110`、`client.js:153-171`），不是每次开面板都调。

### 4.4 GET /answer-sidebar/activity

- 参数：`children` 同上，上限 40（`index.js:764`）。
- 返回：`{ok: true, activity: { [childId]: epochMs }}`（`index.js:765-773`）。
- `childOwnActivity` 只认「前一条 user 消息不是本插件注入物」的 assistant 消息（`index.js:483-507`）；判据是文本含 `【主会话新增上下文`，或 `source.kind === 'subagent-settled'`（`index.js:495-496`）。这样同步注入不会打乱「最新消息」排序。

### 4.5 GET /answer-sidebar/turns

- 参数：`parent`（必填，缺失 → 400，`index.js:792-795`）、`limit`（默认 40，`index.js:796`）。
- 返回：`{ok: true, turns: [{turn, user, assistant}], total}`（`index.js:797`）。
- `quotableTurns` 只收有助手正文的轮（`index.js:383-389`），用户/助手各截 70 字片段（`index.js:381`），`total` 是截断前的总数，`turns` 是最新 `limit` 个（`index.js:390-391`）。

### 4.6 POST /answer-sidebar/sync

请求体字段：

| 字段 | 类型 | 语义 | 位置 |
|---|---|---|---|
| `parentSessionId` | string | 源会话 | `index.js:822` |
| `childSessionId` | string | 目标子会话 | `index.js:823` |
| `full` | boolean | `true` 时忽略 `fromTurn`，从第 1 轮起（补全历史） | `index.js:824-829` |
| `fromTurn` | number | 起点（不含），缺省则在 `buildDelta` 中表示不限起点 | `index.js:827-829` |
| `toTurn` | number | 终点上限，补全模式只修 `1~y` | `index.js:830-843` |

- 起始校验：非 POST → 405（`index.js:810-813`）；body 非法 → 400（`index.js:816-821`）；`agents`/`subagents` 缺失或父会话不活跃 → 500（`index.js:834-838`）。
- 空增量：直接 200 `{ok: true, count: 0, batches: 0, jobId: null}`，不建作业（`index.js:844-847`）。
- 正常路径：`buildDelta` → `toTurn` 过滤 → `batchItems` → 建 job → **先发响应**再异步发批次（`index.js:840-869`）。
- 响应字段：`jobId`、`count`（本次轮数）、`batches`（批数）、`first`/`last`（轮次范围）、`chars`（`buildDelta` 统计的总字符数，`index.js:861-869`）。

### 4.7 GET /answer-sidebar/sync/state

- 参数：`job`，作业 id（`index.js:910-916`）。
- 命中返回 `{ok: true, status, done, total, error, resumeFrom, deliveredLast}`（`index.js:922-930`）；未命中 404 `job-not-found`（`index.js:918-921`）。
- `status` 只有三种取值：`running`（`index.js:853`）、`done`（`index.js:897`）、`error`（`index.js:889`）。

### 4.8 非路由的宿主注入

| 机制 | 作用 | 位置 |
|---|---|---|
| `systemPrompt.context` | 注入一行「结算记录只是内部记账」说明，`order: 950` | `index.js:937-943` |
| `agent/pre-step` 闸 | 一步输入只有结算通知时直接 `reject` | `index.js:948-956` |

---

## 5. 三档上下文的实现对比

| 维度 | quote（默认） | digest（全文摘要） | full（完整继承） |
|---|---|---|---|
| 客户端按钮 | 「引用第 N 轮 ▾」 | 「全文摘要」 | 「完整继承」 |
| 子会话 provider | `spawn` | `spawn` | `fork` |
| provider 选择位置 | `index.js:624` | `index.js:624` | `index.js:624` |
| 进入子会话的内容 | 一轮问答，每侧 ≤ `QUOTE_BUDGET`（3000 字符），只留最后两个 part | 全部有答历史；> 24000 字符改为分层摘要 | 父会话全部已完成轮的前缀 seed |
| 提示词合成 | `composePrompt`：问题在前、引用在中、护栏在后（`index.js:174-186`） | `composeDigestPrompt`：问题在前、`【主会话记录】`或`【主会话进展摘要】`在中、护栏在后（`index.js:463-473`） | 仍走 `composePrompt`，但 quote 为空（`index.js:629-631`） |
| 引用来源 | `resolveQuote` / `locateSelectionTurn` / 显式 `quote` | `buildDelta(fromTurn=0)` + 可选压缩 | 不需要 quote，fork 自己带历史 |
| 快照轮 | 实际引用轮（可能回退） | 父会话最后有答轮（`index.js:613-614`） | 父会话最后有答轮（`index.js:603-605`） |
| 客户端记录的 x | 该轮号 | 1（`client.js:103`） | 1（`client.js:103`） |
| 标签 | `答疑 · 第 N 轮` / `答疑 · 选区` / `答疑` | `答疑 · 全文摘要`（宿主兜底 `答疑 · 全文摘要（原文）`） | `答疑 · 完整继承` |
| 上下文代价 | 最小 | 中（摘要文本，可能丢细节） | 最大（全量历史，子会话容易「接着干活」） |

补充事实：

- digest 的摘要调用用**父会话自己的** `parent.modelSelection`（`index.js:610`），经插件可见的 `llm` 服务 `llm.stream` 发起（`index.js:409-416`），`maxTokens: 1600`（`index.js:414`），系统提示要求「简体中文、800 字以内」（`index.js:27-31`）。
- 分层逻辑：整体 ≤ 24000 字符直接原文投递（`index.js:438`）；否则按 30000 字符分块逐块摘要（`index.js:440-446`）；合并后仍 > 24000 再归并一次（`index.js:447-451`）。
- **压缩失败不降级丢内容**：任何一块摘要失败就整体回退为原文投递（`index.js:443-444`）。
- 客户端三档按钮是写死的三个 `button`（`client.js:694-711`），`MODES` 常量（`client.js:176-180`）已不被引用。

---

## 6. 轮次模型

### 6.1 一轮的文本从哪来

`turnTextParts` 单遍扫描会话日志，产出 `Map<轮号, [{role, text}]>`（`index.js:86-116`）：

- 以 `turn/start` 事件的 `data.turn` 切轮（`index.js:95-98`）。
- `user/message` 收 `data.content` 的 text 块（`index.js:100-106`）。
- `assistant/message` 收 `data.message.content` 的 text 块（`index.js:110-113`）。
- **压缩检查点被丢弃**：以 `This is an automatically generated checkpoint` 开头的用户消息不进任何子会话（`index.js:106`）。

### 6.2 「有答轮」判据

`isQuotable(parts)` 要求该轮至少有一个 `助手` part（`index.js:119-121`）。这是引用、最新轮、可引用列表三处的共同判据。

### 6.3 空轮（被 pre-step 闸拦掉的回合）

- `lastAnsweredTurn` 只统计 `isQuotable` 的轮（`index.js:225-228`），因此被闸拒绝、没有助手输出的回合不会抬高「最新轮」。
- 这修掉了「每次同步后永远落后 1 轮」的问题（`PROGRESS.md:51`）。

### 6.4 同步 delta 的判据与最新轮不同

`buildDelta` 的过滤条件与进度口径一致，都是 `isQuotable`（要求该轮有助手正文，`index.js:260-265`）。也就是说：

- 「最新轮 / x」（`lastAnsweredTurn`）要求**有助手正文**；
- 「同步 delta」只要求**有任意文本**，只有用户消息的轮也会被算进 delta。

两者判据不同是源码事实；至于「被闸拦掉的回合是否真的会在父会话日志里留下 user 消息」，本次未实测，标注**未验证**。若会留下，则该轮会出现在下一次同步的 delta 里。

### 6.5 引用文本的裁剪

`formatQuote` 只取该轮最后两个 part，每侧超 `QUOTE_BUDGET` 截断并加省略号（`index.js:124-129`）。

---

## 7. 覆盖范围模型（x / y / full / digest）

### 7.1 存储

- 键：`dsh-answer-sidebar:turns:v1`（`client.js:38`）。
- 值：`{ [childId]: { x, y, full, digest } }`（写入点 `client.js:106-111`）。
- 语义：该子会话「携带」父会话第 x…y 轮，闭区间（`client.js:53-56`）。
- 另有面板 store 键 `dsh-answer-sidebar:v4`，存 `{ [parentId]: { children, draft } }`（`client.js:37`、`client.js:182-184`）；排序偏好键 `dsh-answer-sidebar:sort:v1`（`client.js:39`）。

### 7.2 建立：创建时定 x

`rememberTurn(childId, turn, full, digest)`（`client.js:99-114`）：

- `x = (full || digest) ? 1 : turn`（`client.js:103-108`）——完整继承与全文摘要都覆盖全史，起点固定为 1；只有引用档钉在具体轮。
- `y = turn`，`turn` 来自 `/create` 响应里宿主回传的**实际采用轮**（`client.js:1387`）。

### 7.3 推进：同步推 y，补全重置 x

`advanceSpan(childId, last, resetX)`（`client.js:117-132`）：

- `y = Math.max(previousY, last)`——只增不减（`client.js:126`）。
- `x = resetX ? 1 : Math.min(previousX, last)`（`client.js:125`）——注意非补全路径是 `Math.min`，理论上可能把 x 往小推；因为 `last` 通常 ≥ `previousX`，实践中等价于不变。
- 调用点：同步成功且 `full === true` 时传 `resetX = true`（`client.js:1065-1066`）。

### 7.4 兼容旧形状

`normalizeEntry` 读时归一（`client.js:75-96`）：纯数字 → `{x: v, y: v}`；`{x,y,digest}` → digest 时把 x 强制回 1（`client.js:79-81`）；`{ranges}` → 取最小起点与最大终点；`{t, full}` → full 时 x=1。这修掉了「摘要子会话胶囊显示成 `摘要 112 轮`」的历史坏数据（`PROGRESS.md:55`）。

### 7.5 旧会话播种

面板挂载/刷新时调 `/progress` 拿 `children`，对**本地没有记录**的 id 调 `/coverage` 一次性播种（`client.js:1091-1110`）；`seedCoverage` 明确跳过已有记录（`client.js:157`），所以播种不会覆盖本地新值。

### 7.6 展示与派生

- 胶囊文案：`x === y ? "y" : "x ~ y"`（`client.js:139-142`），前缀 `继承 ` / `摘要 `（`client.js:1230-1235`）。
- 落后轮数：`parentTurn - y`，`> 0` 才出现「补全后续」按钮。
- 「补全历史」仅在 `x > 1` 时出现（`client.js:1221`）——x=1 表示它本来就覆盖全史，没有历史可补。
- `parentTurn` 不再只在挂载/创建/同步后刷新：`PanelBody` 的 `/progress` effect 还依赖主会话 `SessionSummary.updatedAt`（新 prompt）与 `running`（Turn 开始/结束），并在 `window.focus` / `document.visibilitychange`（恢复可见）时重拉，使用递增请求序号防止旧响应覆盖新值。否则右侧栏 `keepMounted` 的面板会停在旧 `parentTurn`（如 3），`lag = 3 - y(3) = 0`，只剩 `x > 1` 的「补全历史」。修复见 0.36.4。

---

## 8. 同步作业模型

### 8.1 分批

`batchItems(items, charLimit, turnLimit)`（`index.js:279-294`）：

- 每轮计 `item.body.length + 16`，那 16 是轮标记与换行的固定开销（`index.js:283`）。
- 触发切批：累计超 `SYNC_BATCH_CHARS`（30000）**或**当前批已达 `SYNC_BATCH_TURNS`（5）轮（`index.js:284`）。
- 切批有保护：只有当前批非空才切，因此**单轮超 30000 字符时会独占一批并突破上限**（`index.js:285`）。「每批 ≤30000 字」是常规上限，不是硬保证。

### 8.2 作业状态

作业对象存在宿主内存 `Map` 里（`index.js:805`）：`{ id, total, done, status, error, resumeFrom, deliveredLast }`（`index.js:849-857`）。Map 上限 20，超了删最早插入的一条（`index.js:858`）。**进程重启即丢**，不会有持久化。

### 8.3 发送循环

响应发出后才开始逐批发送（`index.js:872-898`）：

- 每批头部包含「第 k/n 批」、本批覆盖的轮次区间、总轮数与约多少 k 字，并要求子会话只回一行确认（`index.js:877-882`）。
- 正文按 `【第 N 轮】` 分块（`index.js:883`）——这些标记也是 `/coverage` 事后复算区间的依据（`index.js:344`）。
- 通过 `subagents.sendMessage(parent, childSessionId, ...)` 发送（`index.js:885-887`）。
- 成功后 `done = index + 1`、`deliveredLast = last`（`index.js:894-895`）；全部成功置 `status = 'done'`（`index.js:897`）。

### 8.4 失败与续传

- 失败时：`status = 'error'`，`error` 记原因，`resumeFrom` 记**该失败批的首轮**，`deliveredLast` 记最后成功送达的批（宿主侧）。
- 客户端轮询到 `error` 时把 `resumeFrom` 存进面板状态 `resumeAt[childId]`，并提示「再点『补全后续』将从第 N 轮续传」。
- 再点「补全后续」时，若该子会话有 `resumeAt`，客户端改传 `fromTurn = resumeFrom - 1`（`fromTurn` 是排他下界），宿主据此只重建断点之后的 delta；**本次已送达的批次不会重发**。没有 `resumeAt` 时才退回本地 `y`。
- 续传成功或作业正常完成后，客户端会清掉该子会话的 `resumeAt`。

### 8.5 进度与超时

- 客户端每 500ms 拉一次 `/sync/state`，最多 900 次（约 450 秒）（`client.js:1038-1039`）。
- `running` 时把行内状态更新为 `done/total 批`（`client.js:1047-1049`）；超时报「同步超时」（`client.js:1077-1079`）。
- 同一面板同时只允许一个同步作业：`syncing !== null` 直接 return（`client.js:1019`）。

### 8.6 补全历史（repair）

- 客户端入口：`onSync(id, 0, true, rowTurn)`（`client.js:1267`），即 `full: true` + `toTurn = y`。
- 宿主：`full` 把 `fromTurn` 强制为 0（`index.js:826-829`），再用 `toTurn` 过滤 `item.turn <= toTurn`（`index.js:841-843`）。
- 结果是只重发 `1 ~ y`，不会把父会话后来的轮次带进来（`PROGRESS.md:57`）。
- 二次确认：第一次点只把按钮变琥珀色并起 5 秒倒计时，第二次点才真正发（`client.js:989-1011`、`client.js:1264-1275`）。

---

## 9. 结算通知与 pre-step 闸的时序

事实前提（DSH 0.3.0-rc.4）：子会话 run 一结算，Host 就从常驻表移除它，与插件是否 `dispose` 无关；此后任何「答完再追问」或同步都走 `restoreTarget → materialize`，delivery 缺省为 `parent`（`dsh-subagent/src/manager.ts:1088`），必然向父会话投一条结算记录。因此 `delivery: 'caller'`（`index.js:791`）只保证**首问**的回答不回传。主会话 `running` 时 `notifySettlement` 用 `steer` 把通知写进 `next-step`（`manager.ts:1323-1338`）；空闲时写进 `next-turn` 并唤醒一个新 Turn。

插件不阻止宿主写出这条记录（公开 API 做不到），而是三层处理：

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as 父会话
    participant C as 答疑子会话
    participant H as 宿主半
    U->>P: 提问（主会话一轮）
    P->>H: POST /create
    H->>C: startActivation(delivery: caller)
    C-->>H: 首问回答（不回传父会话）
    Note over H: 首次答复不通知父会话；追问/同步恢复后默认 parent delivery
    C-->>P: Host 投递结算记录<br/>「Background subagent answer-… finished」
    alt 主会话运行中（通知进 next-step）
        P->>H: inbox/inserted → 同步 remove(message.id)
        Note over P: 当前步骤后继续原 Turn<br/>不产生 blocked
    else 主会话空闲（通知进 next-turn，唤醒新 Turn）
        P->>H: agent/pre-step（新 Turn step=1，仅结算通知）
        H-->>P: { kind: 'reject' }（在调用 next 前）
        Note over P: 外层 time-context 等也短路<br/>无模型请求、无助手回复<br/>日志留一条 0 步 blocked 空 Turn
    end
```

1. **提示侧**：`systemPrompt.context` 注入一行说明（`index.js:1335-1341`），让父模型把结算记录当内部记账，不转述、不改答案（文案见 `index.js:827-833`）。
2. **运行中主路径**：`agent/inbox/inserted` 监听器在父 `agent.status === 'running'` 且消息是 `isAnswerSettlement(message)` 时，同步调用 `agent.inbox.remove(message.id)` 撤下刚由宿主 `steer` 写入 `next-step` 的通知（`index.js:1365-1380`）。移除发生在 `Agent.send → inbox.splice → emit inserted → wakeDriver` 的同步序列内、循环下一次 claim 之前，所以父会话回到完全正常的无通知路径：上一答复已完成则自然 `completed`；工具调用步骤后继续原 Turn。只处理 `answer-` 答疑通知；空闲父会话的通知不在此移除。
3. **pre-step 闸（空闲唤醒/运行竞态兜底）**：钩子带 `{ prepend: true }` 注册，但 Cordis `waterfall` 中 agent 作用域或其他后注册的 prepend 监听器仍可能包在插件外层（0.36.4 实测 `time-context` 即如此）。因此不能只靠返回空 `enter`：外层监听器会在其后继续追加时间/运行时快照，把空唤醒变成带 snapshot 的模型请求（0.36.4 回归）。现在的决策：
   - 输入非空、含本插件答疑结算通知，且**全部**是通知、`payload.step === 1`（空闲唤醒的新 Turn 首步）：在 `await next()` **之前**直接返回 `{kind:'reject'}`。所有外层监听器见到 `reject` 立即返回，不再追加任何消息；rc4 `agent-loop` 把该 Turn 记成 0 步 `blocked` 后结束，不调用模型、不产生助手回复。
   - `payload.step > 1`（运行竞态兜底，正常已被 inbox 撤下）：先 `await next()` 让其他插件完成处理；全部是通知时返回 `{kind:'enter', messages: []}`；下游 `reject` 原样透传。
   - 通知与真实用户消息同批：先 `await next()`，再从最终 `enter.messages` 中过滤掉通知，保留真实消息与其他插件的上下文；绝不因一条记账通知把真实用户输入 reject 掉。

**为什么运行中不能 `reject`**：DSH 0.3.0-rc.4 的 `agent-loop/src/agent.ts:335-339` 把 pre-step 的 `reject` 作为 `turnEnds={kind:'blocked'}` 并结束当前 Turn。主会话运行中若在其后续步骤被 reject，会截断剩余工作（0.36.3 修复的问题）。所以运行中靠 inbox 撤下，只有空闲新 Turn 第一步才 reject。

`isAnswerSettlement` 的双重判据（`index.js:198-208`）：`message.source.kind === 'subagent-settled'`，且文本以 `Background subagent answer-` 开头（本插件子会话名固定为 `answer-<uuid8>`）。

0.36.5 语义下的取舍：结算通知是收件箱记账，不进入模型输入；运行中的主会话不被打断；空闲时不再出现助手对空输入自说自话，但父日志会保留一条无模型请求的 0 步 blocked 空 Turn（这是 rc4 下对任意监听顺序都稳健的最小代价；引用轮次/已作答轮次统计本来就跳过无助手正文的轮次）。

---

## 10. 客户端槽位与入口

| 槽位 | 组件 | 作用 | 位置 |
|---|---|---|---|
| `conversation.chat.assistant-actions` | `AnswerAction` | 回复动作行的圆问号按钮，`order: 30` | `client.js:1562-1564` |
| `sidebarRightTabs.register` | — | 注册「答疑」右栏 tab，`keepMounted: true` | `client.js:1566-1573` |
| `sidebar.right.pane.tab` | `Panel` | tab 主体，并声明子槽 `answer-sidebar.conversation` | `client.js:1578-1582` |
| `answer-sidebar.conversation` | `ConversationHost` | 用 `conversation.content` factory 内嵌子会话对话 | `client.js:1584-1586`、`client.js:549-555` |
| `sidebar.right.pane.tab.title` | `TabTitle` | tab 标题「答疑」 | `client.js:1588-1590` |
| `shell.overlay` | `SelectionEntry` | 划选浮层，`order: 60` | `client.js:1592-1594` |

> DSH 0.3.0 起槽位改为严格声明制，且官方移除了 `conversation.session.header.actions.subagent.footer`；该注册已删除（向未声明槽位注册会抛错并回滚整个客户端插件）。其余槽位在 0.3.0-rc.2 仍存在。

关键约束：**声明子槽时必须在注册对象里带 `children`**（`client.js:1581`），否则 tab 主体拿不到 `renderSlot` 与 `SessionProvider`（`PROGRESS.md:23`）。

面板列表的数据来源（`client.js:842-856`）：

- 子代理会话不在全局 `sessions.byId`，只在父会话摘要的 `projectionValues.subagentCatalog` 里（`client.js:845-848`、`PROGRESS.md:104`）。
- 面板只显示本插件的子会话：`label.startsWith('答疑') || name.startsWith('answer-')`（`client.js:852-856`）。
- 目录是只追加的，还要过滤「没有活会话」的条目：`/progress` 的 `children` 集合 + `updatedAt > 0`，新建的给 90 秒宽限（`client.js:865-872`、`client.js:949-951`）。

主题样式：按钮、胶囊、输入框一律用主题变量 + `color-mix()` 合成（`client.js:291-330`）。特别注意 `--dsw-alias-brand-primary` 在本主题是**中性色**（浅色近黑/深色近白），蓝色必须用 `--dsw-static-blue-500`（`client.js:345-349`，背景见 `PROGRESS.md:35`）。

---

## 11. 关键常量表

| 常量 | 值 | 位置 | 用途 |
|---|---|---|---|
| `MAX_BODY` | `1_000_000` | `index.js:21` | 请求体字节上限 |
| `QUOTE_BUDGET` | `3000` | `index.js:22` | 引用/选区单侧截断（`index.js:127`、`index.js:576`、`index.js:588`） |
| `DIGEST_THRESHOLD` | `24000` | `index.js:25` | 超过才摘要（`index.js:438`），二次归并同阈值（`index.js:448`） |
| `DIGEST_CHUNK` | `30000` | `index.js:26` | 分块摘要的块大小（`index.js:441-442`） |
| `SYNC_BATCH_CHARS` | `30000` | `index.js:38` | 每批字符上限（`index.js:848`） |
| `SYNC_BATCH_TURNS` | `5` | `index.js:40` | 每批轮数上限（`index.js:848`） |
| 每轮批内开销 | `16` | `index.js:283` | `batchItems` 计费时额外加的字数 |
| 摘要输出上限 | `maxTokens: 1600` | `index.js:414` | `llm.stream` 单次生成上限 |
| 摘要目标长度 | 800 字 | `index.js:30` | 系统提示里的软约束 |
| 子会话名前缀 | `answer-` + uuid 前 8 位 | `index.js:626` | 闸与列表过滤都依赖它 |
| 同步作业表容量 | `20` | `index.js:858` | 超限淘汰最早插入项 |
| `children` 参数上限 | `40` | `index.js:738`、`index.js:764` | coverage / activity 一次最多测 40 个 |
| 可引用轮次默认 | `40` | `index.js:796`、`client.js:1497` | `/turns` 默认返回最新 40 轮 |
| 轮次片段长度 | `70` | `index.js:381` | 选择器里用户/助手各 70 字 |
| 选区轮号定位门槛 | 前 `80` 字符、至少 `2` 字符 | `index.js:521-522` | `locateSelectionTurn` 匹配窗口 |
| 选区长度上限 | `1200` | `client.js:372` | 超过不显示浮层 |
| 同步轮询 | `500ms` × `900` 次 | `client.js:1038-1039` | 单次同步最长观察约 450 秒 |
| 新建宽限期 | `90000ms` | `client.js:871` | 刚建的子会话不被「无活会话」过滤掉 |
| 补全确认倒计时 | `5s` | `client.js:997` | 二次确认自取消 |
| 行内提示存活 | `6000ms` | `client.js:1016` | flash 文案自动消失 |
| 引用预览截断 | `110` | `client.js:745` | 草稿区引用块 |
| 标签轮号解析 | 正则 `第\s*(\d+)\s*轮` | `client.js:1202` | 本地无记录时从创建标签反解轮号 |

---

## 12. 已知限制与设计取舍

引用 `PROGRESS.md` 的原始结论，并补上本次读码发现的边界。

### 12.1 机制性限制（源码/PROGRESS 有据）

- **「静默注入主会话」不可行**：`agent.send(msg, 'next-turn', false)` 需要活着的子会话 Agent，但子会话一结算就被销毁；本地 link 安装的插件也无法解析裸包名 `@deepseek-ai/dsh-llm`（`PROGRESS.md:111`）。因此同步只能走「往子会话里推」的方向。
- **结算记录必然产生**：恢复路径的 delivery 缺省为 `parent`，公开 API 无法在恢复时指定 `caller`（`PROGRESS.md:113`）。插件只能靠提示 + pre-step 闸缓解。
- **同步作业不持久**：状态在内存 `Map`（`index.js:805`），进程重启后 `/sync/state` 一律 404。
- **作业表会淘汰**：超过 20 个作业删最早一条（`index.js:858`），长时间挂着的老作业会查不到。
- **`batchItems` 的字符上限不是硬保证**：单轮超限会独占一批并突破 30000（`index.js:285`）。
- **轮次判据已统一**：「最新轮/x」与「同步 delta」都要求助手正文（`index.js:225-228`、`index.js:260-265`）；宿主记账消息（压缩检查点、结算通知）在 `turnTextParts` 阶段即被过滤，因此不会再进 delta。
- **摘要必然有损**：digest 档把历史压成 ≤800 字要点，细节丢失是设计取舍；压缩失败才回退原文（`index.js:443-444`）。
- **full 档会把子会话变成「继续干活」的人**：fork 全量 seed 后子会话倾向当项目延续而非答疑，因此仍是高级选项（`index.js:10-14`、`PROGRESS.md:14`）。
- **无删除，只有归档**：DSH 没有删除会话 API（`PROGRESS.md:101`、`PROGRESS.md:118`）；面板只提供 `archiveSession` / `unarchiveSession`（`client.js:1442-1455`）。
- **归档子会话在官方弹层仍会列出**，打开会跳回主页，所以单独加了 `ArchivedHint` 说明（`client.js:1309-1336`）。

### 12.2 设计取舍

- **隐藏与可驱动之间选可驱动**：手建 `origin:'subagent'` 的会话能隐藏但不可驱动，最终改走 `subagents.startActivation`（`index.js:1-15`、`PROGRESS.md:102`）。
- **面板列表不做全量扫描**：x/y 存本地（`client.js:53-56`），只在缺记录时用 `/coverage` 播种一次（`client.js:1091-1110`），避免每次开面板读几十份日志。
- **同步按轮切批而不是截断**：宁可多发几条消息，也不丢轮（`index.js:237-242`、`PROGRESS.md:43-44`）。
- **补全只修 1~y**：用 `toTurn` 把补全限制在子会话已有终点，防止修复动作顺手把新轮次带进来（`index.js:830-843`、`PROGRESS.md:57`）。
- **问题排在最前**：`composePrompt` 把问题放在护栏之前，因为 Host 用首条消息生成标题，护栏开头会得到「你是一个答疑助手，只回答下…」这样的标题（`index.js:182-185`）。
- **`delivery: 'caller'` + 结算即 dispose**：曾尝试常驻复用（0.11.2），因 Host 在结算时就删常驻而无效，已回退（`index.js:639-650`、`PROGRESS.md:25`）。

---

## 13. 未验证事项

以下内容本次没有实证，不要在别处当结论引用：

1. 被 `agent/pre-step` 拒绝的步骤是否会在父会话日志里留下 `user/message`（决定它是否进入下一次同步 delta）。
2. 宿主半在 `webServer` 就绪前的行为（此时 7 条路由是 404 还是连接失败，未测）。
3. 同步批次送达后子会话是否严格只回一行确认（提示词要求如此，`index.js:880`，本次未跑真机）。
4. `fork` provider 的 seed 边界（是否含当前未完成轮）由 Host 实现决定，本仓库未验证。
5. `/coverage` 在子会话日志很大时的耗时（逐条读全量事件，`index.js:337-348`）。

---

## 14. 源码里的陈旧注释与技术债

读码时发现、且已核实的偏差（写文档时以代码为准）：

| 现象 | 位置 | 说明 |
|---|---|---|
| 一段孤立文档注释指向不存在的函数 | `index.js:74-80` | 描述「one completed Turn」，紧跟其后的却是单遍扫描的 `turnTextParts` |
| 批大小注释挪到了别的常量上方 | `index.js:32-33` | 「Per-message ceiling for one sync batch」挂在 `SYNC_STATE_PATH` 之上，真正的常量在 `index.js:38-40` |
| 「Reference picker」注释挂在 activity 路由上方 | `index.js:752-753` | 实际 turns 路由在 `index.js:778` |
| 客户端发了一个宿主从不读的字段 | `client.js:679` | `cwd` 在 `index.js` 全文不存在 |
| 客户端仍解析 `/progress` 不再返回的字段 | `client.js:1538` | 宿主只发 `ok/turn/children`（`index.js:715-719`） |
| 死代码 | `client.js:176`（`MODES`）、`client.js:232`（`rememberChild`）、`client.js:238`（`forgetChild`）、`client.js:271`（`childLabel`）、`client.js:287`（`BTN_QUIET`）、`client.js:625`（`TurnEntry`） | 全文仅剩声明行，无引用点（`ops_grep` 核实） |
| 写死颜色的兜底样式 | `client.js:526-532`、`client.js:608-616` | `ANSWER_CSS` 遵守「只用主题变量」；但划选胶囊与动作按钮的**兜底**分支写了 `#ffffff`、`rgba(154,154,154,1)`、`#fff`、`rgba(28,28,30,.96)`、`rgba(63,126,247,.6)` 等硬编码色 |
| 文件行数与口头描述不符 | `index.js` 958 行、`client.js` 1612 行 | 早期口头估计的「约 800 / 约 1500」已过时 |
