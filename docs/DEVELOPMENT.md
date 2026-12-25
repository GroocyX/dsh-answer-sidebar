# dsh-answer-sidebar 开发指南

> 配套文档：[ARCHITECTURE.md](./ARCHITECTURE.md)。本文所有 `文件:行号` 相对 REPO 根，行号取自源码实测；标注「未验证」的条目没有直接证据。

---

## 1. 环境前提

| 项 | 值 | 来源 |
|---|---|---|
| 运行环境 | DSH Desktop `0.3.0-rc.4`（0.36.3–0.36.4 修复的验证环境；适配基线为 `0.3.0-rc.2`）；要求见 `package.json` 的 `engines.dsh` | `PROGRESS.md` |
| profile | `desktop` | `PROGRESS.md:129` |
| 安装方式 | 以本地路径 `plugin_manager install_bundle` 安装 | `PROGRESS.md:3` |
| 宿主服务依赖 | `webServer`、`agents`、`subagents` | `index.js:670` |
| 宿主提示依赖 | `systemPrompt` | `index.js:937` |
| 客户端注入包 | `ui-conversation`、`ui-sidebar-right`、`api-session-controller` | `package.json:50-54` |
| 脚本需要的环境变量 | `$env:DSH_NODE_EXECUTABLE` | `dev-host.ps1:9`、`dev-client.ps1:10` |

两个 `dev-*.ps1` 都直接用 `$env:DSH_NODE_EXECUTABLE` 调 `--check`。这个变量是 DSH 会话环境注入的；**在普通 PowerShell 窗口里是否仍有值，未验证**——没有就手动指向 DSH 自带的 node/electron 可执行文件，否则 `& $null` 会直接报错。

本轮实测的有效 GUI 源是 `http://127.0.0.1:54144`，客户端的所有请求都走相对路径（`client.js:1365`、`client.js:1458`、`client.js:1482`），因此 curl 打同一源即可，见第 6 节。

**文档硬约束**：只允许改动 `docs/` 下的两个文件；改代码请另开分支或另行说明。

---

## 2. 两个开发脚本

两个脚本都只做「语法检查 + 提示」，**不执行任何安装动作**，真正的 remove/install 要在 `plugin_manager` 里做。

### 2.1 `dev-host.ps1`（22 行）

| 行 | 做什么 |
|---|---|
| `dev-host.ps1:1-2` | 注释说明定位：宿主改动**不会被客户端 HMR 感知**，必须 `remove_bundle` + `install_bundle` |
| `dev-host.ps1:3` | `$ErrorActionPreference = 'Stop'`，出错即停 |
| `dev-host.ps1:4-6` | 用脚本自身位置拼出 `index.js`，不存在直接 `throw` |
| `dev-host.ps1:8` | `$env:ELECTRON_RUN_AS_NODE = '1'`，让 electron 以纯 node 方式运行 |
| `dev-host.ps1:9` | `& $env:DSH_NODE_EXECUTABLE --check $index`，只做语法检查，不执行 |
| `dev-host.ps1:10` | 立即清空该环境变量，避免污染后续命令 |
| `dev-host.ps1:11-16` | `--check` 成功时无输出；有输出才打印，否则打印「语法检查通过」 |
| `dev-host.ps1:18-22` | 打印重装步骤（见 2.3） |

### 2.2 `dev-client.ps1`（21 行）

| 行 | 做什么 |
|---|---|
| `dev-client.ps1:1-3` | 注释记录 HMR 机制：`@deepseek-ai/dsh-client-hmr` 每 500ms 轮询客户端 bundle 的 `mtime/ctime/size`，变化即通过 `/plugins/events`（SSE）热替换模块 |
| `dev-client.ps1:4-7` | 定位 `client.js`，不存在抛错 |
| `dev-client.ps1:9-17` | 同上的 `ELECTRON_RUN_AS_NODE` + `--check`：只查语法 |
| `dev-client.ps1:19-20` | **轻触 `LastWriteTime = Get-Date`**：HMR 只认时间戳与大小，内容微调后 mtime 可能同秒，所以强制刷新 |
| `dev-client.ps1:21` | 提示约 500ms 内生效；桌面客户端没有浏览器刷新，未生效就等下一轮，必要时重启应用 |

