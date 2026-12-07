# 启动器 UI 层 · Plan

状态：已确认实施计划（2026-12-07；3D 皮肤/贴图 IPC、窗口规格与双主题已确认，当前仅交付方案文档，待授权后启动实施）。视觉与架构方案见 [Design](design.md)，需求依据见 [PRD](../../docs/PRD.zh-Hans.md)，检查边界见 [验证说明](../../docs/development/verification.md)。

---

## 1. 实施原则与依赖顺序

按「设计底座 → 全局外壳与 Dock → 三大页面与业务迁移 → 皮肤贴图增强 → 视觉与回归验证」的纵向顺序分阶段推进，每阶段完成后均可运行 `pnpm check`、`pnpm test`、`pnpm build` 并在界面中直观验收，不一次性堆砌未联调的空组件。

```text
P0 样式底座、暖色主题、壁纸素材与图标封装
  → P1 共享数据上下文与「上层舞台 + 底部 Dock」外壳（含账号/启动/任务浮层）
  → P2 首页与小组件体系（含皮肤披风小组件首版、当前实例卡、入服清单、服务器卡片）
  → P3 整合包与 MC 版本配置页（实例管理、多加载器创建、整合包导入）
  → P4 设置页与关于页（外观、Java/内存、下载与认证组件、诊断更新、关于）
  → P5 真实皮肤与披风贴图链路（可选增强：主进程 Yggdrasil 贴图缓存 IPC + 3D 展示）
  → P6 自动化回归、多视口视觉审查与交接
```

P2、P3、P4 在 P1 完成后相互独立，可按顺序快速推进；P5 已确认为本轮完整交付范围（引入 `skinview3d` 并补充 `auth:get-profile-textures` 只读 IPC），安排在主界面框架稳固后接入，避免跨进程改动与纯样式调整耦合。

---

## 2. 分阶段交付与退出条件

