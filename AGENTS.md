# 本插件的开发约定

> 只适用于 `dsh-answer-sidebar` 的开发与发布。通用的 GitHub 访问与工具坑在 `~/.dsh/AGENTS.md`。

## 工程约束

- 本地 link 安装的插件**不能**用裸包名 `import '@deepseek-ai/dsh-*'`（`ERR_MODULE_NOT_FOUND`）；
  需要宿主能力只能 `ctx.get('<service>')` 或 `ctx.inject([...])`。
- 客户端（`client.js`）改动走 HMR 即时生效；**宿主（`index.js`）改动必须
  `remove_bundle` + `install_bundle`**，重复安装会报已存在。
- 主题变量名 ≠ 语义：`--dsw-alias-brand-primary` 在本主题是**中性色**（浅色近黑/深色近白），
  蓝色用 `--dsw-static-blue-500`。UI 只用主题变量 + `color-mix`，优先借用官方活的 `className`。
- React：`useState` 声明必须早于任何派生计算（TDZ 已踩两次）；改 JSX 结构后必须核对
  **旧挂载是否残留**（曾导致编辑器渲染两次）。

## 会话与子代理机制

- 会话摘要的主键是 `id`，不是 `sessionId`（用错会让 `activeSession()` 永远 undefined）。
- 父会话的子会话目录是 **append-only**：删掉子会话日志后目录记录仍在，官方「子智能体」页
  也不过**滤归档的条目** → 面板必须按「真实存在」过滤，不能只信目录。
- DSH **没有删除会话的 API**，流程固定为：备份 → 摘 `workspace.json` → 删日志目录 →
  删 `session_projcache` → 全盘复扫；删除前做边界校验（`origin`/`parentSession`/工作区成员/归档置顶）。
- `agent.send(msg, 'next-turn', false)` 需要**活着的 Agent**；子会话结算即销毁 →
  「静默注入上下文」不可行，改子会话内容只能走 `subagents.sendMessage`。
- 子会话结算会以 user 消息唤醒父会话：用 `agent/pre-step` 返回 `{kind:'reject'}` 拦截，
  判据必须精确（只拦「纯结算通知」），否则会误杀用户消息。
- 会话标题：宿主在首条消息过大时会退化为「前缀截断」fallback（`session-title-llm` 的 4096 字节预算）。创建后立即用 `sessionTitle.rename(ctx.get('sessions').get(id), title)`（**传 Session，不是 Agent**）写入 `user` 来源标题即可钉住，后续自动生成不再改它。
- 轮次判据统一为「助手有正文」；划选定位优先读 DOM `data-chat-turn`，文字匹配只作兜底。
- 答疑子会话**不允许再嵌套**：子会话的「轮」是投递的问题与回答，不是主会话对话轮，嵌套会让轮数/同步/补全失去意义。宿主按父会话 `header.origin === 'subagent'` 拒绝；客户端隐藏动作行按钮与胶囊、面板输入区替换为提示。

## DSH 版本适配

- `engines.dsh` 是启动预检门槛：DSH 用 `semver.satisfies(runtime, range, { includePrerelease: true })`；切到 `0.3.0-rc.2` 这类预发布版时，范围里应显式写出带预发布标记的下界（当前：`^0.2.2 || >=0.3.0-rc.2 <0.4.0-0`）。
- 插件「消失」时按顺序查：①`dsh-market` 状态（`~/.dsh/profiles/desktop/.dsh-market/state.json` 的 `disabled` 数组 + 同目录 `log.ndjson` 的 `plugin kept off`）——它会在启动时强制关掉名单里的插件，与 `plugin_manager` 的 enabled 是两套状态；②`engines.dsh` 是否接受当前运行时（`cordis_inspect` host Runtime getVersion）；③宿主模块是否真的被导入（临时在模块顶层写日志文件即可判断）。
- DSH 0.3.0 变化：槽位严格声明制（向未声明槽位注册会抛错并回滚整个客户端 apply；官方删了 `conversation.session.header.actions.subagent.footer`）；`tools.register(tool)` 不再接受 `{ when }` 也不能用 `restrict` 做全局屏蔽。
- 0.3.0 下限制工具可见性的正确姿势：**注册到目标 Agent 的作用域** `agent.ctx.tools.register(tool)`。本插件的做法：创建搜索子会话前预留 `childId`（`startActivation({ childId })`），`agent/created` 时按 id（或持久化目录标签回退）注册，`agent/disposed` 释放，`WeakMap` 防重复；注意 `agent/pre-step` 太晚（工具清单在此之前已快照）。
- `ctx.sessions.retain(id, { source })` 在 0.3.0 默认**不保留对话**：要内嵌对话必须传 `facets: { conversation: true }`；`conversation.content` 还需 `onWorkspaceSelected`。缺 facet 的症状是面板内嵌对话空白而主视图正常。
- 仍可用：`ctx.sessions.list.getSnapshot()`、`sidebarRightTabs.register`、`sidebarRight.openTab`、`agent/pre-step`。
- 升级后验证：重启 → 查 `cordis_inspect` 客户端 Slots（如 `answer-sidebar.conversation` 是否可用）→ 在面板新建一条子会话做端到端确认。

