# 启动器 UI 层 · Task 实施与验证记录

状态：已完成 P0～P6 实施与静态/单测/浏览器预览审查（2026-12-07）。设计方案见 [Design](design.md)，实施计划见 [Plan](plan.md)。

---

## 1. 分阶段实施清单

- [x] **P0 · 样式与基础原语**
  - 清理旧模板静态资源（`base.css`、`electron.svg`、`wavy-lines.svg`）。
  - 在 `src/renderer/src/assets/main.css` 落地 Tailwind v4 + daisyUI v5 双主题（`xauat-warm-light` / `xauat-warm-dark`）、毛玻璃层级工具类（`.stage-wallpaper` / `.glass-stage` / `.glass-widget` / `.glass-dock` / `.glass-orb` / `.glass-popover`）、`prefers-reduced-transparency` 与 `prefers-reduced-motion` 降级。
  - 复制临时默认壁纸（`Florwyn-light.jpg` / `Florwyn-dark.jpg`）、品牌 Logo（`logo.jpeg`）及离线默认皮肤（`steve.png` / `alex.png`）至 `src/renderer/src/assets/`。
  - 实现 `AppIcon`（`lucide` + `morphicons/react`）、`SegmentedControl`、`GlassSheet`、`ToastBanner`。
  - 调整 `src/main/index.ts` 默认窗口尺寸为 `1120×740`（最小 `920×640`），macOS 启用 `titleBarStyle: 'hiddenInset'` 与 `trafficLightPosition: { x: 16, y: 14 }`；更新 `src/renderer/index.html` 标题与默认主题并保持原有 CSP 不变。

- [x] **P1 · 数据上下文与 Dock 外壳**
  - 实现 `UiPreferencesContext`（主题模式与系统监听、三页导航、子视图、小组件显隐、全局浮层与 `Cmd/Ctrl + 1/2/3` / `Esc` 快捷键）与 `LauncherDataContext`（聚合既有 `features/` Hooks、启动自动恢复会话、默认启动实例解析、任务完成自动刷新与统一 Toast 反馈）。
  - 实现 `AppShell`、`BottomDock`（左圆用户登录/切换钮、中间圆角矩形 3 页菜单栏与滑动指示器、右圆游戏启动钮与实例快切角标）、`AccountPopover`、`InstanceQuickSwitch`、`TaskCenterPopover`、`GameRunDialog`。

- [x] **P2 · 首页与小组件网格**
  - 安装锁定 `skinview3d@3.4.2`（MIT 许可）。
  - 实现 `HomePage`、`HomeWidgetRegistry`、`SkinCapeWidget`（3D 皮肤与披风展示、拖拽旋转、站立/行走/挥手动作切换、披风开关、WebGL 不可用优雅降级）、`ActiveInstanceWidget`、`OnboardingWidget`（US-007 4 步闭环）、`CommunityStatusWidget`（预置服务器地址一键复制与运行状态）。

- [x] **P3 · 整合包与 MC 版本配置页**
  - 实现 `InstancesPage`（已安装实例 Master-Detail 左右分栏、新建 MC 版本向导、整合包导入与社团推荐包）。
  - 将 `InstanceCreateForm` 与 `InstanceJavaControls` 升级为暖色苹果风格并保持原有交互契约与 `.litemod` 入口兼容。

- [x] **P4 · 设置页与清理旧入口**
  - 实现 macOS 风格左右分栏 `SettingsPage`（外观与界面、游戏与 Java、下载与认证、诊断与更新、关于仙建世界）。
  - 迁移全部业务能力后移除旧验证入口 `src/renderer/src/components/BusinessConsole.tsx`。

