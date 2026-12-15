# HANDOVER — dsh-answer-sidebar（新会话交接）

> 写给在 `default-workspace/dsh-answer-sidebar` 新建会话继续开发的 Agent。
> 先读仓库根的 [`AGENTS.md`](AGENTS.md)（工程约定、回退流程、DSH 适配要点），再读本文。
> 当前基线：**v0.36.2**，已在 DSH **0.3.0-rc.2** 上实测可用。

---

## 1. 项目与仓库现状

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/GroocyX/dsh-answer-sidebar （owner 是 **GroocyX**，不是 GroccyX） |
| 远端 | `git@github.com:GroocyX/dsh-answer-sidebar.git`（SSH 免 token） |
| 当前版本 | `0.36.2`（`package.json`） |
| 最新提交 | `b1b3a33` docs（在 tag `v0.36.2` 之后，仅文档） |
| 已发布 Release | `0.36.2`（**Latest**，对应 tag `v0.36.2` → `580fa5c`） |
| 历史 Release | `0.35.5`、`0.35.1`、`0.34.0`、`0.33.2`（均仅适用于 DSH 0.2.x） |
| 已撤回（Release + tag 已删） | `v0.36.0`、`v0.36.1`（0.3.0 适配中间态）；`v0.35.3`（自动搜索创建必崩） |
| 仅 tag 的版本节点 | `v0.33.3` `v0.33.4` `v0.33.5` `v0.35.0` `v0.35.2` `v0.35.4`（`v0.35.4` 含 0.35.3 的修复） |
| 插件安装方式 | profile `desktop` 以 `link:` 指向本目录（`~/.dsh/profiles/desktop/package.json`） |
| 运行时 DSH | Desktop `0.3.0-rc.2`（`D:\DeepSeek Harness\resources\app.asar\dsh\`） |
| `engines.dsh` | `^0.2.2 \|\| >=0.3.0-rc.2 <0.4.0-0` |
| 发布工具 | 本机 `gh` 已登录 `GroocyX`；`gh release create/edit/delete` 可直接用（见 §8） |

**代码规模**：`index.js` ≈ 1355 行（宿主导出 `apply(ctx)`，仅 `node:crypto`/`node:fs` 导入）；`client.js` ≈ 1863 行（`window.__ModuleLoader__.load({ id, factory(require) })`，`React.createElement`，无构建步骤）。`docs/` 有架构/开发/发布说明，`PROGRESS.md` 是历次里程碑与踩坑日志，`CHANGELOG.md` 是逐版本明细。

工作区之外还有一份草稿/脚本目录 `default-workspace/.probe/`（未入库）：`inspect-latest-children.mjs`、`check-undefined.mjs`、各次补丁脚本、旧的 `dsh-market-state.before-enable.json` 备份等，可临时复用。

---

## 2. 30 秒上手 / 运行方式

- 当前 shell 是 Git Bash（`ops_bash`）；用 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" script.mjs` 运行 Node 脚本（Electron 的 Node，v24）。**不要**在 bash 内联 `node -e` 里塞反引号/复杂引号/中文模板 —— 历史多次被 shell 吃字；一律写 `.mjs` 文件再跑。
- **只改 `client.js`**：保存即可被 DSH 客户端 HMR（轮询 mtime）加载；若没生效 **刷新页面 Ctrl+R**。改完用 `new Function('window','require', source)` 做语法校验。
- **改了 `index.js`（宿主）**：必须按顺序：
  1. commit；
  2. `plugin_manager` → `remove_bundle`（target `dsh-answer-sidebar`）→ `install_bundle`（target 本目录绝对路径）；
  3. **重启 DSH**（重装不会重载已运行的宿主模块；0.2.2 / 0.3.0 均如此）。
- 重装本身不会清 localStorage；面板偏好、覆盖区间等保存在浏览器 `localStorage`（键前缀 `dsh-answer-sidebar:`：`turns:v1`、`children:v1`、`parentturn:v1`、`sort:v1` 等）。
- **插件「消失」时的排查顺序**（重要）：
  1. `~/.dsh/profiles/desktop/.dsh-market/state.json` 的 `disabled` 数组是否包含 `dsh-answer-sidebar`；同目录 `log.ndjson` 里 `plugin kept off`。`dsh-market` 的启用状态与 `plugin_manager` 是两套；之前它把本插件记成禁用，导致无论怎么重装/重启都不加载。已从 `disabled` 中移除（备份在 `.probe/dsh-market-state.before-enable.json`）。**不要**动名单里的其它插件。
  2. `engines.dsh` 是否接受当前 DSH 版本；用 `cordis_inspect` → host `Runtime.getVersion` 取真实版本（DSH 的兼容预检用 `semver.satisfies(runtime, range, {includePrerelease:true})`，所以写 `>=0.3.0-rc.2` 这种带预发布下界最稳）。
  3. 模块是否真被导入：临时在 `index.js` 顶层 `appendFileSync` 写文件或看 `cordis_inspect` 结果。别再只靠 `node --check` 猜。