| 阶段 | 实施内容 | 涉及主要文件 | 退出条件与完成证据 |
| --- | --- | --- | --- |
| **P0 · 样式与基础原语** | 清理 Electron 模板残留 CSS；配置 Tailwind v4 + daisyUI v5 双主题（`xauat-warm-light` / `xauat-warm-dark`）与玻璃层级工具类；引入临时壁纸 `Florwyn-light/dark.jpg` 与品牌 `logo.jpeg`；实现 `AppIcon`（`lucide` + `morphicons/react`）、`SegmentedControl`、`GlassSheet`；更新 `index.html` 标题与默认主题；调整 `src/main/index.ts` 窗口尺寸（`1120×740`，最小 `920×640`）及 macOS `titleBarStyle: 'hiddenInset'` | `src/main/index.ts`、`src/renderer/index.html`、`src/renderer/src/assets/main.css`、`src/renderer/src/assets/wallpapers/*`、`src/renderer/src/components/ui/*` | `pnpm build` 通过，暖色浅/深双主题 Token 生效，`MorphIcon` 正常形变且遵循 `prefers-reduced-motion`，macOS 壁纸直通顶栏且拖拽区不遮挡红绿灯 |
| **P1 · 数据上下文与 Dock 外壳** | 建立 `LauncherDataContext`（聚合既有 `features/` Hooks）与 `UiPreferencesContext`；实现 `AppShell`、`BottomDock`（左圆用户登录/切换钮、中间圆角矩形 3 页菜单栏与滑动指示器、右圆游戏启动钮）、`AccountPopover`、`InstanceQuickSwitch`、`TaskCenterPopover`、`GameRunDialog` | `src/renderer/src/contexts/*`、`src/renderer/src/components/layout/*`、`src/renderer/src/App.tsx` | 底部 Dock 完整可用：登录/切换角色/退出、3 页切换动画、选择默认实例并触发启动、任务进度胶囊展示与取消/重试、游戏日志弹窗正常显示 |
| **P2 · 首页与小组件网格** | 安装锁定 `skinview3d`；实现 `HomePage` 与 `HomeWidgetRegistry`；交付 `SkinCapeWidget`（基于 `skinview3d` 的 PCL 风格 3D 角色+披风展示、拖拽旋转、动作/披风控制与默认本地贴图）、`ActiveInstanceWidget`、`OnboardingWidget`（US-007 4 步闭环）、`CommunityStatusWidget`（预置服务器快复制 + 运行态） | `package.json`、`pnpm-lock.yaml`、`src/renderer/src/pages/HomePage.tsx`、`src/renderer/src/components/widgets/*`、`src/renderer/src/assets/skins/*` | 首页透出 `Florwyn` 壁纸，3D 角色与披风在浅/深双主题下流畅渲染，小组件可自定义显隐，未登录/无实例/已完成引导三种状态均有清晰闭环且无装饰噪音 |
| **P3 · 整合包与 MC 版本配置页** | 实现 `InstancesPage`（已安装实例左右分栏、新建 MC 版本多加载器向导、整合包导入与社团推荐包）；将既有 `InstanceCreateForm` 与 `InstanceJavaControls` 升级为暖色苹果风格并保持交互契约与 `.litemod` 入口 | `src/renderer/src/pages/InstancesPage.tsx`、`src/renderer/src/components/InstanceCreateForm.tsx`、`src/renderer/src/components/InstanceJavaControls.tsx` | 覆盖全部已有实例与多加载器业务能力；既有 `tests/renderer/InstanceCreateForm.test.ts` 与 `InstanceJavaControls.test.ts` 全部通过或同步补齐断言 |
| **P4 · 设置页与清理旧入口** | 实现 macOS 风格左右分栏 `SettingsPage`（外观与壁纸预览、游戏内存与全局 Java、下载源与 `authlib-injector` 组件、诊断导出与更新检查、关于页与社团外链）；确认全部业务功能已覆盖后移除或归档旧 `BusinessConsole.tsx` | `src/renderer/src/pages/SettingsPage.tsx`、`src/renderer/src/components/BusinessConsole.tsx`（移除） | 内存校验、下载源保存、Java 扫描/安装、认证组件检查/修复、诊断导出、更新检查与外链入口均可用 |
| **P5 · 真实皮肤与披风贴图链路** | 在 `src/core/auth/textures.ts` 实现 Yggdrasil profile textures 解析、域名白名单、PNG 魔数与大小校验及 `<dataRoot>/cache/skins/` 缓存；主进程注册 `auth:get-profile-textures` 并更新 `preload` 与 `dto.ts`；将真实 `skinDataUrl` / `capeDataUrl` 接入 `SkinCapeWidget` 与左侧 Dock 圆形头像 | `src/core/auth/textures.ts`、`src/shared/dto.ts`、`src/shared/ipc.ts`、`src/main/ipc/*`、`src/preload/*`、`src/renderer/src/components/widgets/SkinCapeWidget.tsx`、`src/renderer/src/components/layout/BottomDock.tsx` | 单元测试覆盖 textures 解析、非白名单域名/超大贴图拒绝、离线缓存回退；登录后首页 3D 小组件与左侧 Dock 头像展示真实社团皮肤与披风，失败时平滑回退默认皮肤 |
| **P6 · 验证、视觉审查与交接** | 补充渲染层组件测试（Dock 切页、账号浮层状态、设置表单校验、首页小组件）；在 `pnpm dev`（Electron）与标准桌面/窄窗尺寸（如 `1120×740` 与 `920×640`）下逐页截图检查对比度、对齐、毛玻璃层级与控制台零报错；汇总交接记录 | `tests/renderer/*`、可选 `src/renderer/src/dev/previewMock.ts` | `pnpm check`、`pnpm test`、`pnpm build` 全绿；完成视觉自查清单；记录真实未验证项（如真服进服、跨平台打包） |

---

## 3. 验证方案与证据边界

依据 [验证说明](../../docs/development/verification.md) 分层执行，不将静态编译或浏览器 Mock 当作 Electron 实机或真实联调验收：

