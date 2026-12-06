# AI 研发框架维护

## 已落地的结构

```text
AGENTS.md                         共享项目事实
CLAUDE.md                         Claude Code 的导入入口
.ai/skills/<name>/SKILL.md         唯一技能源，名称使用 xauatmc- 前缀
scripts/ai/sync-skills.mjs         生成与只读一致性检查
.agents/skills/                   Codex 与 Antigravity 的生成目录
.claude/skills/                   Claude Code 的生成目录
.qoder/skills/                    Qoder CLI 的生成目录
docs/development/                 任务、验证与交接说明
.github/                         Issue / PR 模板与工作流
scripts/release/                  本地发布计划与待联调适配器
```

根 `AGENTS.md` 保留所有工具都需要的事实；具体任务流程放 skill 和专题文档。Claude Code 的 `CLAUDE.md` 导入 `AGENTS.md`。其他工具读取共享入口，不额外维护相同内容的四份说明。根入口要求按任务读取专题文档，不依赖工具各不相同的子目录规则加载行为。

## 技能维护

六类技能为 `xauatmc-plan-task`、`xauatmc-develop`、`xauatmc-verify`、`xauatmc-commit`、`xauatmc-pr`、`xauatmc-release`。名称和 description 说明触发场景，正文给出本项目特有约束；不使用工具专有的权限字段或子代理设置作为通用行为保证。

```bash
pnpm ai:sync
pnpm ai:check
```

同步脚本复制完整技能包，包含未来新增的 references / scripts 等普通文件；不修改正文和相对资源路径、不添加时间戳。每个 skill 的来源注释与目录中的 `.xauatmc-generated.json` 标明维护位置。CI 检查源文件和三个目标目录的字节是否一致。

同步会更新由 manifest 管理的文件，并清理已从源删除的技能。其他自定义 skill 目录保持原样；与未接管的同名目录冲突、生成技能内出现未管理文件或符号链接时，脚本停止并报告，不覆盖用户资产。不要手动修改 manifest 来接管其他文件。

生成目录随源一起提交。格式化只作用于 `.ai/skills/` 源，三个生成目录已从 Prettier 排除；格式化后再次同步即可。技能是否能自动发现、何时触发，仍需在团队安装的工具版本中实际验证。

## 四工具接入

| 工具               | 项目上下文                   | 项目 skills       |
| ------------------ | ---------------------------- | ----------------- |
| Codex              | `AGENTS.md`                  | `.agents/skills/` |
| Claude Code        | `CLAUDE.md` 导入 `AGENTS.md` | `.claude/skills/` |
| Google Antigravity | `AGENTS.md`                  | `.agents/skills/` |
| Qoder CLI          | `AGENTS.md`                  | `.qoder/skills/`  |

从仓库根打开项目；生成目录已提交时不需要每位同学重复安装技能。没有自动发现时，可明确要求工具读取 `.ai/skills/<name>/SKILL.md`，并记录所用版本与差异。这里的文件生成不证明四工具会话验收已通过。

官方入口：[Codex](https://learn.chatgpt.com/docs/build-skills)、[Claude Code memory](https://code.claude.com/docs/en/memory)、[Claude Code skills](https://code.claude.com/docs/en/skills)、[Antigravity rules](https://antigravity.google/docs/rules/)、[Antigravity skills](https://antigravity.google/docs/skills/)、[Qoder CLI memory](https://docs.qoder.com/cli/memory)、[Qoder CLI skills](https://docs.qoder.com/cli/Skills)。工具升级后，先核对文档与实际加载，再调整入口。

## 从参考项目学到的做法

| 参考经验                                             | 本项目的适配                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| XAUATMCL 的 AGENTS 提供项目地图与精准修改约定        | 区分 Electron 三层和未来游戏核心，写清骨架现状与 PRD 计划           |
| 将 PRD、提交、PR、发布、预览组织为项目 skills        | 使用六类技能及共享生成机制，流程覆盖需求到交接                      |
| 前端独立预览并说明 mock 范围                         | 沿用 Vite，明确浏览器只验证 UI，系统链路在 Electron 验证            |
| 检查脚本和 CI 提供证据                               | 复用 lint／typecheck／build，加 skills 一致性检查；不移植 Rust 检查 |
| ios_club_app 先上传 Downloader 再创建 GitHub Release | 保留双渠道阶段顺序，桌面产物、签名和恢复机制另行接入                |

参考 XAUATMCL 的文件为 `AGENTS.md`、`.agents/skills/` 和 `.github/workflows/`；Downloader 调用样例来自 ios_club_app 的 `.github/workflows/release.yml` 与 `scripts/release.sh`。这些源项目不作为当前仓库运行依赖。

## 当前边界

项目固定 pnpm 版本，并在 `pnpm-workspace.yaml` 关闭执行脚本前的隐式重装；依赖安装显式使用 `pnpm install --frozen-lockfile`。该文件同时允许 `electron-winstaller` 的架构选择脚本，避免 pnpm 12 的依赖构建检查阻断安装；后续新增带安装脚本的依赖仍需单独检查。

本轮已提供规则、技能、生成机制和工作流框架。后续启用任务再处理四工具会话验收、仓库保护配置、实机验证、签名资源、Downloader 联调及发布演练。框架文件存在和流程真实跑通是两种不同状态。