- **`cordis_inspect` 是主要观测手段**：
  - `{platform:'host', provider:'Runtime', method:'getVersion'}` → 运行时版本。
  - `{platform:'host', provider:'Service', method:'listService', input:{service:'tools'}}` 等 → 服务契约；`input:{}` 给目录（输出大，会落盘到临时 spill 文件可 grep）。
  - `{platform:'host', provider:'Tool', method:'listTools', input:{}}` → **当前（主会话）可见工具**。正常情况下 **不应**含 `answer_search`。
  - `{platform:'client', provider:'Slots', method:'listSubTree', input:{root:'answer-sidebar.conversation'}}` → 客户端注册是否存活；`available:false` 说明 client apply 失败/未加载。
- 宿主 HTTP 路由现需认证：未带凭据的 `curl http://127.0.0.1:<port>/answer-sidebar/...` 返回 `401`，不是接口坏了。验证功能走 UI 或客户端逻辑；需要读数据就直接读会话日志（§7）。
- 仓库里的 `dev-client.ps1` / `dev-host.ps1` 是早期开发脚本，未必仍适用当前流程，以本节的 remove/install/restart 为准。

---

## 3. 功能全景（当前已实现）

1. **四个入口**：右侧栏「答疑」tab；助手回复动作行的提问图标；主会话转录区划选文字后的「答疑」胶囊；面板底部常驻输入区。
2. **四档上下文**（创建请求的 `mode`）：
   - `quote`（引用本轮/选定轮/最近一轮）：带该轮问答；
   - `digest`（全文摘要）：历史 ≤24000 字直接投原文，超过则用父会话模型分块（每块 30000 字）压缩；
   - `full`（完整继承）：`subagents.startActivation({provider:'fork'})` 继承父会话全部已完成轮次；
   - `search`（自动搜索）：只带主会话最后一轮；子会话信息不足时调用作用域工具 `answer_search` 按关键词检索主会话**段落**（≤3 次、每段 ≤700 字、总 ≤2500 字），面板显琥珀色「自动搜索」胶囊，**禁用同步/补全历史**（UI 不渲染 + 宿主 `/sync` 返回 409 `search-mode`）。
3. **子会话生命周期**：宿主 `startAnswerChild` 用 `subagents.startActivation` 创建；`delivery:'caller'` 防止回答回流父上下文；结算通知（`Background subagent answer-…` / `source.kind==='subagent-settled'`）被 `agent/pre-step` 拦截（仅拦截纯结算步骤，返回 `{kind:'reject'}`），并有 systemPrompt 说明；子会话与父会话的目录关系见 DSH 机制。
4. **管理面板**（`answer-sidebar.conversation` / `Panel`）：列表行两行布局、覆盖区间胶囊、排序（默认/最新消息/…）、运行中旋转圆环（18px）与完成态「已完成」5 秒、同步/补全历史/侧栏打开/主视图/归档、常驻输入区、内嵌子会话对话。首屏用 localStorage 缓存 `parentturn`/`children` 避免闪烁与闪现已删行。
5. **同步**：`/answer-sidebar/sync` 按批（30000 字 / 5 轮）把父会话新增轮次（仅文本）发给子会话；失败后记录失败批首轮，下次从断点续传；`/sync/state` 查状态；「补全历史」`full:true` 从第 1 轮重发到原终点。同步只含 user/assistant 文本，不含思考/工具/压缩检查点。
6. **标题**：见 §5「标题策略」。
7. **归档**：DSH 无删除 API；归档只改 `workspace.json`（子会话灰显、官方子代理页仍会列出但点开回主页），插件内无删除入口。运维删除子会话的边界流程见 AGENTS.md。
8. **不嵌套**：子会话内不能再创建子会话（宿主拒绝、UI 隐藏入口/胶囊、面板输入区换提示）。

---

## 4. 目录与文件

