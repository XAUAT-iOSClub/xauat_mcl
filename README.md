# xauat_mcl · 仙建世界客户端

基于 Electron、TypeScript、React 与 Vite 的独立项目。当前应用仍为桌面骨架；产品计划见 [PRD](docs/PRD.zh-Hans.md)。研发框架支持 Codex、Claude Code、Google Antigravity 和 Qoder CLI。

## 开始开发

使用 Node.js 24（最低 24.14.1）与 `package.json` 指定的 pnpm 版本。

```bash
pnpm install --frozen-lockfile
pnpm dev
```

## AI 研发框架

- [AGENTS.md](AGENTS.md)：共享项目事实、模块边界、命令与 skills 入口。
- [框架维护](docs/development/ai-framework.md)：四工具接入、共享技能、符号链接与借鉴经验。
- [贡献指南](CONTRIBUTING.md)：任务分支、提交、PR 和维护者职责。
- [需求与开发流程](docs/development/workflow.md)：从任务到交接。
- [检查与验证](docs/development/verification.md)：命令和实际能力的区别。
- [发布框架](docs/release/README.md)：标签、桌面产物、GitHub 与 Downloader 接入点。

```bash
pnpm ai:link     # 按需建立 .claude/skills 与 .qoder/skills 相对链接
pnpm ai:check    # 检查共享目录与链接，不修改文件
pnpm check       # skills 链接、lint 与类型检查
pnpm build       # 应用编译
```

本轮只搭建研发框架。四工具实际会话验收、跨平台实机检查、双版本演练和 Downloader 联调均待后续启动；发布工作流默认未启用。

## 桌面打包

`pnpm build:win`、`pnpm build:mac`、`pnpm build:linux` 使用现有 electron-builder 配置。应用标识、品牌信息、签名与更新地址仍有初始化占位配置，这些命令不代表可正式发行。后续发行目标和接入事项见发布说明。