副作用提示：`dev-client.ps1` 会改文件 mtime。如果装了文件监视/同步工具，这一次 touch 会被当成一次改动。

### 2.3 三条改动路径

| 改哪里 | 生效方式 | remove/install | 重启 DSH |
|---|---|---|---|
| 只改 `client.js` | 存盘后跑 `dev-client.ps1`，约 500ms 热替换 | ❌ | ❌ |
| 改 `index.js`（路由、解析、提示、闸） | `remove_bundle` → `install_bundle` | ✅ | 仅当新增宿主服务依赖时 |
| 改 `package.json` / `cordis.patch.yml` | 同宿主：必须重装 | ✅ | 视改动而定 |
| 改 `locale/*.json`、`icon.svg` | 随 bundle 重读，按经验需重装 | ✅ | ❌ |

**为什么客户端不用重装**：客户端半是独立模块，由页面侧 `window.__ModuleLoader__.load` 注册（`client.js:15`），HMR 直接按文件指纹替换它（`dev-client.ps1:2-3`）。

**为什么宿主必须重装**：宿主半靠 `cordis.patch.yml` 的 `insert` 行进入插件树（`cordis.patch.yml:1-3`），`apply(ctx)` 只在加载时执行一次（`index.js:669`）——路由注册（`index.js:671` 起）、系统提示（`index.js:938`）、`agent/pre-step` 钩子（`index.js:949`）都发生在那一刻。HMR 只盯客户端 bundle，不会重新 apply 宿主。推测底层原因是 Electron/Node 侧 ESM 模块缓存不会因子文件时间戳变化而失效，**该机制本身未在源码内验证**，但「必须重装」是本仓库反复验证过的操作事实（`PROGRESS.md:92`、`dev-host.ps1:2`）。

**为什么有时还要重启**：`dev-host.ps1:22` 的口径是「仅当宿主服务本身有变化（新服务依赖）才需要重启」。新增依赖意味着 `ctx.inject([...])` 的名单变了（如 `index.js:670`、`index.js:937`、`index.js:948`），这类可用性由启动阶段决定；具体哪些服务算「启动期固定」**未验证**，保守做法是新增 inject 后重启一次。

### 2.4 重装命令（参数取值）

```
plugin_manager  action: remove_bundle   target: dsh-answer-sidebar
plugin_manager  action: install_bundle  target: <REPO 绝对路径>
```

步骤原文见 `dev-host.ps1:19-22`。两条命令都需要 `danger-full-access`，见 4.3。

---

## 3. 改动前的自检顺序

1. 先读源码确认要改的逻辑当前在哪：宿主解析类在 `index.js:86-543`，客户端状态类在 `client.js:53-256`，UI 在 `client.js:361-1307`。
2. 改完先 `node --check`（两个脚本的 9-17 / 8-16 段），语法错误不要交给 HMR。
3. 客户端再 touch mtime；宿主再 remove + install。
4. 按第 5 节清单跑一轮真机，别只看「没报错」。

---

## 4. 常见坑

### 4.1 TDZ：state 声明顺序

React 函数组件里，`useState` 必须在任何**在本次渲染早期读取它**的派生值之前声明，否则抛 `Cannot access before initialization`（TDZ）。

- 代码里的现存约束：`PanelBody` 顶部专门注明 `parentTurn` / `liveChildren` 必须早于派生列表，因为 `hasLiveSession` 在同一次渲染里读它们（`client.js:808-811`）。
- 历史事故：0.16.1 引入 `liveChildren` 过滤后，面板直接崩在 `Cannot access before initialization`，修法就是把两个 state 提到顶部（`PROGRESS.md:41`）。
- 经验规则：**任何会被 `filter` / `sort` 回调捕获的 state，声明点必须在使用它的 `const` 之前**。不要指望函数提升——箭头函数体在声明之后才执行，但 `const visible = ...` 这一行本身会先读 `liveChildren`。

