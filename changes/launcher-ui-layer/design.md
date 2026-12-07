# 启动器 UI 层 · Design

状态：已定稿设计方案（2026-12-07；核心视觉、皮肤 3D 方案、窗口规格与双主题范围均已确认，当前仅交付方案文档，等待实施指令）。需求依据为 [PRD](../../docs/PRD.zh-Hans.md)，业务层契约见 [启动器业务层 Design](../launcher-business-layer/design.md) 与 [多加载器与 authlib-injector Design](../multi-loader-authlib/design.md)。实施计划见 [Plan](plan.md)。

---

## 1. 目标、范围与需求映射

本方案为仙建世界客户端（Xianjian Client / `xauat_mcl`）构建正式产品级 UI 层，替代当前无样式的验证入口 `src/renderer/src/components/BusinessConsole.tsx`，在不破坏既有 `main / preload / core` 边界与 `src/renderer/src/features/` 业务 Hooks 的前提下，落地基于 **Tailwind CSS v4 + daisyUI v5 + Lucide + Morphicons** 的桌面界面。

### 1.1 已确认需求（用户明确指定）

| # | 要求 | 对应落地 |
| --- | --- | --- |
| 1 | 架构为「上层页面 + 下层 Dock 栏」；下层中间为菜单栏（圆角矩形 IconButton），左边为用户登录/切换（圆形 Icon 按钮），右边为游戏启动（圆形 Icon 按钮） | 第 3 章空间架构与 Dock 规范 |
| 2 | 苹果风格，色系参考 `logo.jpeg` 的主题色与暖色系 | 第 2 章视觉方向、色彩 Token 与毛玻璃材质 |
| 3 | 三个主页面：首页（支持各类小组件，含参考 PCL 的用户皮肤与披风展示小组件）、整合包与 MC 版本配置页、设置页 | 第 4 章三页信息架构与交互设计 |
| 4 | 壁纸暂时使用参考项目 `XAUATMCL` 的默认壁纸 | 第 2.4 节壁纸层（`Florwyn-light.jpg` / `Florwyn-dark.jpg`） |
| 5 | 首页皮肤与披风小组件允许引入 `skinview3d` 并通过主进程 IPC 缓存拉取真实皮肤与披风 | 第 4.1 节与第 5.3 节 |
| 6 | 窗口默认尺寸调整为 `1120×740`（最小 `920×640`），macOS 启用 `titleBarStyle: 'hiddenInset'` 让壁纸直通顶栏 | 第 3.1 节窗口与跨平台顶栏适配 |
| 7 | 首版同步支持暖色浅色 + 暖色深色（及跟随系统） | 第 2.2 节双主题 OKLCH 定义与第 4.3 节外观设置 |

### 1.2 关联 PRD 编号与现有能力边界

- **覆盖的既有 PRD 需求**：`US-001`（品牌与版本）、`US-002`（社团账号登录与认证组件状态）、`US-003`（启动器更新）、`US-004`（下载源切换）、`US-005`（简体中文清晰文案）、`US-007`（首启入服清单）、`US-009`（关于页外链）、`US-010`（帮助重开引导；公告暂为占位扩展位）、`US-012` / `US-013` / `US-014` / `US-015`（本地导入、固定包安装、任务进度、启动与诊断导出）、`US-031`（多加载器实例创建、实例级 Java 管理、`.litemod` 导入）；对应 `FR-1`～`FR-7`、`FR-10`～`FR-25`、`FR-48`～`FR-50`。
- **尚未由后端/服务端提供的能力（保持诚实边界，不伪造数据）**：
  - **玩家皮肤与披风贴图**：当前 `SessionSummary`（`src/shared/dto.ts`）仅返回角色 `id` 与 `name`，未拉取 Yggdrasil `/sessionserver/session/minecraft/profile/{uuid}` 贴图，且 `src/renderer/index.html` 的 CSP 限制 `img-src 'self' data:`。本方案已确认纳入 `skinview3d` 与主进程受控只读 IPC `auth:get-profile-textures`（带本地缓存与安全校验，返回 `data:image/png;base64,...`），详见第 4.1 节与第 5.3 节。
  - **S2 云整合包目录 / S3 社群接口 / 远端公告**：后端接口尚未就绪，仅保留清晰的 UI 扩展位与诚实状态提示，不捏造假列表或假在线人数。

---

## 2. 视觉方向与设计系统

### 2.1 视觉定位：温润器物感 Apple 桌面美学（Warm Apple Craft）

融合三方优势，形成统一而非拼凑的界面气质：

- **Apple macOS / visionOS 空间与材质**：全出血壁纸直达视口顶边（`y = 0`）、分层半透明磨砂玻璃（Vibrancy / 轻量 Liquid Glass 高光描边）、克制的系统字体层级、物理阻尼微动效、底置悬浮 Dock 视觉重心。
- **XAUATMCL（SJMCL）的桌面布局经验**：首页让壁纸自由呼吸而非被厚重不透明窗口盖死；次级页面采用统一的高通透背板承托复杂配置；借鉴其 `head-navbar-v2` 的滑块指示器与 `liquid-glass` 的高光描边思路（但不直接搬运 Chakra UI 或 Tauri 逻辑）。
- **PCL2 的信息效率与亲和力**：首页左侧视觉焦点展示玩家角色皮肤与披风、版本/整合包配置采用直观的「列表 + 详情配置」分区、操作反馈即时明确。

### 2.2 色彩系统（严格取样自 `logo.jpeg`）

对仓库根目录 `logo.jpeg` 像素聚类采样得到以下品牌原色，并映射为暖色系主轴 + 钻石青点缀：