```
dsh-answer-sidebar/
├─ package.json        # name/version/engines.dsh；dsh.bundle.patch=./cordis.patch.yml；dsh.client={platform:'web', immediately:true, inject:[ui-conversation,ui-sidebar-right,api-session-controller]}
├─ cordis.patch.yml    # 向 profile 插入插件行：id: answer-sidebar, name: dsh-answer-sidebar
├─ index.js            # 宿主：7 条 HTTP 路由 + 子会话创建/同步/标题/作用域工具/pre-step 闸
├─ client.js           # 客户端：ModuleLoader factory；所有 UI / api 封装 / localStorage
├─ README.md / CHANGELOG.md / PROGRESS.md / AGENTS.md
├─ docs/ARCHITECTURE.md, docs/DEVELOPMENT.md, docs/PUBLISHING.md
├─ screenshots/ (panel.png, conversation.png, selection-chip.png；较早版本所截)
├─ locale/, icon.svg, LICENSE (MIT)
└─ .github/workflows/ci.yml
```

**`index.js` 结构速查**（函数声明会提升，但 TDZ/删改整块时仍要小心）：
- 路由常量：`/answer-sidebar/{create,progress,sync,sync/state,coverage,activity,turns}`（均在 `apply()` 里通过 `ctx.inject(['webServer','agents','subagents'], scoped => scoped.effect(() => scoped.webServer.register({kind:'exact', path, handler})))` 注册）。
- 文本工具：`turnTextParts(events)`（按轮聚合 user/assistant 文本，跳过压缩检查点/结算）、`isQuotable`（必须有助手正文）、`formatQuote`、`resolveQuote`、`locateSelectionTurn`（划选定位，短选区 <2 字或找不到不回落最新轮）、`lastAnsweredTurn`、`buildDelta`、`batching`/`batchItems`、`buildDigest`、`summarizeText`。
- 提示词：`composePrompt(question, quote)`、`composeDigestPrompt(...)`、`composeSearchPrompt(question, lastTurn)`（**曾被误删导致 v0.35.3 报废；大改前后必须 grep 它仍存在**）；护栏已由「禁止调用工具」改为提高门槛：优先用上下文，确需才调用，默认无副作用；仍禁止接手主任务与向父会话发消息。
- 创建：`startAnswerChild(ctx, request)`；`mode` 归一化；`reservedId = mode==='search' ? randomUUID() : undefined`，`searchChildren.add(reservedId)` 提前登记；`subagents.startActivation({ provider: mode==='full'?'fork':'spawn', label, name:'answer-<uuid8>', prompt, parent, signal, delivery:'caller', ...(reservedId?{childId:reservedId}:{}) })`；之后 `answerChildren.set(childId,parentId)` 并 `ensureChildTitle(...)`（不 await）。错误分类：客户端类错误返回 400（嵌套/缺参/主会话非活动），其余 500。
- 标题：`titleFromQuestion`（去掉 `解释下面这段内容，先给结论，再解释关键概念：` 前缀、压空白、去尾部标点、截 24 字）；`PREFIX_FALLBACK` 正则识别宿主前缀截断 fallback（`【问题】`/`【主会话`/`你是一个答疑助手`/…）；`ensureChildTitle(ctx, childId, question)`：创建后最多轮询 `TITLE_GRACE_MS = 6000`（400ms 一次），若 `sessionTitle.get(liveSession)` 出现非 fallback 标题就保留（provider 赢）；否则 `sessionTitle.rename(liveSession, desired)` 写入 **`user` 来源**标题（会被钉住，后续不重算）；结算时再调一次幂等。`sessionTitle.rename` 第一参是 **Session**（`ctx.get('sessions').get(id)` 直接返回 Session），不是 Agent。
- 同步/覆盖：`childCoverage` / `childOwnActivity` / `existingChildren`；同步任务 Map（`jobId`）；`/sync` 入口先用 `isSearchChild(scoped, parentSessionId, childSessionId)` 拒绝 search（`searchChildren` 内存集合 + 父目录标签 `答疑 · 自动搜索` 回退）。
- 搜索工具：`SEARCH_TOOL='answer_search'`、`buildAnswerSearchTool(ctx)`（`parameters` + `output:{schema, render}` + `async execute(args, exec)`）；`searchParent`（把父会话 `turnTextParts` 拆成段落按 `/\n{2,}/` 分块，关键词切分/中文二字切片兜底，按命中打分，每段 ≤700、总 ≤2500）；`parentOfChild(ctx, childId)`（先查 `answerChildren`，再回退 live session header.parentSession）。**注册**见下节。
- 其它：`apply(ctx)` 中 `ctx.inject(['agents','tools','sessionQuery','sessions'], …)` 挂 `agent/created`（注册作用域工具）与 `agent/disposed`（释放）；`ctx.inject(['systemPrompt'], …)` 注入结算说明；`ctx.inject(['agents'], …)` 挂 `agent/pre-step` 闸。