### 4.2 SQLite / 投影缓存

面板的列表不是查会话表，而是读父会话摘要里的投影：

- `ownSummary.projectionValues.subagentCatalog`（`client.js:845-848`）——子代理会话**不在**全局 `sessions.byId` 里（`PROGRESS.md:104`）。
- 因此「删了日志但投影还在」会导致面板列出幽灵子会话，点开报 not-found。清理必须连 `session_projcache` 一起处理（`PROGRESS.md:101`）。
- 插件自身的兜底：`/progress` 额外返回真实存在的 `children`（`index.js:304-322`、`index.js:715-719`），客户端再用它二次过滤（`client.js:865-872`）。
- 读会话内容一律用 `sessionQuery.readSession()`，不要用 `listEvents()`——后者只有事件信封、没有 `data`（`PROGRESS.md:105`）。宿主半全部按此实现（如 `index.js:147`、`index.js:249`、`index.js:337`）。

调试投影是否过期：先 `curl` `/answer-sidebar/progress?parent=...` 看 `children`，再对比面板实际渲染的行；不一致就是投影/本地记录的问题。

### 4.3 只读沙箱与提权

- `remove_bundle` / `install_bundle` 属于**改变 profile** 的操作，`plugin_manager` 对每次调用都要求 `danger-full-access` 或当次审批。
- 在审批被禁用的会话里（例如被委派的子会话），提权请求会被**自动拒绝**——不要反复重试，也不要用别的 shell 绕。把这步交回用户，或在权限更宽的会话里执行。
- 只读操作不需要提权：`node --check`、读文件、`curl` 7 条路由里的 5 条只读路由（`create` / `sync` 是 POST，见第 6 节）。
- 如果 workspace 写入被 ACL 拒绝（而不是被策略拒绝），那是另一类问题，按 `diagnose-windows-sandbox-acl` 的处理方式先取证再修。

### 4.4 PowerShell 引号与 BOM

- Windows PowerShell 5.1 里 `curl` 是 `Invoke-WebRequest` 的**别名**，不是 curl 本体。示例命令要么显式写 `curl.exe`，要么在 MSYS bash 里跑（本仓库的 `dev-*.ps1` 用的是 PowerShell，两者不要混用）。
- 传 JSON body 时，PowerShell 对内层双引号的转义规则与 bash 不同，容易把 `{"a":"b"}` 传成残缺串。稳妥做法：把 body 写进临时文件，用 `curl.exe --data-binary "@body.json"`（该写法在本仓库未实测，**未验证**）。
- 写 `~/.dsh` 下的 JSON（`workspace.json`、`profiles/*/package.json`）**必须**用 Node `JSON.stringify(obj, null, 2)`；`Set-Content` / `Out-File -Encoding utf8` 会写入 UTF-8 BOM，DSH 的 `JSON.parse` 不剥 BOM，会导致工作区注册表加载失败（`PROGRESS.md:101`）。写完全部验证首三字节不是 `EF BB BF` 且 `JSON.parse` 通过。

### 4.5 先校验后落盘

- 语法检查必须在「让运行时加载」之前：两个脚本都是 `--check` 先行（`dev-client.ps1:9-17`、`dev-host.ps1:8-16`）。语法错误一旦进入 HMR，面板会白屏，只能靠改回来恢复——历史上 0.4.4 就踩过白屏并以错误边界兜底（`PROGRESS.md:12`）。
- 客户端已有 `PanelBoundary` 把渲染异常关在面板内（`client.js:784-803`、`client.js:1339-1341`），但它挡不住语法错误与模块级异常。
- 改存储形状时先想兼容：`normalizeEntry` 就是为旧形状 `number / {t} / {ranges}` 留的读时归一（`client.js:75-96`）；直接改键版本会丢用户已有记录。