- [x] **P5 · 真实皮肤与披风贴图链路**
  - 新增 `src/core/auth/textures.ts`（Yggdrasil profile textures 解析、HTTPS 与皮肤站域名白名单校验、PNG 魔数与 256 KB 上限校验、`<dataRoot>/cache/skins/` 原子缓存与离线缓存回退）。
  - 更新 `src/shared/dto.ts`、`src/shared/ipc.ts`、`src/core/data/paths.ts`、`src/main/services/application.ts`、`src/main/ipc/register.ts`、`src/preload/index.ts` 注册受控只读 IPC `auth:get-profile-textures`（仅允许查询当前有效会话中的角色）。
  - 新增 `src/renderer/src/features/useProfileTextures.ts`，将真实皮肤/披风与 2D 裁切像素头像接入 `SkinCapeWidget` 与左侧 Dock 圆形按钮。

- [x] **P6 · 验证与视觉审查**
  - 新增 `tests/textures.test.ts`（5 个用例）与 `tests/renderer/LauncherUi.test.ts`（5 个用例），保留既有渲染层与后端测试兼容。
  - 新增仅 DEV 模式生效的 `src/renderer/src/dev/previewMock.ts`（在无 Electron `window.api` 时按需启用并显式标注「预览模拟数据」），完成 `1120×740` 与 `920×640` 双主题视觉与交互审查并修复顶部品牌标识浅色对比度、3D 副标题截断与暖色分割线细节。

---

## 2. 验证命令与结果记录

| 检查项 | 命令 | 结果 | 说明 |
| --- | --- | --- | --- |
| Skills 链接检查 | `pnpm ai:check` | 通过 | `Shared skills: 6. Both tool links point to .agents/skills.` |
| Lint 检查 | `pnpm lint` | 通过（0 errors） | 本次改动文件 0 error / 0 warning；存在 1 条既有未改动文件 `electron.vite.config.ts` 的 prettier warning |
| TypeScript 检查 | `pnpm typecheck` | 通过 | `tsconfig.node.json` 与 `tsconfig.web.json` 均 0 errors |
| 生产构建 | `pnpm build` | 通过 | `out/main/index.js`、`out/preload/index.js`、`out/renderer/*` 构建成功（含 Tailwind v4 + daisyUI 5.8.3 + `skinview3d`） |
| 核心与 UI 单测 | `pnpm test tests/textures.test.ts tests/renderer/ tests/ipc.test.ts tests/core-boundary.test.ts` | 通过（35/35） | `textures.test.ts` 5/5、`LauncherUi.test.ts` 5/5、`InstanceCreateForm.test.ts` 5/5、`InstanceJavaControls.test.ts` 1/1、`hooks.test.ts` 7/7、`ipc.test.ts` 9/9、`core-boundary.test.ts` 3/3 |
| 全量测试套件 | `pnpm test` | 478/479 通过 | 1 项既有基线失败：`tests/loader-runtime.test.ts > waits for termination confirmation when the abort fires during spawn`（改动前基线即复现，与本次 UI/贴图改动无关） |
| DEV 浏览器视觉审查 | `electron-vite dev --rendererOnly` + 浏览器 `1120×740` / `920×640` | 通过（使用 DEV Mock） | 验证三页布局、浅/深双主题、3D 皮肤画布、Account Popover、无横向溢出、控制台 0 报错 |

---

## 3. 未执行与待后续实机验证项

- **Electron 实机窗口与原生系统对话框**：未在本自动化会话中执行人工桌面实机点击验收（含 macOS `hiddenInset` 红绿灯拖拽实感、真实 `.mrpack` / `.litemod` / 诊断导出系统文件框）。
- **真实社团账号联调与进服**：未连接线上 `skin.xauatcraft.com` 进行真实账号登录、皮肤/披风贴图实网拉取及启动游戏进入 `play.xauatcraft.com`。
- **Windows / Linux 跨平台实机与打包验证**：未执行 `build:win` / `build:mac` / `build:linux` 安装包验收。
- **发布前素材处置**：临时默认壁纸 `Florwyn-light.jpg` / `Florwyn-dark.jpg` 须在正式公开分发前核实授权或替换为社团自有壁纸。