**`client.js` 速查**：
- 顶部常量/工具：`ANSWER_CSS`、`BTN/BTN_PRIMARY/BTN_WARN/BTN_DANGER/BTN_QUIET…`、`normalizeEntry/rememberTurn/advanceSpan/turnOf/spanLabel`、`relativeTime`。
- 存储：`turns`（`{x,y,full,digest,mode}`，键 `dsh-answer-sidebar:turns:v1`）、`children` 缓存（`{ids,at}`，24h TTL，键 `…:children:v1`）、`parentturn`（键 `…:parentturn:v1`）、排序（`…:sort:v1`）。`useBucket(parentId)` 用订阅者模式驱动重渲染；草稿 `openDraft/setDraftTurn/clearDraft`。`setDraftTurn` 在没有 draft 时要**先造一个基础 draft**（此前直接 return 导致选择丢失）。
- `api`（在 `apply(ctx)` 中赋值）：`startChild`（fetch `/answer-sidebar/create`；**唯一** `rememberTurn(childId, payload.turn, …)` 调用点，别再在回调重复写）、`openDraft`、`setDraftTurn`、`promoteTurn`（自愈旧 `x=y=1` 坏记录）、`activeSession()`（遍历 `ctx.sessions.list.getSnapshot().byId`，找 `retainedBy.mainView>0`）、`isChildSession()`（`origin==='subagent' || parentId`）、`retain()`（**必须** `ctx.sessions.retain(id, {source: SOURCE, facets:{conversation:true}})`）、`archive/unarchive`、`openSession`、`openWorkspace`、`openManager`（`ctx.sidebarRight.openTab(TAB_KIND)`）、`sync/syncState/activity/turns/progress` 等。
- 组件：
  - `AnswerAction({sessionId})`：动作行按钮（借用同排按钮 className 复刻官方样式；若子会话返回 null）。
  - `SelectionEntry`：划选胶囊（`shell.overlay`）。监听 selection，等待官方 `[data-text-interaction-surface]` 出现后量位置放右侧/左侧；借用官方 class：`peerClassName = button.className`（0.3.0 是透明直角的 `.action`），若其父元素有 `data-selection-action-bar` 则同时借用 `barClassName` 作为外层圆角容器（`.bar`）；否则用自带 inline 胶囊样式。定位/选择文本通过 `api.activeSession()` 找当前主会话，子会话中不显示；点击 `api.openDraft(parentId, turn, '', '解释下面这段内容，先给结论，再解释关键概念：\n<text>', text)`。
  - `WebView` 等旧函数可能残留但未注册；当前真正注册的槽位见下。
  - `PanelBody({sessionId, useSessions, useWorkspaces, SessionProvider, renderSlot})`：管理面板主体。列表行由 `visible/ordered` 派生；每行 `stored = turnOf(id)`、`isFullInherit/isDigest/isSearch`、`rowTurn/coverage`；运行中读 `detail.running`（`SessionSummary.running`），完成态用 `doneAt` state + `useRef(previousRunning)`（注意 hook 必须在 `ordered` 声明之后、提前 return 之前）；`insideChild` 时输入区换成只读提示；`selected !== null` 分支：头部（← 列表 / 主视图打开 / 归档）+ 内嵌对话容器 `<SessionProvider session={reference}>{renderSlot('answer-sidebar.conversation', {})}</SessionProvider>`（`reference` 来自 `api.retain(selected)`，`ready` 就绪前显示「正在打开子会话…」）。
  - `ConversationHost({renderFactorySlot})`：调用 `renderFactorySlot('conversation.content', {variant:'embedded', phase:'active', hero:false, onWorkspaceSelected:(workspaceId,adopt)=>api.openWorkspace(workspaceId,adopt)}, {slots:{views: EmbeddedView}})`；`EmbeddedView` 渲染 `renderSlot('conversation.session', {view:'chat'})`。**`onWorkspaceSelected` 是 0.3.0 新增必传**。
  - `ArchivedHint`：旧官方子代理页底部提示，**0.3.0 已删除该槽位注册，组件为死代码**。
- 槽位/注册（`apply` 内）：
  - `ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({name, id:'answer-sidebar-action', order:30}, AnswerAction))`
  - `ctx.sidebarRightTabs.register({id:TAB_ID, kind:TAB_KIND, priority:'extension', title:()=> '答疑', keepMounted:true, guide:[{id:'answer-sessions', order:45, title:()=> '答疑子会话', description:()=> '…'}]})`
  - `ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({name:'sidebar.right.pane.tab', key:TAB_ID, children:{'answer-sidebar.conversation':{kind:'single', scope:'session'}}}, Panel))`
  - `ctx.slots.inject('answer-sidebar.conversation', () => ctx.slots.register({name:'answer-sidebar.conversation'}, ConversationHost))`
  - `ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({name:'sidebar.right.pane.tab.title', key:TAB_ID}, TabTitle))`
  - `ctx.slots.inject('shell.overlay', () => ctx.slots.register({name:'shell.overlay', id:'answer-sidebar-selection', order:60}, SelectionEntry))`
  - 顶部 `inject: ['slots','sessions','sidebarRight','sidebarRightTabs','uiWorkspace','layout','workspaces']`。
  - **子槽必须在注册对象里用 `children` 声明**；0.3.0 槽位是严格声明制，向未声明槽位注册会抛错并**回滚整个客户端 apply**（之前删掉的 `conversation.session.header.actions.subagent.footer` 就是这样让侧栏入口和胶囊一起消失）。