### 4.6 其它已踩过的点

| 坑 | 结论 | 位置 |
|---|---|---|
| `data-turn-tail` 位置 | 只在动作行根节点，**消息正文不在其内**；划选判定要用 `[data-chat-flow]` / `[data-conversation-scroll]` | `PROGRESS.md:107`、`client.js:385` |
| 官方 Tooltip | 本安装包**没有** `ui-primitives`，只能探测式使用，必须有兜底 | `PROGRESS.md:106`、`client.js:25-33` |
| 宿主样式 | 动作按钮是哈希 CSS Modules 类名，抄计算值不完整；正解是运行时借同级按钮 `className` | `PROGRESS.md:108`、`client.js:564-572` |
| 品牌色 | `--dsw-alias-brand-primary` 在本主题是中性色（近黑/近白），蓝色要用 `--dsw-static-blue-500` | `PROGRESS.md:35`、`client.js:345-349` |
| 编辑区常驻 | 编辑器常驻后，模式只在首挂载初始化；新草稿必须靠 `draft.at` 重置，否则点了没反应 | `PROGRESS.md:70`、`client.js:655-658` |
| 摘要起点 | 摘要/继承覆盖全史，x 必须是 1；记成本轮号会显示「摘要 112 轮」 | `PROGRESS.md:55`、`client.js:103` |

---

## 5. 真机测试清单

每项都给「怎么做 / 预期 / 不对时先看哪」。执行前建议打开 DevTools 的 Application → Local Storage，盯 `dsh-answer-sidebar:turns:v1`。

| # | 操作 | 预期 | 排查入口 |
|---|---|---|---|
| T1 | 主会话问一轮并等回答完成 → 点回复动作行的「答疑」按钮 → 输入问题 → Enter | 右栏自动打开并直接进入该子会话；列表新增一行，胶囊显示轮号；子会话标题是**问题的摘要式标题**，不是「你是一个答疑助手…」 | 请求走 `POST /create`（`client.js:1365`）；标题取决于首条消息顺序（`index.js:182-185`） |
| T2 | 三档各建一次：引用第 N 轮 / 全文摘要 / 完整继承 | 胶囊分别是 `N`、`摘要 1 ~ N`、`继承 1 ~ N`（`client.js:1230-1235`）；localStorage 里依次是 `{x:N,y:N}`、`{x:1,y:N,digest:true}`、`{x:1,y:N,full:true}`（`client.js:99-114`） | 摘要档要求历史 > 24000 字符才会真的压缩（`index.js:438`），小会话看到的是原文投递，属正常 |
| T3 | 回主会话再问 2 轮 → 回到面板点该行的「补全后续」 | 面板无需重挂载就应刷新 `parentTurn`（依赖主会话摘要 `updatedAt`/`running`，并监听窗口 focus 与 visibilitychange）；按钮出现，行内显示 `同步中 k/n 批`，结束提示 `已同步第 a–b 轮`；胶囊 y 变大、落后数归零；子会话里出现带 `【主会话新增上下文 · 第 k/n 批】` 的消息并只回一行 `已记录第 a–b 轮` | 若只看到「补全历史」：检查 localStorage `turns:v1` 应仍为 `{x:3,y:3}`（主会话轮次），`parentturn:v1` 是否旧值；必要时切窗口或点面板触发 `/progress` 刷新 |
| T4 | 选一个 `x > 1` 的引用档子会话 → 点两次「补全历史」（第二次在 5 秒内） | 按钮先变琥珀并显示倒计时（`client.js:989-1011`），再显示 `补全中…`；完成后 x 变 1（`client.js:1065-1066`），按钮消失（因为 `canRepair` 要求 x>1，`client.js:1221`） | 第一次点只是确认态；超过 5 秒会自取消（`client.js:992-1011`）。失败后续传从断点开始、不重发已送达批次（见 `ARCHITECTURE.md` 8.4），可留一次失败样本验证 |
| T5 | 对某行点「归档」→ 再点「取消归档」 | 行灰化（`client.js:1295`）、只剩「取消归档」（`client.js:1243-1247`）；若正在侧栏查看该子会话，自动退回列表（`client.js:1113-1118`）；官方子智能体弹层底部出现归档提示（`client.js:1314-1336`） | 归档调 `workspaces.archiveSession(..., {stopActivity:true})`（`client.js:1444`），不删数据 |
| T6 | 在某轮正文里划选一段（< 1200 字）并松手 | 选区旁出现「答疑」浮层，位置在官方引用胶囊右侧或左侧（`client.js:411-453`）；点击后草稿预填「解释下面这段内容…」，引用字段为空（`client.js:508`）；建出的子会话引用正文确为所选轮（`PROGRESS.md:75`） | 浮层不出来先看：是否 > 1200 字（`client.js:372`）、是否在输入框内（`client.js:392`）、祖先是否有 `[data-chat-flow]`（`client.js:385`） |