| 角色 | 来源（`logo.jpeg` 实测色） | 浅色模式（默认） | 深色模式（可选） | 用途 |
| --- | --- | --- | --- | --- |
| 暖羊皮纸底色 | 内部方块底色 `#F2E4C8` | `#FAF5EB`（`base-100`） | `#231C16`（`base-100`） | 浅暖玻璃底、输入区 |
| 暖亚麻次表面 | 顶部外框 `#E7DCD2` | `#F1E8DA`（`base-200`） | `#2D241C`（`base-200`） | 分组区块、控件底色 |
| 暖石分割/边框 | 阴影过渡 `#DCCFBE` | `#E4D7C5`（`base-300`） | `#3B2F25`（`base-300`） | `1px` 分割线、悬停底 |
| 主文字（深焙褐） | 镐柄深木 `#3B210E` | `#2B1D13`（`base-content`） | `#F5ECE0`（`base-content`） | 标题与正文（对比度 > 9:1） |
| 次文字（暖陶褐） | 镐柄中木过渡 | `#6B5644` | `#B8A694` | 说明、副标题（对比度 ≥ 4.8:1） |
| **主题暖色（橡木琥珀）** | 底部横幅 `#886840` + 镐柄暖木 `#B47B3E` | `#9A6B3B`（`primary`） / 悬停 `#83582E` | `#D19B5B`（`primary`） | 主 CTA、Dock 激活指示、聚焦态 |
| **克制点缀色（钻石湖青）** | 钻石镐刃 `#70C8E0` + 轮廓 `#183840` | `#1E6F88`（`accent`）/ 亮光 `#5CC4E0` | `#64CBE6`（`accent`） | 仅用于游戏运行中态、下载进度高光与钻石细节呼应 |
| 语义状态色 | 暖调化协调 | 成功 `#2F7D57` / 警示 `#C27D1A` / 错误 `#C44536` | 成功 `#58B888` / 警示 `#E3A742` / 错误 `#E56B5B` | 仅用于真实业务状态（可启动、告警、失败） |

**daisyUI v5 自定义主题落地方式**（在 `src/renderer/src/assets/main.css` 中声明）：

```css
@import "tailwindcss";
@plugin "daisyui";

@plugin "daisyui/theme" {
  name: "xauat-warm-light";
  default: true;
  prefersdark: false;
  color-scheme: light;
  --color-base-100: oklch(97.2% 0.014 78);
  --color-base-200: oklch(93.4% 0.020 75);
  --color-base-300: oklch(88.2% 0.024 72);
  --color-base-content: oklch(24.5% 0.032 52);
  --color-primary: oklch(54.0% 0.095 66);
  --color-primary-content: oklch(98.5% 0.008 82);
  --color-secondary: oklch(44.0% 0.068 62);
  --color-secondary-content: oklch(97.5% 0.010 80);
  --color-accent: oklch(52.5% 0.095 215);
  --color-accent-content: oklch(98.5% 0.006 215);
  --color-neutral: oklch(30.5% 0.035 55);
  --color-neutral-content: oklch(95.5% 0.014 78);
  --color-info: oklch(58.0% 0.105 220);
  --color-info-content: oklch(98.5% 0.006 220);
  --color-success: oklch(53.0% 0.110 155);
  --color-success-content: oklch(98.5% 0.008 155);
  --color-warning: oklch(68.0% 0.145 76);
  --color-warning-content: oklch(25.0% 0.045 58);
  --color-error: oklch(54.5% 0.165 26);
  --color-error-content: oklch(98.5% 0.008 26);
  --radius-selector: 0.875rem;
  --radius-field: 0.75rem;
  --radius-box: 1.5rem;
  --border: 1px;
  --depth: 1;
  --noise: 0;
}
@plugin "daisyui/theme" {
  name: "xauat-warm-dark";
  default: false;
  prefersdark: true;
  color-scheme: dark;
  --color-base-100: oklch(23.5% 0.018 58);
  --color-base-200: oklch(27.5% 0.020 56);
  --color-base-300: oklch(33.0% 0.024 54);
  --color-base-content: oklch(93.8% 0.016 78);
  --color-primary: oklch(72.5% 0.112 72);
  --color-primary-content: oklch(21.0% 0.028 52);
  --color-secondary: oklch(61.0% 0.078 64);
  --color-secondary-content: oklch(97.0% 0.010 80);
  --color-accent: oklch(76.0% 0.105 212);
  --color-accent-content: oklch(21.5% 0.032 215);
  --color-neutral: oklch(34.0% 0.022 56);
  --color-neutral-content: oklch(93.0% 0.014 78);
  --color-info: oklch(74.0% 0.105 220);
  --color-info-content: oklch(20.0% 0.030 220);
  --color-success: oklch(72.0% 0.120 155);
  --color-success-content: oklch(20.0% 0.035 155);
  --color-warning: oklch(78.5% 0.135 78);
  --color-warning-content: oklch(22.0% 0.040 58);
  --color-error: oklch(68.5% 0.165 26);
  --color-error-content: oklch(20.0% 0.045 24);
  --radius-selector: 0.875rem;
  --radius-field: 0.75rem;
  --radius-box: 1.5rem;
  --border: 1px;
  --depth: 1;
  --noise: 0;
}
```

深浅双主题均在首版落地：浅色模式默认加载 `xauat-warm-light` + `Florwyn-light.jpg`，深色模式加载 `xauat-warm-dark` + `Florwyn-dark.jpg`，同时支持「跟随系统」（监听 `window.matchMedia('(prefers-color-scheme: dark)')` 实时切换）。

### 2.3 毛玻璃层级与克制装饰规范

为了兼顾苹果通透感与界面清爽度，**严禁嵌套多层带边框卡片（Card-in-Card）**：