---

## 5. DSH 0.3.0 适配结论（踩过的坑，务必保留）

完整版在 [`AGENTS.md`](AGENTS.md) 的「DSH 版本适配」，这里列最关键的：

1. **工具只能注册到目标 Agent 作用域才能限制可见性**：`tools.register(tool)` 没有 `when` 条件；`tools.restrict()` 只能用于已 scoped 的 `agent.ctx`，不能用根上下文全局屏蔽。本插件的做法：创建 search 子会话前预留 `childId=randomUUID()` 并加入 `searchChildren` → `subagents.startActivation({...spec, childId})` → 监听 `agent/created`（DSH 在子会话首个 turn 之前 **await** 这个 serial 事件）→ 对命中子会话调用 `agent.ctx.tools.register(buildAnswerSearchTool(scoped))` 并存入 `WeakMap(agent→disposer)`；`agent/disposed` 时释放。`agent/pre-step` **太晚**（`ToolStep.capture` 与 `systemPrompt.assemble` 在派发 pre-step 之前已做完）。重启后的旧 search 子会话用 `isSearchChild(scoped, header.parentSession, id)` 按父目录标签 `答疑 · 自动搜索` 识别。
2. **`sessions.retain` 默认不保留对话**：0.3.0 新增 `facets`，要内嵌对话必须 `{ source, facets: { conversation: true } }`。缺了症状是：面板内嵌对话空白，但「主视图打开」正常。
3. **`conversation.content` factory props 新增 `onWorkspaceSelected`（必传）**；`variant:'embedded' | 'main'`、`phase:'settling'|'hero'|'active'`、`hero:boolean`。
4. **严格槽位**：`conversation.session.header.actions.subagent.footer` 已被删；保留的：`conversation.chat.assistant-actions`、`sidebar.right.pane.tab`、`sidebar.right.pane.tab.title`、`shell.overlay`；新出现的还有 `conversation.chat.selection-actions`（在官方引用胶囊内加次级动作）等。
5. **引用胶囊 0.3.0 结构**：`<div class="bar" data-selection-action-bar><button class="action">引用文本</button>…</div>`；旧版按钮自身是胶囊。判断到 `data-selection-action-bar` 就同时借用父容器与按钮 class，否则用旧逻辑。
6. **`sessionTitle.rename(session, title)`** 需要活的 Session 对象（`ctx.get('sessions').get(id)` 直接是 Session）；写 `user` 来源会把标题钉住。`session-title-llm` 输入超过 4096 字节会抛错退化为前缀 fallback → 因此摘要/完整继承子会话标题走「宿主摘要优先、6s 后问题兜底」。
7. **`agent/pre-step` 载荷** `{agent, messages, turn, step, signal, modelSelection}`；本插件用它拦截纯结算步骤（`messages.every(isAnswerSettlement)` 时返回 `{kind:'reject'}`）。`agent/created` 载荷 `{agent, source, signal?}`；`agent/disposed` 载荷 `{agent}`。
8. **其它仍可用的 API**：`ctx.sessions.list.getSnapshot()`（State `{ids,byId,phase,projectionsBySession}`；`SessionSummary` 含 `id,title,displayTitle,cwd,parentId,origin,running,retainedBy,blank,updatedAt,projectionValues`）；`SessionReference.ready`（Promise<SessionBinding>）与 `release()`；`ctx.sidebarRight.openTab(kind)`；`layout.openRightbar(track, fullscreen)`；`uiWorkspace.openSession/openWorkspace`；`workspaces.archiveSession/unarchiveSession`；`webServer.register({kind:'exact', path, handler})`；`systemPrompt.context({name, order, text})`；`llm.stream({provider, model, system, messages, maxTokens, signal})`（`parent.modelSelection` 拿 provider/model）；`subagents.startActivation/sendMessage`；`sessionTitle.get/rename`；`sessionQuery.readSession(id)`（返回 `{events}`；快照**不含** header 记录；assistant 文本在 `event.data.message.content`，不是 `data.content`）。
9. **`startActivation` 预留 `childId`** 只支持本地 continuable provider（我们用的 `spawn` 支持）；`fork` 不需要。预留失败会走 catch 清掉 `searchChildren`。
10. 0.2.2 → 0.3.0 的其它变化：旧 release 的 `tools.register(def,{when})` 第二参被忽略；`ctx.sessions.retain` 新增 facets；`conversation.content` 新增必传 prop；`tools.register` 名字冲突报错更严；`dsh-client-ui-slots` 成为独立包。

