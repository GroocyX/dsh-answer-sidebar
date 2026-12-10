# 发布到 GitHub 的手动步骤

> 网络受限时无法由 Agent 代跑，以下命令在**本机终端**执行即可。

## 0. 前置

- 已安装 Git；GitHub 账号可用。
- 仓库目录：`dsh-answer-sidebar`（即本目录）。

## 1. 补齐发布前文件

发布前应存在：

| 文件 | 用途 |
|---|---|
| `README.md` | 使用者文档（功能、安装、模式对比、限制） |
| `CHANGELOG.md` | 版本记录 |
| `LICENSE` | MIT 文本 |
| `.gitignore` | 排除 `node_modules/`、`.probe/`、日志等 |
| `docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md` | 技术文档 |
| `docs/PUBLISHING.md` | 本文件：发布步骤 |
| `package.json`、`cordis.patch.yml` | bundle 清单与插件树补丁 |
| `index.js`、`client.js` | 宿主半与客户端半 |
| `locale/zh.json`、`locale/en.json`、`icon.svg` | 文案与图标 |
| `.github/workflows/ci.yml` | 语法与 JSON 校验 |
| `PROGRESS.md`、`dev-host.ps1`、`dev-client.ps1` | 开发资产，**随仓库发布**（文档中多处引用） |
| `screenshots/` | 截图（**需本人补充**，见下） |

截图建议三张，放进 `screenshots/`：

- `panel.png` —— 右侧栏答疑管理面板（列表 + 底部输入区）
- `conversation.png` —— 面板内嵌的子会话对话
- `selection-chip.png` —— 划选文本后出现的「答疑」胶囊

## 2. 初始化本地仓库

```bash
cd dsh-answer-sidebar
git init
git add .
git status            # 确认没有把 .probe/ 之类带进去
git commit -m "feat: dsh-answer-sidebar 0.33.2"
git tag -a v0.33.2 -m "0.33.2"
```

## 3. 在 GitHub 创建空仓库

网页操作：New repository → 名称 `dsh-answer-sidebar` → **不要**勾选初始化 README / .gitignore / LICENSE → Create。

> 仓库 owner 已按 `GroocyX` 固化在 `package.json` 的 `repository` / `homepage` / `bugs` 里；若你的账号不是 `GroocyX`，先改这三处再推送。

## 4. 关联并推送

```bash
git branch -M main
git remote add origin https://github.com/GroocyX/dsh-answer-sidebar.git
git push -u origin main --tags
```

若使用 SSH：

```bash
git remote add origin git@github.com:GroocyX/dsh-answer-sidebar.git
```

## 5. 发布 Release

1. 仓库页 → Releases → Draft a new release；
2. Tag 选 `v0.33.2`；
3. 标题 `0.33.2`，正文粘贴 `CHANGELOG.md` 中对应段落；
4. 说明里附安装方式与「首次安装需重载 DSH」等注意事项；
5. Publish。

## 6. 发布后自查

- 仓库首页 README 正常渲染（图片路径为相对路径 `screenshots/...`）；
- `package.json` 的 `repository` / `homepage` / `bugs` 指向真实仓库；
- Release 的 tag 与 `package.json` 的 `version` 一致；
- 如需接入插件市场索引，按索引要求补 `keywords`、描述与截图。

## 注意事项

- `package.json` 里的 `name` 是插件标识，发布后**不要随意改名**，否则已安装用户会失去升级路径。
- 本插件无构建步骤（纯 JS），无需 `dist/`，但**不要**把 `node_modules/` 提交上去。
- 若后续把 `dev-client.ps1` / `dev-host.ps1` 移入 `scripts/`，请同步更新 README 与 `docs/DEVELOPMENT.md` 中的路径。