| 验证层次 | 命令 / 操作 | 证明范围 | 不证明的范围 |
| --- | --- | --- | --- |
| **静态检查** | `pnpm check`（含 `ai:check` + `lint` + `typecheck`）、`pnpm build` | ESLint 规则、TypeScript 类型、Tailwind/daisyUI 打包与 electron-vite 构建 | 运行时视觉效果、IPC 真实行为 |
| **渲染层单测** | `pnpm test`（Vitest + jsdom + Testing Library） | Hooks 契约、Dock 导航切换、登录/错误态、内存与实例表单校验、小组件状态渲染；若实施 P5，含皮肤贴图解析与安全边界测试 | 真实 CSS 渲染、毛玻璃视觉效果、WebGL 3D 帧率 |
| **桌面交互与视觉审查** | `pnpm dev` 启动 Electron 窗口（及可选仅 DEV 浏览器预览 Mock）；分别在默认尺寸与最小尺寸检查 3 个页面、浅/深双主题、全部 Popover/Modal、键盘焦点与控制台 | 布局无溢出/无裁切、暖色对比度达标、壁纸与毛玻璃层次、真实 IPC 对话框与凭据流 | Windows/Linux 实机、真实社团账号进服、发布签名 |
| **设计质量审计** | 按 `gemini-frontend-design` 检查表逐项核对：无装饰性徽章与眉标、正文 3 档字号且首屏 ≥ 13px、无嵌套卡片笼、无 `transition-all`、支持 `prefers-reduced-motion` | 视觉一致性与克制细节 | 业务后端可用性 |

---

## 4. 已确认决策与剩余待办事项

### 4.1 已确认决策

| # | 决策项 | 确认结论 |
| --- | --- | --- |
| 1 | 皮肤与披风 3D 展示及贴图链路 | 允许引入 `skinview3d`（MIT），并在主进程补充只读 `auth:get-profile-textures` IPC 缓存拉取社团真实皮肤与披风 |
| 2 | 窗口尺寸与顶栏形态 | 默认窗口调整为 `1120×740`（最小 `920×640`）；macOS 启用 `titleBarStyle: 'hiddenInset'` 让壁纸直通顶栏，Windows/Linux 保持系统原生标题栏 |
| 3 | 主题范围 | 首版同步支持「暖色浅色（`xauat-warm-light` + `Florwyn-light.jpg`）」与「暖色深色（`xauat-warm-dark` + `Florwyn-dark.jpg`）」（含跟随系统） |

### 4.2 后续待办与发布前约束

| # | 事项 | 影响范围 | 处理方式 |
| --- | --- | --- | --- |
| 1 | **临时默认壁纸 `Florwyn` 的版权处置** | 公开打包发布（`US-006` / `FR-48`） | 开发期先从 `XAUATMCL` 复制 `Florwyn-light/dark.jpg` 至 `src/renderer/src/assets/wallpapers/`；公开分发前必须核实素材授权或替换为社团自有壁纸 |
| 2 | **旧验证入口 `BusinessConsole.tsx` 处置** | P4 收尾与代码整洁度 | 计划在 P4 完成全部能力迁移与测试验证后直接移除，避免双份维护 |
| 3 | **新增依赖许可登记** | `US-006` / `FR-48` | P2 安装 `skinview3d` 时核对版本、干净环境安装与 MIT 许可，并记录入第三方声明清单 |

---

## 5. 交接与协作约定

- 本阶段仅交付定稿后的 `changes/launcher-ui-layer/design.md` 与 `plan.md`，**未修改任何业务代码、依赖或 PRD 勾选状态**。
- 待您下达实施指令后，再按 `xauatmc-develop` 与 `xauatmc-verify` 流程自 P0 → P6 分阶段落地，并在同目录补充 `task.md` 记录实际改动、命令证据与未验证项。
- 不在未授权情况下执行 Git 提交、推送、创建 PR 或发布操作。