| 层级 | CSS 语义类 | 材质规格（浅色 / 深色） | 适用范围 |
| --- | --- | --- | --- |
| **L0 壁纸层** | `.stage-wallpaper` | 全屏 `object-cover` + 轻微暖色暗角遮罩（浅色 `rgba(42,28,16,0.08)`，深色 `rgba(18,13,9,0.34)`） | 全局背景，直达 `y = 0` |
| **L1 玻璃舞台** | `.glass-stage` | `bg-[#FBF6EC]/78` / `bg-[#211A14]/76`，`backdrop-blur-2xl backdrop-saturate-150`，顶部 `1px` 暖白高光边 `rgba(255,250,242,0.72)`，圆角 `26px`，柔和多层投影 | 版本与整合包页、设置页的主画布（内部仅用留白、`1px` 分割线与低透明度底块分区） |
| **L1b 首页小组件** | `.glass-widget` | `bg-[#FCF8F0]/72` / `bg-[#261E18]/70`，`backdrop-blur-xl backdrop-saturate-150`，圆角 `24px`，轻微高光描边 | 首页各独立小组件，让 `Florwyn` 壁纸在间隙中自然透出 |
| **L2 底部 Dock** | `.glass-dock` / `.glass-orb` | `bg-[#FFFBF4]/76` / `bg-[#2A221B]/76`，`backdrop-blur-2xl backdrop-saturate-160`，圆角 `22px`（胶囊）/ `9999px`（左右圆形按钮），双层内高光与悬浮投影 | 底部菜单胶囊、左侧用户按钮、右侧启动按钮 |
| **L3 浮层与弹窗** | `.glass-popover` | `bg-[#FDF9F2]/92` / `bg-[#2A221B]/92`，`backdrop-blur-2xl`，圆角 `20px`，更强可读性 | 账号切换 Popover、实例快切 Popover、任务抽屉、游戏日志弹窗、登录弹窗 |

无障碍降级：通过 `@media (prefers-reduced-transparency: reduce)` 自动将毛玻璃回退为不透明暖白 `#FAF5EB` / 暖深褐 `#241D17`。

### 2.4 临时默认壁纸方案

- **素材来源**：复用相邻参考项目 `XAUATMCL/public/images/backgrounds/Florwyn-light.jpg`（浅色默认）与 `Florwyn-dark.jpg`（深色配套）。
- **接入路径**：实施阶段复制到 `src/renderer/src/assets/wallpapers/`，经 Vite 静态资源导入打包，确保离线和打包后稳定加载、不跨仓库硬编码机器路径。
- **许可与替换提醒（关联 `US-006` / `FR-48`）**：`Florwyn-*.jpg` 属于参考项目 SJMCL/XAUATMCL 资产，明确标记为**开发阶段临时默认壁纸**；正式公开分发前需核实素材许可归属或替换为仙建世界社团自制主城摄影/渲染壁纸。

### 2.5 排版与文案纪律

- **单一系统无衬线字体栈**：`"-apple-system", "BlinkMacSystemFont", "SF Pro Display", "SF Pro Text", "PingFang SC", "Segoe UI Variable", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif`。不额外引入外链字体；所有版本号、百分比、内存大小统一开启 `font-variant-numeric: tabular-nums`（仅游戏实时日志 `<pre>` 使用等宽字体）。
- **严格 3 档正文字号**（页首 `<h1>` 单独豁免）：
  - 页面主标题 `<h1>`：`22px`（`1.375rem`，`font-semibold`，字距 `-0.02em`）
  - 区块标题 `<h2>`：`16px`（`1rem`，`font-semibold`）
  - 正文与控件文字：`14px`（`0.875rem`，`font-normal` / `font-medium`）
  - 辅助说明文字：`13px`（`0.8125rem`），**首屏不使用 `< 13px` 极小字号**
- **克制界面噪音**：
  - 区块直接以 `<h1>`/`<h2>` 开篇，不堆砌英文大写眉标（Eyebrow）、`01/02` 装饰序号或假 `"LIVE"` 红点。
  - 非交互元数据（如 `MC 26.2 · Fabric 0.19.5 · 21 个模组`）使用纯排版层级表达，不给每条信息套装饰性胶囊徽章（Chip/Badge）；圆角边框仅保留给真实可交互控件与明确语义状态。
  - 同一内容区最多保留一个主按钮（Primary CTA）；模式/下载源/Java 策略等选项一律采用苹果风格分段控件（Segmented Control）或 `<select>`，不出现“按钮墙”。

### 2.6 图标与动效体系（Lucide + Morphicons）

经核对 `node_modules/lucide`（v1.88.0）与 `node_modules/morphicons`（v2.0.2）实际导出：

- `lucide` 导出的是纯数据 `IconNode`（`[tag, attrs][]`），而非 `lucide-react` 组件；
- `morphicons/react` 导出的 `<MorphIcon icon={IconNode} size={...} strokeWidth={1.85} reducedMotion="user" />` 可**直接消费 `lucide` 的 `IconNode`** 并通过弹簧物理平滑形变路径。

**统一图标层封装建议**（`src/renderer/src/components/ui/AppIcon.tsx`）：

- **形变交互图标（`<MorphIcon />`）**：用于带状态切换的高频视觉触点，全部开启 `reducedMotion="user"`：
  - 右侧游戏启动圆钮：`Play`（就绪）↔ `LoaderCircle`（启动中）↔ `Gamepad2`（运行中）↔ `RotateCcw`（异常重试）↔ `Download`（待安装实例）
  - 左侧用户圆钮（未登录/切换态）：`UserRound` ↔ `UserCheck` / `ChevronUp`
  - 服务器地址一键复制：`Copy` ↔ `Check`
  - 主题切换：`Sun` ↔ `Moon`
  - 登录密码显隐：`Eye` ↔ `EyeOff`
  - 任务状态控制：`X`（取消）↔ `RotateCw`（重试）↔ `Check`（完成）