## 发布与文档

- `HANDOVER.md` 是给下一次会话的本地交接文档：已写入 `.gitignore`，**不入库、不提交**（旧版误提交的 `0dab06b` 仍在历史里，当前树已移除）。
- 版本号语义化；每次改动追加 `PROGRESS.md`（里程碑 + 已知限制），文档与代码必须一致。
- 文档中的 `文件:行号` 引用必须真实；代码改动后行号会漂移，需整体重算（本仓库曾用
  「文档撰写时的源码快照 diff」方式批量校正）。
- 交互态截图只能人工触发：策略禁止 agent 驱动 DSH 自身窗口，浏览器通道也禁止访问 DSH 地址。
  agent 只负责按窗口坐标裁剪与落盘。
- `package.json` 的 `name` 是插件标识，发布后不要改名，否则已安装用户失去升级路径。

## 回退与提交（git 作为回退手段）

**原则：git 是回退手段，按「可运行节点」提交；不做逐行提交，也不每次提交都升版本。**

### 提交条件（两条同时满足）

1. `node --check index.js && node --check client.js` 通过；
2. 该提交能描述一项**可观察的行为变化**。

半成品不进 `main`：客户端 HMR 会把半成品立刻加载进正在运行的页面，提交它等于存档一个 bug。

### 三层密度

| 层次 | 密度 | 说明 |
|---|---|---|
| commit | 密 | 每个可运行节点一次 |
| tag | 中 | 只在用户确认可用时打 |
| Release | 疏 | 里程碑，汇总期间的 tag |

### 按改动类型的节奏

| 改动 | 提交时机 | tag |
|---|---|---|
| 客户端 UI/文案/样式 | HMR 观察一次后 commit | 攒到版本 |
| 宿主 `index.js` | `node --check` → commit → 重装 → **重启**验证 | 验证通过后 |
| 高风险重构（同步协议、标题生成、pre-step 闸） | 先 commit 基线 → 分支开发 → 合 main | 单独 tag |
| 一次性探针/诊断路由 | 不进 `main`（或提交后立刻删） | 否 |

### 回退操作

| 场景 | 操作 |
|---|---|
| 客户端、未提交 | `git checkout -- client.js`（HMR 自动生效） |
| 客户端、已提交 | `git revert <sha>`（HMR 自动生效） |
| 宿主、已提交 | `git revert <sha>` → `remove_bundle` + `install_bundle` → **重启 DSH** |
| 大回退到确认可用版本 | commit/stash 当前改动 → `git reset --hard <tag>` → 重装 → 重启 |

- **已 push 之后用 `git revert`，不要 `reset --hard`**（后者要 force push，远端历史与 CI 会断线）；
- 只有「本地未推、确定丢弃」才用 `reset --hard`；
- **每次 `install_bundle` 之前必须 commit**，保证装进 profile 的代码永远对应一个可回退点。

### git 兜不住的部分（仍走原有边界流程）

- `~/.dsh/profiles/*/package.json`、`workspace.json`、`~/.dsh/AGENTS.md`（不在仓库内；BOM 会导致工作区加载失败）；
- 会话/子会话日志、localStorage（x/y 覆盖区间、排序偏好、children 缓存）；
- 已安装 bundle 与运行中的宿主进程：**回退代码后必须重装 + 重启**，重装不会重载已运行的宿主模块。

### 推送前检查

- `git grep "ghp_\\|sk-"` 查 token 形态；
- `.gitignore` 覆盖 `*.token`、`.env`、`.probe/`；
- 若 CI 是 push 触发，改成 tags/PR 触发，避免 Actions 记录膨胀。