---

## 6. 本轮 bug 复盘（防止再踩）

| 症状 | 根因 | 修复 / 教训 |
|---|---|---|
| 子会话面板内嵌对话空白，主视图正常 | `sessions.retain` 缺 `facets:{conversation:true}`；另缺 `onWorkspaceSelected` | 加 facet + 传 prop；官方 `ui-subagent/SidebarChatTab` 是参照 |
| 「引用最近一轮」显示 1 轮 | `api.startChild` 已用宿主 `payload.turn` 写过一次；`DraftEditor` `.then` 又写 `draft.turn ?? 1` | 删除重复写入；`promoteTurn` + effect 自愈旧的 `x=y=1` |
| 划选胶囊只有文字、hover 灰色直角 | 只借用了官方 0.3.0 的 `.action` 按钮 class，没借圆角 `.bar` 容器 | 同时借 `peer.parentElement.className`（检测 `data-selection-action-bar`） |
| 插件整体消失（0.3.0） | ① dsh-market `state.json` `disabled` 里被记成停用（启动 `plugin kept off`）；② footer 槽位注册抛错回滚 | 移出 dsh-market 禁用名单；删掉 footer 注册。排查先看 `.dsh-market/log.ndjson` |
| 搜索工具主会话可见 / 首步不可见 | 0.3.0 无 `when`；`answerChildren` 登记晚于首步工具解析 | 预留 childId + `agent/created` + `agent.ctx.tools.register` |
| `ReferenceError: composeSearchPrompt is not defined`（v0.35.3） | 标题重构时删函数区间顺带把相邻的 `composeSearchPrompt` 删了，`node --check` 查不出未定义调用 | 恢复函数；改大块后 grep 关键函数；用 `.probe/check-undefined.mjs` 做粗略检查；发布前按 **tag 里的实际代码**核对 release notes |
| TDZ `Cannot access 'ordered' before initialization`（两次） | 新加的 `useEffect` 引用了声明在后面的派生变量，或 hook 写在提前 return 之后 | hooks 必须位于所有提前 return 之前；依赖的 const 必须在 hook 之前声明；插入前先看声明顺序 |
| `ReferenceError: scoped is not defined`（0.35.x 标题诊断代码） | 在 `startAnswerChild(ctx, …)` 里写了外层 `scoped` | 只做 `node --check` 不够，宿主改动后必须重启并看真实加载/运行结果 |
| 宿主改动不生效 | `remove_bundle+install_bundle` 不重载运行中的宿主模块 | 必须重启 DSH；客户端改动只需 HMR/刷新 |
| 首屏按钮/胶囊缺失、已删子会话闪现 | 依赖 `/progress` 异步结果 | `parentturn`、`children`（24h TTL）缓存首帧；`liveChildren` 过滤真实存在的子会话 |
| 嵌套子会话能建但语义坏 | 没有拦截 | 宿主 `/create` 对 `parent.header.origin==='subagent'` 拒绝（400 文案）；客户端隐藏入口/胶囊，面板输入区替换提示 |

---

## 7. 调试与验证手册

**查看子会话日志**（`.probe/inspect-latest-children.mjs` 可整体抄用）：
- 路径：`C:/Users/Groocy/.dsh/sessions/<workspace-slug>/<childId>/session.v4.jsonl.zstd`；zstd 多帧，magic `28 b5 2f fd`，逐帧 `zlib.zstdDecompressSync`；每行 JSON。第一条是 header（含 `origin:'subagent'`、`parentSession`）；之后事件 `type` 有 `user/message`、`assistant/message`、`tool/call`（`data.name`/`data.arguments`）、`tool/result`、`request/header`（`data.header.tools[].name`）、`session/title`（`data.title`/`data.source`：`fallback`/`provider`/`user`）。
- 助手正文：`event.data.message.content` 数组里 `type==='text'` 的 `block.text`。工具入参/结果可读 `tool/call` / `tool/result`。
- 共享缓存文件：`~/.dsh/storages/session_projcache/sessions/<id>.json`；`workspace.json` 在 `~/.dsh/storages/workspace.json`。