- **静态图标（轻量 `<StaticLucideIcon />`）**：直接将 `lucide` 的 `IconNode` 渲染为标准 `<svg>`，避免纯静态图标承担动画调度开销；保持全站统一 `strokeWidth={1.85}` 与按需具名导入（Tree-shaking）。
- **CSS 过渡规范**：所有过渡显式列出属性（如 `transition-[transform,opacity,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]`），**禁止使用 `transition-all`**，并遵循 `@media (prefers-reduced-motion: reduce)`。

---

## 3. 空间布局与底部 Dock 架构

### 3.1 整体两层框架

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ [顶部轻量化状态带 · 仅在需要时出现]   品牌轻标识(左)     进行中任务胶囊(右)   │
│                                                                              │
│                                                                              │
│                       上层页面舞台 (Upper Page Stage)                         │
│        flex-1 min-h-0 px-6 pt-4 pb-3（不遮挡底部 Dock，内部按需滚动）         │
│                                                                              │
│                                                                              │
├──────────────────────────────────────────────────────────────────────────────┤
│                     下层悬浮 Dock 区 (Bottom Dock Bar)                        │
│                                                                              │
│       ╭───╮           ╭──────────────────────────────────╮           ╭───╮   │
│       │ ◯ │           │  ┌──────┐ ┌───────────┐ ┌──────┐ │           │ ▶ │   │
│       ╰───╯           │  │ 首页 │ │版本与整合包│ │ 设置 │ │           ╰───╯   │
│    用户登录/切换       │  └──────┘ └───────────┘ └──────┘ │          游戏启动  │
│   圆形 IconButton     ╰──────────────────────────────────╯       圆形 IconButton│
└──────────────────────────────────────────────────────────────────────────────┘
```

- **窗口规格与跨平台顶栏适配（已确认）**：
  - 将 `src/main/index.ts` 中 `BrowserWindow` 调整为默认 `width: 1120, height: 740`，最小约束 `minWidth: 920, minHeight: 640`，保证在 `920×640` 下仍完整展示上层页面与底部 Dock 且无横向滚动条。
  - **macOS**：启用 `titleBarStyle: 'hiddenInset'`（可选配 `trafficLightPosition: { x: 16, y: 14 }`），让全出血 `Florwyn` 壁纸直达窗口顶边；前端顶部预留 `36px` 轻量化状态带并标记 `-webkit-app-region: drag`（左侧避让 `76px` 红绿灯安全区，内部交互按钮如任务胶囊显式设为 `-webkit-app-region: no-drag`）。
  - **Windows / Linux**：首版保持系统原生标题栏（避免引入额外自定义最小化/最大化/关闭 IPC 与高 DPI 边框兼容风险），顶部状态带按平台省略红绿灯左边距，呈现统一的轻品牌标识与进行中任务胶囊。
- **底部 Dock 居中对齐与视觉平衡**：
  - 三个元素横向排列居中或等距锚定在视口底边上方 `18px` 处（`gap-4`），形成经典的「左圆 · 中胶囊 · 右圆」三段式苹果悬浮控制台，既保证视觉对称，又让高频核心动作（账号、切页、启动）始终处于光标最短路径内。

### 3.2 下层 Dock 三组件详细规范

#### (1) 左侧：用户登录 / 切换 圆形 IconButton（`56px × 56px`，`rounded-full`）

- **视觉形态**：`.glass-orb` 磨砂玻璃圆形按钮，带微弱暖白内高光与悬停轻抬（`-translate-y-0.5`）。
- **状态映射**：
  - **未登录**：居中显示 `UserRound` 图标（暖陶褐），悬停提示「登录仙建世界账号」。
  - **已登录且有选中角色**：显示角色 2D 像素头像（`image-rendering: pixelated`，裁切自皮肤面部；贴图尚未加载时回退为角色名首字母暖琥珀徽标），悬停提示当前角色名。
  - **需操作态**（会话失效或 `PROFILE_REQUIRED` 多角色未选择）：外圈呈现暖琥珀/警示呼吸环，提示点击处理。
- **点击交互（向上弹出 Apple 风格 Account Popover / Modal）**：
  - **未登录时**：弹出简洁登录面板（预置 `skin.xauatcraft.com` 说明、账号/邮箱 + 密码输入、密码显隐 `MorphIcon`、提交登录；底部提供「前往皮肤站注册」外链按钮 `app.openLink('skinSite')`）。登录错误按 `BusinessError` 给出具体中文引导（密码错误、网络失败、无角色、多角色）。
  - **已登录时**：弹出账号切换浮层，展示当前账号、凭据保存方式（系统安全存储 / 仅本次会话）、角色列表一键切换（`auth.selectProfile`）、「刷新/恢复会话」（`auth.restore`）、「打开皮肤站」与「退出登录」（`auth.logout`）。

#### (2) 中间：主菜单栏（`rounded-[22px]` 玻璃胶囊 + 圆角矩形 IconButton）

- **结构**：`.glass-dock` 磨砂胶囊容器（`p-1.5`、`h-[56px]`），内部排列 **3 个圆角矩形 IconButton**（`rounded-[14px]`、`h-[44px]`、`px-4`，图标 `18px` + 中文标签 `14px`；在窄窗 `< 980px` 时可自动收缩为紧凑间距）：
  1. **首页**：`House` 图标 +「首页」
  2. **版本与整合包**：`Layers` 图标 +「版本与整合包」
  3. **设置**：`Settings` 图标 +「设置」
- **苹果风格滑动指示器**：使用 `ResizeObserver` 跟踪当前激活按钮的 `offsetLeft` 与 `width`，驱动底层的暖琥珀半透明圆角矩形滑块（`rounded-[14px]`）通过 `transform: translateX(...)` 平滑过渡；切换页面同时维持各页状态（由顶层共享上下文持有 IPC 数据，避免切页重复请求）。
- **键盘导航**：支持 `role="tablist"` / `role="tab"`、`aria-selected`、左右方向键与 `Cmd/Ctrl + 1/2/3` 快捷键切换页面。

#### (3) 右侧：游戏启动 圆形 IconButton（`56px × 56px`，`rounded-full`）

- **视觉形态**：视觉重心最强的圆形操作钮——正常就绪态采用 `logo.jpeg` 橡木暖琥珀渐变（`from-[#B47B3E] to-[#865A30]`）搭配顶边高光与柔和暖色投光；游戏运行中切换为钻石湖青高光环（`#5CC4E0`）呼应品牌钻石镐。
- **点击与状态行为**：
  - **有可启动实例且已登录**：直接调用 `window.api.instances.launch(selectedInstanceId)`，图标通过 `MorphIcon` 从 `Play` 形变为 `LoaderCircle`。
  - **未登录或无实例**：点击后不报错死胡同，而是智能引导——无实例时跳转「版本与整合包」页并高亮安装入口；未登录时直接打开左侧登录浮层。
  - **游戏运行中 / 异常退出**：图标形变为 `Gamepad2` / `RotateCcw`，点击弹出**游戏运行状态与实时日志浮层**（展示 `GameRunSummary`、退出码、脱敏日志 `lastOutput` 与一键导出诊断）。
- **实例快切微交互（学习 XAUATMCL `HomeButtonGroup`）**：
  - 在右侧启动圆钮正上方或悬停 Tooltip 中显示当前目标实例名称（如 `仙建世界 8.1.0`）；鼠标悬停或点击启动钮旁极简快切角标（或右键启动钮）可弹出向上悬浮的「快速切换实例」清单，点击即更新 `settings.lastInstanceId` 并记住选择。

### 3.3 全局后台任务胶囊（跨页面可见，对应 `US-014`）

- 当 `useTaskFeed()` 存在 `queued` / `running` 任务（整合包安装、多加载器创建、受管 Java 下载）或近期 `failed` 任务时，在顶部状态带右侧浮现一枚轻巧的**任务进度胶囊**（显示当前阶段中文名 + `tabular-nums` 百分比或脉冲进度条，未知总量时不伪造百分比）。
- 点击展开**任务队列浮层**，支持查看阶段详情、下载来源（官方/镜像/缓存）、取消（`tasks.cancel`）与重试（`tasks.retry`）；切页或重载后自动通过 `revision` 去重恢复状态。

---

## 4. 三大核心页面详细设计

### 4.1 页面一：首页（Home — 壁纸舞台 + 可组合小组件网格）

首页**不覆盖整屏不透明底板**，直接在 `Florwyn` 壁纸之上布局通透的苹果风格小组件网格，确保首屏即见核心信息与角色形象（对齐 `gemini-frontend-design` 的“工具类应用直入活内容”原则）。

```text
┌──────────────────────────────┬────────────────────────────────────────┐
│                              │  [小组件 2：当前实例与快速就绪卡]       │
│  [小组件 1：玩家皮肤与披风]   │  仙建世界 8.1.0 · MC 26.2 · Fabric      │
│  （参考 PCL 首页左侧角色舞台） │  状态：可启动 · Java 25 已就绪  [配置]  │
│                              ├────────────────────────────────────────┤
│       ┌──────────────┐       │  [小组件 3：首启入服清单 (US-007)]     │
│       │  3D 角色模型  │       │  ✓ Java 环境   ✓ 注册皮肤站            │
│       │  + 披风展示   │       │  ○ 登录账号    ○ 安装社团整合包        │
│       │ (可拖拽旋转)  │       │  (全部完成后可自动折叠为精简状态)       │
│       └──────────────┘       ├────────────────────────────────────────┤
│                              │  [小组件 4：社团服务器与运行动态]       │
│   角色名 · 切换动作 / 披风    │  主服 play.xauatcraft.com     [复制]  │
│   [打开皮肤站管理皮肤]        │  小游戏服 minigame.xauatcraft [复制]  │
└──────────────────────────────┴────────────────────────────────────────┘
```

#### 小组件注册机制（Widget Registry）
- 通过前端 `HomeWidgetRegistry` 统一管理首页小组件（ID、标题、默认顺序、显隐开关、占用列宽），便于后续扩展新小组件（如 S2 云包更新提醒、S3 服务器在线状态、社团公告）而无需重写首页布局。
- 首页右上角提供极简「自定义小组件」浮层开关，允许玩家自由隐藏/恢复非核心小组件（偏好存 `localStorage`，不污染后端 `Settings` schema）。

#### 核心小组件 1：用户皮肤与披风小组件（参考 PCL，重点设计）
- **视觉构成**：占据左侧黄金列（约 `38%` 宽，高度自适应视口），采用 `.glass-widget` 暖色毛玻璃卡片，内部无多余边框，底部叠加柔和暖光舞台底座，让 3D 角色自然站立于壁纸前景。
- **交互能力（参考 PCL + XAUATMCL `skin-preview`）**：
  - 鼠标拖拽 360° 旋转角色（可清晰查看背部**披风 / Cape** 效果），松手后可缓慢复位或保持角度。
  - 底部一条极简苹果分段微控条：动作切换（站立 Idle / 行走 Walk / 挥手 Wave）、披风显示开关（有披风时高亮，无披风时置灰提示）、跳转到皮肤站修改皮肤/披风（`app.openLink('skinSite')`）。
  - 底部信息区：清晰展示当前角色名与账号状态；未登录时展示暖色调默认角色预览，并提供单按钮「登录查看你的皮肤」。
- **贴图获取与 3D 渲染实现（已确认）**：
  - **3D 渲染器**：引入 `skinview3d`（MIT 许可，与参考项目 `XAUATMCL` 一致），支持双层皮肤（外层帽子/夹克/袖口/裤腿）、Alex（`slim`）/Steve（`default`）模型自动识别、披风（Cape）展示以及 Idle / Walk / Wave 动画切换，并在 `prefers-reduced-motion: reduce` 下默认保持静态展示。
  - **分步落地与兜底**：首步先以本地打包默认皮肤贴图（`steve.png` / `alex.png`）完成小组件与 `skinview3d` 画布集成；紧接着在主进程接入真实 Blessing Skin 贴图拉取与本地缓存（契约见 5.3 节）。离线、未登录、网络超时或角色未设置皮肤时，自动平滑回退至默认本地皮肤，不阻塞首页渲染。

#### 核心小组件 2～4
- **当前实例快捷卡**：显示即将由右下角圆钮启动的实例（取 `settings.lastInstanceId`，若不存在则默认第一个 `playable` 实例）；无实例时直接提供「导入本地 `.mrpack`」主操作和「安装社团推荐包」入口（`featuredPack.url` 就绪时可用）。
- **首启入服清单（`US-007`）**：直接绑定 `useOnboarding()` 的 4 项真实状态（Java、皮肤站注册、账号登录、安装社团包），每项内嵌直达操作按钮（安装 Java / 打开皮肤站并确认 / 唤起登录浮层 / 跳转导入整合包）；4/4 完成后自动折叠，不长期占据首屏空间，且可从设置页重开。
- **社团快捷服务与运行动态**：展示预置服务器（`play.xauatcraft.com`、`minigame.xauatcraft.com`）一键复制地址（带 `Copy` → `Check` `MorphIcon` 反馈），并在有活跃游戏进程或最近异常退出时自动切换出运行状态条与「查看日志」入口；同时为未来公告 / 云整合包摘要预留静态占位接口（未接入前不展示假内容）。

---

### 4.2 页面二：整合包与 MC 版本配置页（Instances & Versions）

整页承载于一块统一的 `.glass-stage` 暖色毛玻璃主画布中，顶部通过清晰的苹果分段导航切换 3 个子视图，完整覆盖既有 `BusinessConsole` 中的实例列表、多加载器创建、实例 Java 管理、`.mrpack` 导入、社团固定包与 `.litemod` 导入。

#### 顶部栏（单行紧凑）
- 左侧：页面主标题 `版本与整合包`
- 中间/右侧：苹果风格 3 项分段控制器（`已安装实例` / `新建 MC 版本` / `整合包导入`）

#### 子视图 A：已安装实例（Master-Detail 左右分栏）
- **左栏（约 `34%` 宽，独立滚动）**：
  - 顶部搜索框（实例数 > 4 时便于筛选）。
  - 实例条目列表：加载器专属图标、实例名、次行纯文本元数据（`MC 26.2 · Fabric 0.19.5`）、右侧状态点（可启动 / 需修复）与「默认启动」标记。
  - 空状态：居中暖色空态插画 + 单主按钮引导至「整合包导入」或「新建 MC 版本」。
- **右栏（约 `66%` 宽，选中实例的配置工作台）**：
  - **实例头部**：实例名、`MC 版本 · 加载器 · Mod 数量 · 来源（本地包 / 社团包 / 手动创建）`、唯一主按钮「设为默认并启动」（或「启动该实例」，运行中态置灰并提示）。
  - **异常诊断条**（仅当 `!instance.playable` 时出现）：以暖警示底色明确展示 `instance.issue.message` 与可执行下一步。
  - **实例 Java 运行时配置**（重构并美化 `InstanceJavaControls`）：
    - 显示目标实例所需的 `runtimeJavaMajor`（如 `需要 Java 25`）与当前生效路径。
    - 分段切换：`自动匹配` / `受管运行时` / `手动路径`。
    - 操作行：「扫描兼容 Java」展开候选列表（直接以单选行选择兼容受管运行时或本地路径，标注架构与兼容性）、「一键安装匹配受管 Java」（接入 `instances.installJava` 并关联任务胶囊）。
  - **加载器与模组操作**：
    - 当 `instance.loader.type === 'liteloader'` 时展示「导入 `.litemod` 模组」操作块（调用 `window.api.instances.importLitemod`）。
    - 显示实例相对目录信息（只读展示，不暴露未授权任意文件写）。

#### 子视图 B：新建 MC 版本（多加载器向导，重构 `InstanceCreateForm`）
将原 `<details>` 裸表单重构为直观的 3 步垂直配置流（以 `1px` 暖分割线分隔，非多层套娃卡片）：
1. **选择 Minecraft 游戏版本**：进入该视图时自动触发一次 `catalogGames()`（保留手动刷新按钮），提供搜索过滤与「仅显示正式版」开关（daisyUI `toggle`）。
2. **选择加载器与版本**：5 个加载器（Fabric / Forge / NeoForge / Quilt / LiteLoader）以带图标的分段卡片呈现；切换游戏版本或加载器后自动查询 `catalogLoaders()`（使用竞态保护，沿用现有 `selection.current` 校验逻辑），并优先高亮推荐稳定版。
3. **实例名称与 Java 策略**：可选自定义实例名（默认按版本自动命名），Java 默认为「自动匹配」，可展开切换手动路径或受管运行时 ID。底部单一主按钮「创建并安装实例」，提交后自动切回或展开任务进度。

#### 子视图 C：整合包导入与社团包（Modpacks）
- **社团推荐整合包（Featured Pack）**：展示 `仙建世界 8.1.0` 信息；当 `featuredPack.url` 与 `sha256` 已配置时提供一键「下载并安装」主按钮（`instances.installFeatured`）；当尚未配置时诚实提示「远端下载地址尚未发布，请使用下方本地导入」，符合 `US-013`。
- **本地 `.mrpack` 导入区**：宽敞的苹果风格虚线磨砂点击区，展示支持的 Modrinth `.mrpack` 格式说明，点击调用系统文件选择器 `window.api.instances.importLocal()`。
- **云整合包目录（S2 预留）**：在底部以克制的折叠说明行注明云目录待 S2 服务端就绪后接入，不制造失效按钮。

---

### 4.3 页面三：设置页（Settings）

采用经典 **macOS 系统设置风格**：整页位于统一的 `.glass-stage` 暖色毛玻璃容器内，左侧为固定宽度的分组导航栏（`210px`），右侧为干净的单栏表单流，每组设置以轻量标题 + `1px` 分割线组织。

| 左侧分组 | 包含配置项与对应 IPC |
| --- | --- |
| **外观与界面** | 主题外观（暖色浅色 / 暖色深色 / 跟随系统，驱动 `data-theme` 与 `Florwyn-light/dark` 联动）；壁纸预览卡片（当前展示 XAUATMCL 默认壁纸，预留自定义壁纸开关位）；首页小组件显隐快捷管理；动效/透明降级状态提示 |
| **游戏与 Java** | JVM 最小/最大内存双滑块 + `tabular-nums` 精确输入（`256 ~ 65536 MB`，实时校验 `minMb ≤ maxMb` 后调用 `settings.update`）；全局默认 Java 策略（`自动` / `手动路径`、`java.scan` 候选列表、`java.install` 受管 Java 安装、`java.select`） |
| **下载与认证** | 下载源策略分段控件（`自动` / `官方源` / `BMCLAPI 镜像` → `settings.update`）；`authlib-injector` 认证组件卡片（状态、固定版本、已安装版本、来源、新版元数据提示与异常警告；支持刷新状态、`checkMetadata`、`repair`） |
| **诊断与更新** | 启动器更新卡片（`updates.check`、`updates.download`、`updates.openDownload`，清晰区分 `disabled` / `unavailable` / `up-to-date` / `available`）；导出脱敏诊断包（`diagnostics.export`）；重开新手引导（`US-010`） |
| **关于仙建世界** | `logo.jpeg` 圆角徽章、产品名「仙建世界客户端（Xianjian Client）」、应用版本 / 平台架构 / Electron 版本 / 数据目录（`useAppInfo()`）；社团外链列表（官网 / 皮肤站 / QQ 群 / 反馈 → `app.openLink`，未配置外链置灰标明）；第三方组件与临时壁纸许可说明（`US-006` / `FR-48`） |

---

## 5. 前端代码架构与状态边界

严格遵守 `AGENTS.md` 中的 `main / preload / renderer` 模块边界：渲染层不接触 Node API，不持有访问令牌或密码，全部业务能力复用既有 `src/renderer/src/features/` Hooks。

### 5.1 推荐目录规划（`src/renderer/src/`）

```text
src/renderer/src/
├── assets/
│   ├── main.css                    # Tailwind v4 + daisyUI v5 暖色主题 + 玻璃层工具类
│   ├── brand/logo.jpeg             # 品牌 Logo（从仓库根目录同步或静态导入）
│   ├── wallpapers/                 # 临时默认壁纸（Florwyn-light.jpg / Florwyn-dark.jpg）
│   └── skins/                      # 默认离线皮肤贴图（steve.png / alex.png）
├── contexts/
│   ├── LauncherDataContext.tsx     # 聚合现有 useAppInfo/useSettings/useSession/useInstances/useOnboarding/useAuthlibInjector/useTaskFeed/useGameRun，跨页共享状态与统一 refreshAll/action 错误反馈
│   └── UiPreferencesContext.tsx    # 主题模式（浅/深/跟随系统）、当前激活页、首页小组件显隐、全局弹层状态（账号浮层/任务抽屉/日志弹窗）
├── components/
│   ├── ui/
│   │   ├── AppIcon.tsx             # Lucide IconNode + Morphicons MorphIcon 统一封装
│   │   ├── SegmentedControl.tsx    # 苹果风格滑动分段控件（复用于 Dock、子页签、设置项）
│   │   ├── GlassSheet.tsx          # L1/L1b 暖色磨砂玻璃容器原语
│   │   └── ToastBanner.tsx         # 克制的操作反馈与错误提示条（不遮挡 Dock）
│   ├── layout/
│   │   ├── AppShell.tsx            # 全屏壁纸 + 顶部轻状态带 + 上层页面舞台 + 下层 Dock
│   │   ├── BottomDock.tsx          # 左圆用户钮 + 中间圆角矩形菜单栏 + 右圆游戏启动钮
│   │   ├── AccountPopover.tsx      # 左侧圆形按钮弹出的登录/角色切换/退出浮层
│   │   ├── InstanceQuickSwitch.tsx # 右侧启动按钮关联的实例快切浮层
│   │   ├── TaskCenterPopover.tsx   # 顶部任务胶囊展开的任务进度/取消/重试浮层
│   │   └── GameRunDialog.tsx       # 游戏运行状态与脱敏实时日志弹窗
│   ├── widgets/
│   │   ├── registry.ts             # 首页小组件注册表
│   │   ├── SkinCapeWidget.tsx      # PCL 风格皮肤与披风展示小组件
│   │   ├── ActiveInstanceWidget.tsx# 当前实例快捷卡
│   │   ├── OnboardingWidget.tsx    # 首启 4 步入服清单小组件
│   │   └── CommunityStatusWidget.tsx # 预置服务器快复制与运行状态小组件
│   ├── InstanceCreateForm.tsx      # 升级为新风格并保留核心行为测试兼容
│   └── InstanceJavaControls.tsx    # 升级为新风格并保留核心行为测试兼容
├── pages/
│   ├── HomePage.tsx                # 首页（小组件网格）
│   ├── InstancesPage.tsx           # 整合包与 MC 版本配置页（实例/新建/整合包）
│   └── SettingsPage.tsx            # 设置页（左侧分组 + 右侧配置流）
├── dev/
│   └── previewMock.ts              # 仅 DEV 模式、无 Electron `window.api` 时按需启用的最小浏览器预览替身（显式标注模拟数据）
├── features/                       # 保持既有业务 Hooks 不变
├── App.tsx                         # Provider + AppShell 入口
└── main.tsx
```

### 5.2 状态同步与关键交互细节

1. **当前选中实例解析规则**：优先取 `settings.lastInstanceId` 对应的有效实例；若为空或已失效，默认选中第一个 `playable` 实例（其次第一个实例）。在「首页实例卡」、「右下角启动圆钮快切」或「版本与整合包页」切换默认实例时，统一调用 `window.api.settings.update({ lastInstanceId })` 持久化。
2. **启动恢复会话**：延续原 `BusinessConsole` 启动逻辑，在 `LauncherDataContext` 初始化时调用一次 `restoreSessionOnce()`，成功后静默刷新 `session` 与 `onboarding`。
3. **无 Electron 环境下的浏览器预览边界**：按 `docs/development/workflow.md` 规定，正式开发预览优先使用 `pnpm dev`（Electron 真进程）；仅在纯 Vite 浏览器视觉验收且检测到 `window.api === undefined` 且 `import.meta.env.DEV` 时，可选启用 `previewMock.ts`，并在顶部状态带显示「预览模拟数据」提示，严禁带入生产构建，亦不替代 Electron 实机 IPC 验证。

### 5.3 新增只读 IPC：玩家皮肤与披风贴图（`auth:get-profile-textures`）

为支撑首页 `SkinCapeWidget` 与 Dock 左侧圆形头像，同时保持渲染层严格隔离（不放松 CSP `img-src 'self' data:`，不从渲染层直连外网），新增如下受控契约：

- **IPC 通道**：`auth:get-profile-textures`（`window.api.auth.getProfileTextures(profileId: string): Promise<IpcResult<ProfileTextures>>`）。
- **入参校验**：复用 `PROFILE_ID_PATTERN` 校验 `profileId`，并核验该角色属于当前活动会话中的已知角色（或允许查询当前会话角色列表中的任意角色以支持角色切换预览）。
- **返回 DTO（`src/shared/dto.ts`）**：

```ts
export interface ProfileTextures {
  profileId: string
  model: 'classic' | 'slim'
  skinDataUrl?: string   // data:image/png;base64,...
  capeDataUrl?: string   // data:image/png;base64,...
  fetchedAt: string
  fromCache: boolean
}
```

- **核心与安全约束（`src/core/auth/textures.ts` + 主进程编排）**：
  1. 向 `${PUBLIC_CONFIG.auth.endpoint}/sessionserver/session/minecraft/profile/${normalizedUuid}` 发起带超时（如 `10s`）的 GET 请求，解析 `properties` 中 `name === 'textures'` 的 Base64 JSON。
  2. 对解析出的 `SKIN.url` 与 `CAPE.url` 执行协议与域名白名单校验（仅允许 `https:` 且主机与社团皮肤站同源或 `skin.xauatcraft.com` 子域，拒绝内网地址与非预期协议）。
  3. 下载贴图时校验 `Content-Type`（或 PNG 魔数 `\x89PNG`）与单文件体积上限（如 `≤ 256 KB`），防止恶意大文件撑爆内存或磁盘。
  4. 缓存落盘至 `<dataRoot>/cache/skins/`（按内容摘要或 `profileId` + TTL 索引原子写入），网络不可用时回退已缓存贴图并标记 `fromCache: true`；贴图获取失败不触发账号登出，仅在 UI 层平滑回退默认皮肤。

---

## 6. 参考资料与复用边界

- `logo.jpeg`（本仓库根目录）：主色、暖色底板与钻石点缀色的唯一视觉基准。
- `XAUATMCL`（相邻参考仓库，非运行时依赖）：
  - `public/images/backgrounds/Florwyn-light.jpg` / `Florwyn-dark.jpg`：临时默认壁纸素材来源。
  - `src/layouts/main-layout.tsx`、`src/pages/launch.tsx`、`src/components/head-navbar-v2.tsx`、`src/components/home-button-group.tsx`、`src/styles/liquid-glass.module.css`：壁纸留白比例、滑动导航指示器与玻璃高光描边思路参考。
  - `src/components/skin-preview.tsx`：`skinview3d` 动作控制交互参考。
- PCL2（视觉与交互参考）：首页左侧皮肤/披风主舞台与版本管理信息组织方式。
- 已安装前端依赖（`package.json`）：`tailwindcss@^4.3.5`、`@tailwindcss/vite@^4.3.5`、`daisyui@^5.8.3`、`lucide@^1.88.0`、`morphicons@^2.0.2`。
- 拟新增前端依赖（已确认，P2/P5 实施时经 `pnpm` 锁定并记录至第三方许可清单）：`skinview3d`（MIT 许可，用于 3D 玩家皮肤与披风展示）。
