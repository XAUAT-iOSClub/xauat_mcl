---
name: xauatmc-develop
description: 在 xauat_mcl 的 Electron、preload 或 React 渲染层实现功能和修复问题时使用。
---

<!-- Source: .ai/skills/xauatmc-develop/SKILL.md; edit source, then pnpm ai:sync. -->

# 开发与预览

读取仓库根 `AGENTS.md`、`docs/development/workflow.md` 和 `docs/development/verification.md`，再查目标模块现有实现。

1. 将用户场景对应到主进程、preload、renderer；文件和凭据等系统能力由主进程处理，preload 暴露具体 API 与类型。不要给页面开放任意命令或文件访问桥。
2. 沿用当前 Electron / TypeScript / React / Vite 结构。参考 XAUATMCL 时提取行为与组织方法，不复制 Rust/Tauri 调用、Next 路由或 Chakra 组件。
3. 精准修改目标链路。新增 IPC 操作同步维护声明、主进程处理和页面调用，检查输入、失败与事件清理；未来游戏核心保持与 Electron 解耦。
4. UI 可用 `pnpm dev` 查看。独立浏览器预览需先确认 bridge 是否存在；mock 标清返回与失败场景，不能把 mock 结果当成系统功能已验证。
5. 按改动选择检查，交接变更、验证结果、mock 边界和未完成项。用户限定仅搭框架时不擅自执行外部联调或发布。
