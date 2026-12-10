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
- 会话标题由**首条消息**生成，并会覆盖 `rename`：要摘要式标题就把问题放在消息最前面。
- 轮次判据统一为「助手有正文」；划选定位优先读 DOM `data-chat-turn`，文字匹配只作兜底。

## 发布与文档

- 版本号语义化；每次改动追加 `PROGRESS.md`（里程碑 + 已知限制），文档与代码必须一致。
- 文档中的 `文件:行号` 引用必须真实；代码改动后行号会漂移，需整体重算（本仓库曾用
  「文档撰写时的源码快照 diff」方式批量校正）。
- 交互态截图只能人工触发：策略禁止 agent 驱动 DSH 自身窗口，浏览器通道也禁止访问 DSH 地址。
  agent 只负责按窗口坐标裁剪与落盘。
- `package.json` 的 `name` 是插件标识，发布后不要改名，否则已安装用户失去升级路径。