**删除测试子会话（无删除 API）**：必须按 AGENTS 的边界流程：确认 `origin==='subagent'`、`header.parentSession` 是当前父会话、不在 `workspace.json` 的 workspace sessionIds/archived/pinned →（按用户要求先备份到 `.trash` 并校验）→ 删日志目录 → 删 `session_projcache/sessions/<id>.json` → 复扫；之前删过的悬空目录条目由 `liveChildren` 过滤，面板不显示。用户若说「删除备份」再用 Node 脚本清 `.trash`。

**自测创建**：宿主路由需认证，直接 curl 得到 `401 unauthorized`（不是故障）；实际验证请让用户在面板新建，或通过已注入的客户端逻辑触发后读日志。`/answer-sidebar/progress?parent=<parentId>` 等 GET 也需认证。主会话 ID 本轮一直是 `session-62d278ba-f009-4f63-a013-3a668daca199`。

**发布前检查**：
```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --check index.js
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --check client.js
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" .probe/check-undefined.mjs index.js client.js   # 粗略查未定义调用（有 setter 等误报）
git status --short
```
并且：`cordis_inspect` host `Tool.listTools` 确认主会话工具表**不含** `answer_search`；client Slots 确认 `answer-sidebar.conversation` available；UI 新建一条对应模式子会话读日志确认 `tool/call`、标题、面板内嵌对话等；清理测试子会话。

---

## 8. Git / 版本 / 发布约定（本次已固化）

- **提交门槛**：`node --check index.js && node --check client.js` 通过；每个提交能描述一项可观察行为；半成品不进 main（客户端 HMR 会立刻加载半成品）。**每次 `install_bundle` 之前先 commit**。已 push 的回退用 `git revert`，不要 `reset --hard`。
- **三层节奏**：commit 密 / tag 只给用户确认可用的版本 / Release 更疏（但发 Release 时说明要**累积**）。发布后若发现缺陷：`gh release delete vX --yes --cleanup-tag` 撤回 Release+tag，修好后递增补丁版再发；不重写已发布 tag。
- **Release 说明格式**：
  1. 开头写适用 DSH 版本与替代版本（例：仅 DSH 0.2.x；0.3.0 请用 v0.36.2）；
  2. 「自上一个 Release 以来的变更（含 tag-only：vA → vB）」逐版本列要点；
  3. 本版修复 / 验收 / 已知问题。
  4. 发布前用 **tag 指向的实际文件**核对说明（`git show <tag>:index.js | grep -c 'function xxx'` 这类检查）；本次正是因为 v0.35.3 tag 缺函数但说明宣称可用才撤回。
- `gh` 用法：`gh release view vX --json body --jq .body > notes.md`、`gh release edit vX --notes-file notes.md`、`gh release create vX --title "x.y.z" --notes-file notes.md --latest`、`gh release delete vX --yes --cleanup-tag`。`gh auth status` 应为 GroocyX。GitHub API 走 hosts 固定的 `140.82.113.6 api.github.com`（见 `~/.dsh/AGENTS.md`），不需要 token 或屏幕自动化。**不要把 token 贴进聊天**。
- 发布当前状态：`v0.36.2`（Latest，可用）；撤回 `v0.35.3`、`v0.36.0`、`v0.36.1`；旧 Release 已加「仅 DSH 0.2.x」提示，`v0.35.5` 说明已重写为 0.35.2→0.35.5 累积。
- 文档：每次改动同步 `CHANGELOG.md`（逐版本）与 `PROGRESS.md`（里程碑 + 已知限制）；`README.md` 描述行为，文档行号引用可能随代码改动漂移，改后需核对。

---

## 9. 已知遗留 / 可用但不完美

1. 模型偶发在回答开头写英文旁白（`Now I have the details: …`）；用户认为属偶发、明确决定**不为个例改提示词**。若再次复现再评估。
2. 标题由「宿主摘要优先（6 秒宽限）→ 用户问题」决定；若宿主 provider 失败但超过 6 秒才返回，会被问题标题先钉住（可接受）。
3. 默认 `answer_search` 只在子会话创建/恢复时注册（`agent/created`）；一个子会话如果在同一进程内被恢复，依赖 `agent/created` 再次触发。持久化的旧搜索子会话识别靠父目录标签。若以后改标题/标签命名，需保留 `isSearchChild` 判定同步更新。
4. `docs/ARCHITECTURE.md` 中仍有一些行号引用是更早版本写的，改动前用 grep 核对；旧截图（panel.png 等）来自 0.2.2 时代，界面文字/形状可能已变。
5. 仓库根文档里 `README.md` 的「状态」行在 0.36.2 标为「开发中」，发布/收尾时可改成稳定描述（非功能问题）。
6. `dsh-better-sidebar` 曾在 0.2.2 验证共存；0.3.0 下它是否启用未验证。`dsh-git-remotes` **从未安装/验证**（用户明确说无需验证）。
7. 宿主 HTTP 路由无/缺认证会 401；若未来新功能需要自动化测试，可考虑为本地测试加认证方式或使用官方 remote 通道，不要绕过认证。

