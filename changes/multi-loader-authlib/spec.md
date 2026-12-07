# 多加载器与 authlib-injector · Spec

状态：本机主链路实施完成（2026-12-07）；五类加载器、实例 Java、authlib-injector、IPC/UI、迁移与测试已落地，真实账号进服、Windows/Linux 与跨平台实机验收未完成。证据见 [Task](task.md)；接口、目录与实施顺序仍为设计建议，产品验收项未全部勾选。

阅读顺序：[Spec](spec.md) → [Design](design.md) → [Plan](plan.md) → [Task](task.md)。需求依据为 [PRD](../../docs/PRD.zh-Hans.md)。

## 目标与需求追踪

保留现有 Fabric 社团包链路，增加 Forge、NeoForge、Quilt、LiteLoader 实例，并由启动器管理第三方认证所需的 authlib-injector。

| 范围                     | PRD 对应                              |
| ------------------------ | ------------------------------------- |
| 第三方认证与组件管理     | US-002；FR-3                          |
| 下载来源与失败诊断       | US-004、US-015；FR-7、FR-16～19       |
| 按实例选择 Java          | US-007、US-031；FR-50                 |
| 多加载器导入、安装与启动 | US-012～015、US-031；FR-16～25、FR-50 |

分组编号沿用 PRD，不推导未定义的单个编号含义。具体任务及验收证据记录在 [Task](task.md)。

## 1. 当前事实与实施边界

现有代码已包含独立核心、主进程应用服务、preload API 和 React 业务验证入口；具体能力仍以测试和实机验收为准。

| 位置                               | 当前限制                                   | 改造方向                           |
| ---------------------------------- | ------------------------------------------ | ---------------------------------- |
| `src/shared/dto.ts`                | 实例加载器固定为 Fabric                    | 扩展类型并记录实际安装结果         |
| `src/core/pack/mrpack.ts`          | 必须声明 `fabric-loader`                   | 按规范识别各加载器                 |
| `src/core/game/provision.ts`       | 原版资源与 Fabric 准备耦合                 | 提取原版准备并引入加载器适配器     |
| `src/core/launch/service.ts`       | 根据 Fabric 命名规则拼版本 ID              | 使用实例保存的实际版本 ID          |
| `src/main/services/application.ts` | Java 扫描、安装按社团配置统一选择主版本    | 根据实例及安装处理器要求选择 Java  |
| `src/shared/config.ts`             | authlib-injector 的版本、URL、SHA-256 为空 | 先配置固定可信版本，再增加版本管理 |
| `src/core/pack/mrpack.ts`          | Mod 检查主要针对 Fabric                    | 按加载器与游戏年代识别 Mod 元数据  |

已确认扩展目标为五种加载器。以下为建议边界：

- 每个实例首期只选择一种加载器；Forge 与 LiteLoader 组合安装另行评估。
- 支持加载器不等于支持其全部历史版本；以经过验证的游戏、加载器、Java、系统架构组合声明支持。
- 保留 Minecraft 26.2、Fabric 0.19.5、Java 25 和社团包 8.1.0 作为原有回归基准，不强迫其他加载器使用相同版本。
- 本次不包含 CurseForge 包格式、模组商店、Microsoft 登录、任意旧启动器目录迁移或 CLI。
- authlib-injector 仅用于第三方认证；不随加载器类型自动启用，也不替代皮肤站账号会话。
- 本轮不执行发布、签名或渠道联调；产品验收项只在取得对应实机证据后勾选。

## 2. 支持入口与兼容范围

| 类型       | 首期入口                       | 安装策略                             | 重点                                       |
| ---------- | ------------------------------ | ------------------------------------ | ------------------------------------------ |
| Fabric     | `.mrpack` 导入、创建实例       | 保留现有能力并迁移到适配器           | 现有实例回归                               |
| Quilt      | `.mrpack` 导入、创建实例       | 官方元数据与 profile 安装            | Quilt/Fabric Mod 元数据识别                |
| Forge      | `.mrpack` 导入、创建实例       | 官方安装器和安装处理器               | 新旧安装流程差异                           |
| NeoForge   | `.mrpack` 导入、创建实例       | 独立版本元数据与安装器               | 不与 Forge 版本和产物混用                  |
| LiteLoader | 创建历史版本实例、导入本地 Mod | 历史元数据、加载器和旧版运行环境适配 | `.litemod`、旧 Java、旧 natives 和资源布局 |

标准 `.mrpack` 依赖字段为 `minecraft`、`fabric-loader`、`forge`、`neoforge`、`quilt-loader`。当前规范未列出 LiteLoader；首期不自行发明标准 `liteloader` 依赖。LiteLoader 通过独立实例入口安装，包导入扩展格式留待后续。

导入时识别已知加载器、检查互斥关系并输出统一安装计划。未知依赖不得静默忽略后按原版启动，应返回可诊断的“不支持此依赖”结果。现有代码中的 `quilt` 检查需改为识别规范字段 `quilt-loader`。

LiteLoader 官方下载页包含 Minecraft 1.12.2 等历史版本安装器。先选择一个可获取完整物料的版本验证，不能将 LiteLoader 承诺为 Minecraft 26.2 可用。

## 3. 验证与验收矩阵

### 3.1 自动化检查

应用改动执行 `pnpm check`、`pnpm test`、`pnpm build`。行为测试覆盖：

- 标准包字段、未知/冲突加载器、越界路径、损坏包、加载器相关 Mod 检查。
- 各适配器解析与安装结果、schema 迁移、共享缓存并发、实例提交及失败清理。
- 安装与运行 Java 要求不同、Java 缺失/不兼容、旧版资源和参数。
- Forge/NeoForge 处理器异常、超时、取消和退出后清理。
- 注入器元数据异常、无可信校验、哈希不符、来源回退、并发下载、现有版本保留与日志脱敏。

测试使用临时目录、合成凭据和本地 HTTP fixture，不能替代真实上游安装或真实游戏运行。新测试接入 CI；当前 CI 未运行 `pnpm test`，需在实施时补齐。

### 3.2 实机验收

先验证 Windows x64，再验证 macOS arm64 和选定 Linux x64。每种加载器记录游戏版本、加载器版本、安装 Java、运行 Java、认证组件版本、系统架构与结果。

每组组合至少验证空目录安装、暖缓存重试、带代表性 Mod 启动、第三方账号登录与适用服务器进服、异常退出、取消清理、旧实例和存档保留。社团 Fabric 基准需进入主城；其他组合选择版本和 Mod 匹配的测试服务器，不能要求均连接现有社团服。只支持通过矩阵中的组合，历史平台限制单独说明。

### 3.3 验证边界与历史基线

方案形成时的文档交付仅检查 Markdown 格式、相对链接、需求编号和差异；此前 19 个测试文件、269 项测试及构建通过属于改造前基线，不构成本次新增功能的完成证据。本轮已执行 `pnpm check`、`pnpm test`（35 文件、398 项）与 `pnpm build`，证据见 [Task](task.md)；测试使用临时目录、mock 或 fixture，不替代真实上游安装、真实账号进服、Windows/Linux/macOS 实机与发布签名验收。
