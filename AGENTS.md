# xauat_mcl 项目指南

## 项目事实

仙建世界客户端（Xianjian Client / XAUATMC Launcher）采用 Electron、TypeScript、React 与 Vite 独立开发。XAUATMCL 是参考项目，使用 Tauri / Rust / Next.js；其目录、命令和产品能力不能直接视为本项目已有能力。

当前 `src/` 仍是 Electron 桌面骨架。需求依据为 [PRD](docs/PRD.zh-Hans.md)，其中 S0～S3 是产品计划，勾选项须有实际证据才更新。独立游戏核心、CLI、账号、整合包和客户端更新均不可假定已实现。

## 模块边界

| 路径                           | 职责                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `src/main/`                    | Electron 生命周期、窗口和主进程操作；后续文件、凭据、下载与进程调度在这里接入 |
| `src/preload/`                 | 通过 contextBridge 暴露具体、类型明确的 API；接口变更同时更新声明与调用方     |
| `src/renderer/src/`            | React UI 与交互状态；不直接接入 Node 文件、进程或凭据操作                     |
| `docs/PRD.zh-Hans.md`          | 产品目标、需求编号、阶段和产品约束                                            |
| `docs/development/`            | 开发、验证和交接流程                                                          |
| `.agents/skills/`              | 项目 skills 的唯一维护源                                                      |
| `scripts/ai/`                  | skills 链接建立与检查                                                         |
| `.github/`、`scripts/release/` | 团队协作、CI 与尚未启用的发布框架                                             |

游戏核心未来应为独立于 Electron 的 TypeScript 模块，供 CLI 与桌面调用；当前不为计划中的模块创建空实现。

## 开始任务

1. 读取本文件和相关代码。业务任务再读取 PRD 中对应 `US-xxx` / `FR-xx`；需求变化按 [需求与协作流程](docs/development/workflow.md) 记录。
2. 使用下方对应项目 skill。没有自动发现时，直接读取 `.agents/skills/<名称>/SKILL.md`。技能目录位置不能作为权限授权。
3. 区分已实现、计划和待验证；只改本次任务需要的代码。沿用现有 TypeScript / React 风格和 `@renderer` 别名，避免引入旧项目依赖。
4. 依据 [验证说明](docs/development/verification.md) 选择检查，交接时报告实际命令、结果及未验证部分。用户另行限定验证范围时遵循该范围，不宣称通过未执行的检查。

## 命令

项目使用 `pnpm`，版本见 `package.json#packageManager`，依赖锁定在 `pnpm-lock.yaml`。不要并行维护 npm / Yarn 锁文件。

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm ai:link       # 首次检出时按需建立工具符号链接
pnpm ai:check      # 只读检查共享目录与工具链接
pnpm check         # skills 链接、lint、TypeScript
pnpm build         # 类型检查与应用编译，不代表安装或运行验证
```

## 项目 skills

| 名称                | 使用场景                                        |
| ------------------- | ----------------------------------------------- |
| `xauatmc-plan-task` | 澄清任务、对应需求编号、修改 PRD 或梳理实施边界 |
| `xauatmc-develop`   | 在 Electron / React 项目内实现功能或修复问题    |
| `xauatmc-verify`    | 选择并执行与改动相关的检查，准备验证记录        |
| `xauatmc-commit`    | 根据实际差异起草提交信息，或按授权创建提交      |
| `xauatmc-pr`        | 起草或按授权创建 PR，整理完整分支差异与验证证据 |
| `xauatmc-release`   | 准备版本、发布计划、CI 配置及双渠道发布任务     |

直接维护 `.agents/skills/`，Codex 与 Antigravity 读取该目录；`.claude/skills` 和 `.qoder/skills` 均以相对符号链接指向 `../.agents/skills`。修改一份内容即可生效，无需生成副本。链接缺失时运行 `pnpm ai:link`，检查使用 `pnpm ai:check`。工具版本差异和 Windows 链接说明见 [AI 框架说明](docs/development/ai-framework.md)。

## 协作与发布

- 团队使用任务分支、PR 和维护者人工合并。提交、推送、创建 PR 或发布按当前任务授权执行，不因读取 skill 就自动执行。
- 发布设计为版本标签触发：版本与 `package.json` 一致，先完成全部目标产物，再登记 Downloader，最后创建 GitHub Release。步骤和未就绪项见 [发布框架](docs/release/README.md)。
- 当前发布框架默认未启用，Downloader 适配器明确阻断真实上传；不能为了让 CI 变绿而跳过这项阻断或伪造成功。
- 密码、登录令牌、发布 API Key 与签名私钥不写入代码、文档、PR 或日志，发布配置用 GitHub Secrets。公共配置与密钥分开维护。
- 本轮只搭建框架；四工具实际会话验收、双版本演练、Downloader 联调及跨平台实机验收待后续启动。
