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

四工具实际会话验收、跨平台实机检查、双版本演练和 Downloader 联调均待后续启动；正式发布工作流默认未启用。手动 Windows 测试包构建独立运行，见下文。

## 桌面打包

`pnpm build:win`、`pnpm build:mac`、`pnpm build:linux` 使用现有 electron-builder 配置。应用标识、品牌信息、签名与更新地址仍有初始化占位配置，这些命令不代表可正式发行。后续发行目标和接入事项见发布说明。

### GitHub Actions 手动构建 Windows 测试包

工作流文件为 [build-windows.yml](.github/workflows/build-windows.yml)，仅通过 `workflow_dispatch` 手动触发，在 Windows runner 上构建 x64 NSIS 安装包。

1. 将工作流提交并合并到 GitHub 仓库的默认分支。
2. 打开仓库 **Actions → Build Windows test package → Run workflow**，选择要构建的分支并启动。
3. 等待检查、测试和打包成功，在该次运行的 **Artifacts** 中下载 `windows-x64-test-<运行编号>-<尝试次数>`。
4. 解压后运行 `xauatmcl-<版本>-setup.exe`，在 Windows 实机检查安装、启动和卸载。

工作流使用项目固定的 Node.js、pnpm 版本和锁文件，执行 `pnpm check`、`pnpm test`、`pnpm build`，再执行：

```bash
pnpm exec electron-builder --win nsis --x64 --publish never
```

测试包不配置代码签名，Windows 可能显示未知发布者或 SmartScreen 提示；打包成功不代表已通过实机验收。产物保留 14 天，不创建 GitHub Release，不上传 Downloader，也不需要启用 `XAUATMC_RELEASE_ENABLED`。正式发布流程仍按[发布框架](docs/release/README.md)接入。

项目源码已公开在 [XAUAT-iOSClub/xauat_mcl](https://github.com/XAUAT-iOSClub/xauat_mcl)。

## 许可证

本项目采用 [MIT 许可证](LICENSE)，版权声明为 `Copyright (c) 2026 XAUATMC and contributors`。使用、修改和分发时请保留版权与许可声明。第三方依赖及素材遵循其各自的许可证。