补充两条容易漏的：

- **落地即打开**：创建成功后应当自动进入该子会话，而不是停在列表（`client.js:945-953`、`PROGRESS.md:45`）。若被「已删除子会话」保护弹回，是 `liveChildren` 乐观加入那段出了问题（`client.js:949-951`）。
- **父会话不被唤醒、也不被中断**：子会话结算时宿主仍会写入一条 `Background subagent answer-… finished` 收件箱通知。主会话**运行中**时，`agent/inbox/inserted` 监听器会在它进入实时收件箱的同步阶段用 `agent.inbox.remove(message.id)` 撤下（`index.js:1365-1380`），当前步骤结束后应**继续原 Turn**，不再出现 `turn/end {kind:'blocked'}`；**空闲**时宿主以 `next-turn` 唤醒新 Turn，`agent/pre-step` 在 `payload.step === 1` 且输入全部是答疑结算通知时、调用 `next()` 之前直接返回 `{kind:'reject'}`，使外层 `time-context` 等监听器也短路：**不应产生模型请求或助手回复**，但日志会留下一条 0 步 `blocked` 空 Turn（预期行为，不是回归）；step > 1 的竞态才用空 `enter`，混合批次只剔除通知。可跑 `npm test` 验证 11 个用例（`scripts/test-settlement-gate.mjs`）。

---

## 6. 调试手段

### 6.1 只读路由（可直接 curl）

下面的输出是本轮在 `http://127.0.0.1:54144` 上**实际跑出来的**，端口换成当前 GUI 的端口即可（客户端用相对路径，所以路由与 GUI 同源）。

```bash
# 父会话最新有答轮 + 真实存在的子会话 id
curl -s -m 5 "http://127.0.0.1:54144/answer-sidebar/progress?parent=session-nonexistent"
# {"ok":true,"turn":null,"children":[]}

# 缺参与的错误形态
curl -s -m 5 "http://127.0.0.1:54144/answer-sidebar/progress"
# {"ok":false,"error":"parent is required"}   [http 400]

# 可引用轮次（默认最新 40 轮）
curl -s -m 5 "http://127.0.0.1:54144/answer-sidebar/turns?parent=session-nonexistent&limit=5"
# {"ok":true,"turns":[],"total":0}

# 旧子会话覆盖区间（最多 40 个 id）
curl -s -m 5 "http://127.0.0.1:54144/answer-sidebar/coverage?children=session-a,session-b"
# {"ok":true,"coverage":{}}

# 子会话「自身最后回答」时间戳（毫秒）
curl -s -m 5 "http://127.0.0.1:54144/answer-sidebar/activity?children=session-a,session-b"
# {"ok":true,"activity":{}}

# 同步作业进度（jobId 来自 POST /sync 的响应）
curl -s -m 5 "http://127.0.0.1:54144/answer-sidebar/sync/state?job=nope"
# {"ok":false,"error":"job-not-found"}   [http 404]
```