---

## 10. 接下来：为「已适配 DSH 的 git 功能」继续开发

**重要**：截至本交接，本仓库**没有任何 git 相关功能代码**（只有发布/运维流程用到 git/gh）；`dsh-git-remotes` 也不在 profile 依赖里（`desktop/package.json` 无此项）。所以新会话第一步应是**和用户确认「git 功能」的具体需求与边界**（例如：在插件里集成 git 状态查看/操作？新增侧栏 tab / 动作 / 工具？是否操作当前 workspace cwd 的仓库？只读还是允许写操作/提交/推送？权限与审批、失败回退、测试仓库范围）。

**适合复用的 0.3.0 扩展点（已实测）**：
- **宿主工具**（若 git 功能要让主会话/子会话的模型调用）：在插件 ctx 里定义 `ToolDefinition`（`name/description/parameters/output:{schema,render}/execute(args, exec)`），`execute` 从 `exec.agent.id`/`exec.signal` 拿到调用者与取消信号；如只给特定角色用，按 §5 注册到目标 Agent 的 `agent.ctx.tools`（不要全局注册后靠报错）。
- **工具/插件随 Agent 创建注入**：`agent/created`（await 才能保证首步可用）、`agent/disposed`；`agent/pre-step` 适合拦截/注入上下文但**不能**用来补注册工具。
- **HTTP 路由**（给本插件 UI 用）：`scoped.webServer.register({kind:'exact', path, handler})`；注意认证，且本插件所有路由都挂在 `/answer-sidebar/` 前缀下，新前缀注意不要撞。
- **客户端 UI**：`ctx.slots.inject(name, () => ctx.slots.register(def, Component))`，只向存在的已声明槽位注册；本插件已占 `answer-sidebar.conversation`、`sidebar.right.pane.tab`（key=TAB_ID）等。若加新的右侧栏 tab，参照 `ui-subagent` 的 `SidebarChatTab`（资源/引用）或本插件简单 tab；需要在右键/标题槽注册对应 `sidebar.right.pane.tab.title`。`conversation.content` factory 是内嵌/展示会话的统一入口（embedded 模式）。
- **读取会话/事件**：`sessionQuery.readSession(id) -> {events}`；`ctx.sessions.list.getSnapshot()`、`ctx.get('sessions')`、`ctx.get('agents').get(id)`（live Agent，可能被销毁）、`subagents` 服务；事件订阅 `scoped.on('agent/...')` 配合 `scoped.effect(() => scoped.on(...))`。
- **权限/副作用**：写操作类 git 功能应遵守用户既有偏好——先说明理由、最小必要改动、可回退、默认不产生副作用；涉及用户仓库操作前先确认边界（不要擅自 commit/push/改历史/删除分支）。

**建议的新会话起步清单**：
1. 读 `AGENTS.md` + 本文；`git status`、`git log -3`、`package.json` 确认版本与工作树干净。
2. `cordis_inspect` host `Runtime.getVersion`（应 `0.3.0-rc.2`）；`client Slots` 看 `answer-sidebar.conversation` 是否 available；确认插件加载正常（若消失先按 §2 查 dsh-market/engines）。
3. 与用户确认 git 功能规格（见上）；必要时新建分支（高风险改动）；从「可运行节点」小步提交。
4. 宿主改动流程：commit → remove_bundle → install_bundle → **重启 DSH** → 按 §7 验证；客户端改动：保存 → Ctrl+R → 看槽位/UI。
5. 每个版本收口时更新 CHANGELOG / PROGRESS / README；验证通过后按 §8 打 tag、写累积式 Release notes、用 `gh` 发布；清理测试子会话。

---

## 11. 参考链接

- 仓库：https://github.com/GroocyX/dsh-answer-sidebar
- Release（Latest v0.36.2）：https://github.com/GroocyX/dsh-answer-sidebar/releases/tag/v0.36.2
- 插件内文档：`README.md`（用户向功能/限制）、`CHANGELOG.md`（逐版本）、`PROGRESS.md`（里程碑与踩坑）、`docs/ARCHITECTURE.md`（数据流/路由/槽位）、`docs/DEVELOPMENT.md`（调试/测试）、`docs/PUBLISHING.md`（发布）
- 全局规则：`~/.dsh/AGENTS.md`（GitHub 访问/API、通用工具坑）；本仓库 `AGENTS.md`（工程/会话机制/DSH 版本适配/回退流程）
