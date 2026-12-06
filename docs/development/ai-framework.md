# AI 研发框架维护

## 已落地的结构

```text
AGENTS.md                        共享项目事实
CLAUDE.md                        Claude Code 的导入入口
.agents/skills/<name>/SKILL.md    唯一技能正文，名称使用 xauatmc- 前缀
.claude/skills -> ../.agents/skills
.qoder/skills  -> ../.agents/skills
scripts/ai/link-skills.mjs        建立与只读检查相对符号链接
docs/development/                任务、验证与交接说明
.github/                        Issue / PR 模板与工作流
scripts/release/                 本地发布计划与待联调适配器
```

根 `AGENTS.md` 保留所有工具都需要的事实；具体任务流程放 skill 和专题文档。Claude Code 的 `CLAUDE.md` 导入 `AGENTS.md`。其他工具读取共享入口，不额外维护相同内容的四份说明。根入口要求按任务读取专题文档，不依赖工具各不相同的子目录规则加载行为。

## 技能维护

六类技能为 `xauatmc-plan-task`、`xauatmc-develop`、`xauatmc-verify`、`xauatmc-commit`、`xauatmc-pr`、`xauatmc-release`。名称和 description 说明触发场景，正文给出本项目特有约束；不使用工具专有的权限字段或子代理设置作为通用行为保证。

```bash
pnpm ai:link     # 首次检出后，按需建立缺失链接
pnpm ai:check
```

直接编辑 `.agents/skills/`，两个工具目录通过相对符号链接读取同一份内容，新增或修改技能立即反映到链接目录，无需执行同步命令。references / scripts 等资源也随目录共享，技能内资源引用保持相对路径。

链接脚本只创建缺失链接。目标已经是普通文件、实体目录或指向其他位置的链接时，脚本停止并报告，不覆盖或删除已有内容。`pnpm ai:check` 只读检查共享目录、技能入口和两个链接，CI 使用同一命令。不再维护生成清单或 skills 副本。

提交 `.agents/skills/` 的正文和两个符号链接本身。Prettier 格式化实体目录，排除两个工具链接路径，避免重复处理。这里检查的是文件系统链接；各工具是否扫描链接以及何时触发技能，仍需后续实际会话验证。

## Windows 检出

相对符号链接可随 Git 提交。Windows 同学需先启用开发者模式或具备创建符号链接的权限，并在检出前设置 `git config --global core.symlinks true`；也可以在满足权限后运行 `pnpm ai:link` 建立缺失链接。

若 Git 已将链接检出为写着目标路径的普通文本文件，先核对其内容、移走该文件，再运行 `pnpm ai:link`。脚本不会自动删除它。此模式不生成 Windows junction 或绝对路径链接，以便仓库移动后仍指向仓库内的共享目录。

## 四工具接入

| 工具               | 项目上下文                   | 项目 skills       |
| ------------------ | ---------------------------- | ----------------- |
| Codex              | `AGENTS.md`                  | `.agents/skills/` |
| Claude Code        | `CLAUDE.md` 导入 `AGENTS.md` | `.claude/skills/` |
| Google Antigravity | `AGENTS.md`                  | `.agents/skills/` |
| Qoder CLI          | `AGENTS.md`                  | `.qoder/skills/`  |

从仓库根打开项目，检查工具链接正确即可。没有自动发现时，可明确要求工具读取 `.agents/skills/<name>/SKILL.md`，并记录所用版本与差异。文件系统链接有效不代表四工具会话验收已通过。

官方入口：[Codex](https://learn.chatgpt.com/docs/build-skills)、[Claude Code memory](https://code.claude.com/docs/en/memory)、[Claude Code skills](https://code.claude.com/docs/en/skills)、[Antigravity rules](https://antigravity.google/docs/rules/)、[Antigravity skills](https://antigravity.google/docs/skills/)、[Qoder CLI memory](https://docs.qoder.com/cli/memory)、[Qoder CLI skills](https://docs.qoder.com/cli/Skills)。工具升级后，先核对文档与实际加载，再调整入口。

## 从参考项目学到的做法

| 参考经验                                             | 本项目的适配                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------------- |
| XAUATMCL 的 AGENTS 提供项目地图与精准修改约定        | 区分 Electron 三层和未来游戏核心，写清骨架现状与 PRD 计划         |
| 将 PRD、提交、PR、发布、预览组织为项目 skills        | 使用六类技能及共享目录，流程覆盖需求到交接                        |
| 前端独立预览并说明 mock 范围                         | 沿用 Vite，明确浏览器只验证 UI，系统链路在 Electron 验证          |
| 检查脚本和 CI 提供证据                               | 复用 lint／typecheck／build，加 skills 链接检查；不移植 Rust 检查 |
| ios_club_app 先上传 Downloader 再创建 GitHub Release | 保留双渠道阶段顺序，桌面产物、签名和恢复机制另行接入              |

参考 XAUATMCL 的文件为 `AGENTS.md`、`.agents/skills/` 和 `.github/workflows/`；Downloader 调用样例来自 ios_club_app 的 `.github/workflows/release.yml` 与 `scripts/release.sh`。这些源项目不作为当前仓库运行依赖。

## 当前边界

项目固定 pnpm 版本，并在 `pnpm-workspace.yaml` 关闭执行脚本前的隐式重装；依赖安装显式使用 `pnpm install --frozen-lockfile`。该文件同时允许 `electron-winstaller` 的架构选择脚本，避免 pnpm 12 的依赖构建检查阻断安装；后续新增带安装脚本的依赖仍需单独检查。

本轮已提供规则、共享技能、工具链接和工作流框架。后续启用任务再处理四工具会话验收、仓库保护配置、实机验证、签名资源、Downloader 联调及发布演练。框架文件存在和流程真实跑通是两种不同状态。