空对象/空数组是正常的：`coverage` 只包含实测到非空区间的 id（`index.js:744`），`activity` 只包含能读到时间的 id（`index.js:770`）。

### 6.2 写路由的方法守卫（用于确认路由已挂载）

```bash
curl -s -m 5 "http://127.0.0.1:54144/answer-sidebar/create"   # {"ok":false,"error":"method-not-allowed"} [http 405]
curl -s -m 5 "http://127.0.0.1:54144/answer-sidebar/sync"     # {"ok":false,"error":"method-not-allowed"} [http 405]
```

返回 405 = 路由存在且 handler 生效（`index.js:675-678`、`index.js:810-813`）。如果这里 404，优先怀疑宿主半没加载/没重装（`ctx.inject` 的三个服务缺失时整组路由都不注册，`index.js:670`）。

### 6.3 真正发起同步（POST，会写入子会话）

只在需要复现「补全后续」时用；`fromTurn` 用当前 y：

```bash
curl -s -m 60 -X POST "http://127.0.0.1:54144/answer-sidebar/sync" \
  -H "content-type: application/json" \
  -d '{"parentSessionId":"session-xxx","childSessionId":"session-yyy","fromTurn":12}'
# {"ok":true,"jobId":"...","count":3,"batches":1,"first":13,"last":15,"chars":1234}
```

补全历史：把 `fromTurn` 换成 `"full": true` 并加 `"toTurn": 15`（`index.js:826-843`）。响应里 `jobId: null` 表示没有增量（`index.js:844-847`）。

### 6.4 取会话 id

完整 id 形如 `session-…`：面板展示时会去掉前缀只留前 8 位（`client.js:1197`、`client.js:1215`），行的 `title` 里带短 id 便于核对（`client.js:1238`）。从短 id 反查完整 id 的官方入口本次**未验证**——最稳的取法是从 `/answer-sidebar/progress` 返回的 `children` 或 DevTools 的 React 状态里拿。

### 6.5 前端侧观测

- `localStorage['dsh-answer-sidebar:turns:v1']`：x/y/full/digest，排查胶囊与落后数（`client.js:38`）。
- `localStorage['dsh-answer-sidebar:v4']`：每个父会话的 `children` 与 `draft`（`client.js:37`）。
- `localStorage['dsh-answer-sidebar:sort:v1']`：排序偏好（`client.js:39`）。
- Network 面板过滤 `answer-sidebar`：一次创建 = 1 个 POST `/create`；一次同步 = 1 个 POST `/sync` + 每 500ms 一次 `/sync/state`（`client.js:1038-1039`）。

---

## 7. 代码导航

| 想改什么 | 看哪里 |
|---|---|
| 创建子会话 / 模式判定 / 引用优先级 | `index.js:551-652` |
| 引用文本裁剪与回退 | `index.js:124-166` |
| 选区定位 | `index.js:518-543` |
| 摘要阈值与分块 | `index.js:403-453` |
| 同步 delta 与分批 | `index.js:244-294` |
| 同步作业与发送循环 | `index.js:805-904` |
| 路由注册与错误码 | `index.js:669-933` |
| 结算提示与 pre-step 过滤 / inbox 撤下 | `index.js:198-208`、`index.js:827-833`、`index.js:1335-1380` |
| 覆盖范围 x/y | `client.js:53-171` |
| 面板列表、过滤、排序 | `client.js:806-935` |
| 同步轮询与行内状态 | `client.js:1018-1088` |
| 补全历史入口与确认态 | `client.js:989-1011`、`client.js:1260-1276` |
| 划选浮层 | `client.js:361-534` |
| 动作行按钮 | `client.js:557-622` |
| 草稿编辑器 | `client.js:644-775` |
| 主题样式 | `client.js:286-350` |
| 槽位注册 | `client.js:1562-1607` |

改完记得回 [`ARCHITECTURE.md`](./ARCHITECTURE.md) 对齐：常量值、路由字段、行号都会漂移，文档里的引用若与新代码不符，以代码为准并顺手更新。
