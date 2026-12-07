# 多加载器与 authlib-injector · Task

状态：本机主链路实施完成、待实机验收（2026-12-07）；固定认证组件服务、五类加载器、实例创建与 Java、IPC/preload/UI、迁移、测试与 CI 已接通并通过本机检查；真实账号进服、Windows/Linux 与跨平台实机验收未完成，相关任务保持未勾选。接口、目录与实施顺序为设计建议，产品验收项保持未完成。

阅读顺序：[Spec](spec.md) → [Design](design.md) → [Plan](plan.md) → [Task](task.md)。需求依据为 [PRD](../../docs/PRD.zh-Hans.md)。

未勾选不等于完全未实施；只有取得对应命令、行为或实机证据才勾选。测试通过不能代替真实账号进服。阶段安排见 [Plan](plan.md)，验收范围见 [Spec](spec.md)，技术约束见 [Design](design.md)。

## P0 · 固定可信 authlib-injector

- [ ] T01 确认候选官方版本、固定 URL、可信 SHA-256、来源和许可；记录与社团游戏及 Java 基准的兼容性。对应 US-002、FR-3。证据：候选物料与校验依据记录，不包含账号凭据。
- [x] T02 配置组件并接通临时下载、校验、按版本缓存及启动前复核，保持现有注入参数可用。依赖 T01。证据：下载成功、缓存复用、损坏重取、断网失败与并发行为测试。证据见“P3/P4/P5 集成收尾与全量检查”阶段记录。
- [ ] T03 用真实社团测试账号验证登录、注入与进入主城，确认错误分类和日志脱敏。依赖 T02。证据：Electron 实机记录、Java/游戏/组件版本及未验证项。

## P1 · 通用实例与运行环境

- [ ] T04 核对锁定版 XMCL 的 Forge、NeoForge、Quilt API、取消与处理器行为；验证 LiteLoader 复用可行性。对应 US-031、FR-50。证据：本地 API 与最小安装实验；若升级，完成干净依赖安装并仅维护 pnpm 锁文件。
- [x] T05 扩展加载器 DTO、实例 schema、实际 versionId 和 Java 要求，兼容读取或迁移 schema 1 Fabric 实例；同步 IPC、preload 与调用方。依赖 T04。证据：旧实例可用、无效数据不覆盖、迁移失败保留原记录及存档的测试。证据见“P3/P4/P5 集成收尾与全量检查”阶段记录。
- [ ] T06 分离原版游戏准备与加载器适配器，迁移 Fabric；隔离 profile 和处理器产物并复用下载、锁、取消及事务提交。依赖 T05。对应 US-012～015、US-031。证据：Fabric 回归、并发、失败与取消清理。
- [x] T07 按实例解析运行 Java 与安装处理器 Java，支持多个受管主版本并存，修正全局 Java 25 限制。依赖 T05。对应 US-007、US-031。证据：不同 Java 要求、架构不符、手动选择及受管安装测试。证据见“P3/P4/P5 集成收尾与全量检查”阶段记录。
- [x] T08 增加游戏/加载器版本查询与创建实例接口，校验输入并实现版本、Java 和错误状态展示。依赖 T06、T07。证据：IPC 与 UI 交互验证，React 不直接调用 Node API。证据见“P3/P4/P5 集成收尾与全量检查”阶段记录。

## P2 · Quilt 与标准包识别

- [x] T09 将 mrpack 解析规范化为安装计划，识别 fabric-loader、forge、neoforge、quilt-loader，诊断未知与冲突依赖。依赖 T05。对应 US-012、FR-20～25。证据：规范、冲突、未知依赖和恶意路径测试。证据见“P2 mrpack/Quilt/LiteLoader 注册与安装锁”阶段记录。
- [ ] T10 实现 Quilt 安装适配及 Quilt/Fabric Mod 元数据检查，锁定首组兼容版本。依赖 T06～T09。证据：安装结果 versionId、代表性 Mod 冷装启动及 Fabric 回归，不宣称所有 Fabric Mod 兼容。

## P3 · Forge 与 NeoForge

- [ ] T11 实现 Forge 安装器及处理器执行，处理安装 Java、工作目录、超时、取消和脱敏输出。依赖 T04、T06、T07、T09。对应 US-012～015、US-031。证据：首组明确版本安装启动，以及处理器异常、取消和失败清理。
- [ ] T12 实现 NeoForge 的独立版本解析与安装适配，避免混用 Forge 版本和产物。依赖 T11 的共用基础设施。证据：首组明确版本安装启动、并发隔离和完整性检查。
- [ ] T13 按目标年代支持 Forge/NeoForge Mod 元数据与重复 ID 检查；无法预检的文件明确标记。依赖 T11、T12。证据：代表性新旧元数据、库 JAR、重复与未知文件测试。

## P4 · LiteLoader 历史版本

- [ ] T14 确认首组历史版本元数据、加载器物料、校验来源、许可、Java 与平台限制。依赖 T04。对应 US-031。证据：可重复取得并校验物料的技术记录。
- [ ] T15 接入 LiteLoader 实例创建、本地 .litemod 导入与元数据检查，补齐目标版本资源布局、旧参数和 natives。依赖 T06～T08、T14。证据：真实历史版本安装启动、Mod 加载与不支持平台提示；不伪造标准 mrpack 依赖字段。

## P5 · 认证组件自动管理

- [ ] T16 验证官方及镜像元数据响应、哈希字段、可信校验来源和兼容性策略。依赖 T01。对应 US-002、US-004。证据：公开契约及错误响应记录；条件不足时维持固定版本。
- [ ] T17 实现组件服务、来源回退、并发去重、按版本缓存和受控激活；下载失败保留仍被允许的已校验版本。依赖 T02、T16。证据：元数据异常、哈希错误、网络失败、版本切换及撤销版本测试。
- [ ] T18 核对 XMCL 实际生成的 javaagent 参数，再按需增加客户端模式与受限的元数据预取；完成状态和重试交互。依赖 T17。证据：无重复注入、预取超时/大小限制、错误分类及日志脱敏。

## 集成检查与实机验收

- [x] T19 将 pnpm test 接入 CI，并执行 pnpm check、pnpm test、pnpm build。依赖各实际实现任务。证据：实际运行结果、环境和失败原因；本地 fixture 不代表真实上游通过。证据见“P3/P4/P5 集成收尾与全量检查”阶段记录（本机通过，GitHub CI 尚未实际运行）。
- [ ] T20 在 Windows x64 验证五类加载器的明确组合，记录安装/运行 Java、认证组件和 Mod；社团 Fabric 进入主城，其他组合使用匹配测试服务器。依赖对应加载器任务及认证链路。证据：空目录、暖缓存、取消、异常退出、旧实例与存档保留。
- [ ] T21 在 macOS arm64 和选定 Linux x64 执行适用组合验收，记录历史架构限制。依赖 T20。证据：按组合填写支持矩阵，不将一个平台结果扩展到其他平台。
- [ ] T22 更新 PRD 与本组文档的实现状态、支持矩阵和来源许可记录，只勾选有证据的项目。依赖实际交付结果。发布、签名及渠道联调另按发布任务授权执行。

## 阶段证据（2026-12-07，P0 组件服务接线）

本阶段只证明固定组件服务、主进程接线和本地自动化测试，不证明真实账号登录或进服。T01/T02/T03 仍未勾选。

- 实施：`src/core/auth/injector.ts` 增加当前下载策略同步、失败状态保留与取消不记为组件故障；`src/main/services/application.ts` 通过 `AuthlibInjectorService` 统一状态、元数据检查和下载/修复，启动改为复用该服务并在启动前按固定 SHA-256 复核；`src/shared/ipc.ts`、`src/main/ipc/register.ts`、`src/preload/index.ts` 增加 `authlib-injector:get-status|check-metadata|repair`；`BusinessConsole.tsx` 增加状态、元数据更新/完整性异常、下载/修复和刷新按钮。
- 真实上游核对（2026-12-07）：官方 `artifact/latest.json` 返回 version `1.2.8`、build 56、下载地址 `https://authlib-injector.yushi.moe/artifact/56/authlib-injector-1.2.8.jar`、SHA-256 `9c7f4343e6c82034958ffb48c14a2cb0c85928be7283103ce17da00c6d5a7b10`；实际下载该 JAR 后 `shasum -a 256` 与元数据一致，临时文件已删除。
- 来源与许可：官方仓库 `https://github.com/yushijinhun/authlib-injector`，根目录 `COPYING.md` 说明除 wiki 外为 AGPL-3.0-or-later 并附带 AUTHLIB-INJECTOR 例外，作为 Java Agent 加载不会使启动器被 AGPL 覆盖；`README.md` 说明目标 Java 版本为 8。Java 25 下的实际注入兼容性仍未验证。
- 自动化：`pnpm vitest run tests/authlib-injector.test.ts tests/application-injector.test.ts tests/ipc.test.ts tests/loader-runtime.test.ts` 通过（4 文件、25 测试）；覆盖下载成功、缓存复用、损坏重取、哈希不符、断网失败、并发去重、取消、元数据新旧/同版本哈希变化、元数据离线保留本地版本、受限预取及 IPC 转发。测试使用假 fetch 与临时目录，不代表真实上游持续可用。
- 静态检查：`pnpm typecheck:web` 通过；上述改动文件 `eslint` 通过。`pnpm typecheck:node` 仍有 `src/core/pack/install.ts` 的 schema 1/缺少 `versionId` 两处已知 P1 待改错误。
- 未验证：真实社团账号登录与进服、Java 25/游戏基准下的 javaagent 行为、Windows/Linux、BMCLAPI 镜像一致性。T02 的“现有注入参数可用”仍需在后续启动链路测试或实机中确认。

## 阶段证据（2026-12-07，P1 启动/迁移/Fabric 安装）

本阶段证明通用启动预检、schema 1 迁移和整合包 Fabric 安装路径，仍不代表真实账号进服或跨平台验收。T01～T08 均未勾选。

- 启动：`src/core/launch/service.ts` 删除按 Fabric 命名拼接 `versionId` 的假设，改用实例记录的 `loader.versionId`；`Version.parse` 传入当前平台，预检按解析后的 `minecraftVersion` 检查客户端 JAR，并沿用平台过滤后的 `resolved.libraries`。Java 需求按“版本元数据 → 实例记录 `runtimeJavaMajor` → 已核对版本规则”解析，来源均缺失时以 `LAUNCH_PRECHECK_FAILED`（`java-version-unknown`）明确失败；移除全局 Java 25 回退及 `GameService` 的 `fallbackJavaMajor` 选项。
- 安装：`src/core/pack/install.ts` 改为 `provisionVanilla` + `FabricLoaderAdapter`，不再调用旧的 `provisionGameFiles`；实例记录写 schema 2，`loader.versionId` 取适配器实际产物，`runtimeJavaMajor` 记录已确定的版本。`tests/install.test.ts` 对适配器契约、versionId 和 Java 主版本作断言。
- 迁移：`tests/instances.test.ts` 新增 schema 1 迁移覆盖：版本 JSON 存在时迁移并写 `.schema1.bak`；写入失败时保留原记录与存档；缺少版本元数据时只读兼容、不改写；无效旧记录拒绝且不覆盖。
- 启动测试：`tests/launch.test.ts` 新增实际 versionId、元数据缺 Java 时使用记录值、按版本规则回退、无法确定 Java 时明确失败四种场景。
- 自动化：`pnpm test` 全量 22 文件、298 测试通过；`pnpm typecheck:node`、`pnpm typecheck:web` 通过；上述改动文件 `pnpm eslint` 通过。测试均使用临时目录与 mock 解析/适配器，不代表真实上游或游戏启动。
- 未完成/未验证：T04 的 XMCL 加载器实验结论仍待落盘为可重复证据；T05 尚未接入创建实例 IPC/UI；T06 只迁移了整合包安装到 Fabric 适配器，尚无独立实例安装编排；T07 的按实例 Java 扫描与多受管主版本尚未实现，`ApplicationService` 仍以全局 25 扫描/安装 Java；T08 未实现。真实账号登录、javaagent 注入进服、Windows/Linux 未验证。

## 阶段证据（2026-12-07，P1 实例级 Java）

本阶段证明按实例解析、选择和安装受管运行 Java，并让启动沿用实例选择；安装处理器 Java 的下载/路径编排仍未接入实际 Forge/NeoForge/LiteLoader 安装任务。T07 保持未勾选。

- 运行 Java：`src/main/services/application.ts` 新增 `scanInstanceJava`、`selectInstanceJava`、`installInstanceJava`；要求主版本由 `runtimeJavaMajor` 或已核对版本规则确定，未知时抛出 `JAVA_INCOMPATIBLE`（`java-requirement-unknown`），不再静默猜测。启动 `resolveLaunchJava` 只使用实例记录的 Java 选择，移除“全局选择覆盖实例”与手动/受管失败后静默回退自动的逻辑。
- 受管版本：实例安装任务使用实例需求主版本与系统架构，`buildJavaRunner` 在完成后只回写该实例记录；全局设置仅在非实例安装时更新。同一数据目录可为不同实例分别保留 `temurin-8-*` 与 `temurin-17-*`；任务重试读取记录中的 `major`、`arch`、`instanceId`。
- 存储与接口：`src/core/instances/store.ts` 新增 `updateJava`，经 schema 校验后原子写入；`src/shared/ipc.ts`、`src/main/ipc/register.ts`、`src/preload/index.ts` 增加 `instances:scan-java|select-java|install-java` 及参数校验；`BusinessConsole.tsx` 与 `InstanceJavaControls.tsx` 展示实例 Java 模式、需求主版本、扫描候选、手动路径和受管安装，不直接访问 Node API。
- 自动化：`tests/application-java.test.ts` 6 项覆盖实例需求优先于全局、未知需求失败、自动/受管选择只写实例、手动不兼容拒绝且不改记录、受管安装回写实例、不同主版本并存；`tests/ipc.test.ts` 覆盖新频道的参数拒绝与转发。`pnpm test` 23 文件、304 测试通过；`pnpm typecheck:node`、`pnpm typecheck:web` 通过；上述改动文件 `pnpm eslint` 通过。
- 未完成/未验证：安装处理器 Java 尚未在创建实例任务中解析为 `installerJavaPath`，需与 T08/T11 的加载器安装编排一起完成；单元测试使用 mock 扫描、运行时下载器和固定架构，未在真实多 JDK 主机、Windows/Linux 或真实游戏启动中验证；真实账号进服与 T03 仍未验证。

## 阶段证据（2026-12-07，P2 mrpack/Quilt/LiteLoader 注册与安装锁）

本阶段完成 `.mrpack` 加载器依赖规范化、Quilt 打包安装路径、LiteLoader 适配器注册和共享加载器安装锁。Forge/NeoForge 适配器仍由独立会话实现，未注册；Quilt 与 LiteLoader 均未做真实上游冷装启动。

- mrpack：`src/core/pack/mrpack.ts` 将标准字段 `fabric-loader`、`quilt-loader`、`forge`、`neoforge` 归一化为单一 `loader: { type, version }`；同时声明多个加载器、缺少加载器/游戏版本、未知依赖（包括 `iris`、非标准 `liteloader`、错误字段 `quilt`）均返回带 `reason` 或 `dependency` 的 `PACK_UNSUPPORTED`，非法版本返回 `PACK_INVALID`。`dependencies` 仅保留受支持的字段。
- Mod 元数据：`verifyFabricModIds` 改为 `verifyModIds`，对 Fabric `fabric.mod.json` 与 Quilt `quilt.mod.json`（`quilt_loader.id`）统一检查，跨格式重复 ID 拒绝，损坏元数据返回 `PACK_INVALID`；无元数据的库 JAR 不强行判错。
- 安装注册与锁：新增 `src/core/loaders/registry.ts` 注册 Fabric、Quilt、LiteLoader；Forge/NeoForge 仍返回不支持，`installPack` 在开始前明确拒绝未接入的加载器。新增 `withLoaderInstallLock`（`src/core/loaders/install.ts`、`src/core/data/paths.ts`），锁键为加载器类型 + 完整游戏版本 + 加载器版本，覆盖共享版本目录与处理器输出的并发写入；不同加载器或加载器版本互不阻塞，同键并发返回 `LOCKED`。
- Quilt：`installPack` 通过注册表调用 `QuiltLoaderAdapter` 并使用其实际 `versionId` 写入 schema 2；`tests/install.test.ts` 用 mock 适配器验证记录类型、版本与实际 versionId、打包文件与 Java 主版本。实际 Quilt 适配器尚未用真实上游 profile/库做冷装实验。
- LiteLoader：按独立会话交付接入 `src/core/loaders/liteloader.ts`，注册表识别 `liteloader`；该适配器 8 项 fixture 测试（含 profile、launchwrapper、SHA-1、元数据异常）在本机通过。尚未接入版本目录查询、`.litemod` 导入、创建实例 UI 和真实 Java 8 启动。
- 自动化：`pnpm test` 26 文件、318 测试通过；`pnpm typecheck:node` 通过；上述改动文件 `pnpm eslint` 通过。新增 `tests/loader-registry.test.ts`、`tests/loader-install-lock.test.ts`；`tests/mrpack.test.ts` 38 项覆盖标准加载器、冲突、未知依赖、恶意路径与 Fabric/Quilt 元数据。
- 未完成/未验证：T10 的 Quilt 实际上游冷装启动和 Fabric 回归仍待执行，故未勾选；Forge/NeoForge 未注册；真实压缩包导入、Quilt/Fabric Mod 实际加载、LiteLoader 历史版本实机和跨平台均未验证。

## 阶段证据（2026-12-07，P3/P4/P5 集成收尾与全量检查）

本阶段完成本机可实现的五类加载器接入、安装/启动编排、Mod 元数据、LiteLoader `.litemod` 导入、authlib-injector 收尾、CI 与全量检查；不证明真实账号进服或跨平台。T03/T20/T21 及依赖真实上游/实机的任务保持未勾选。

- 加载器与目录：`src/core/loaders/registry.ts` 注册 Fabric、Quilt、Forge、NeoForge、LiteLoader；`src/core/loaders/catalog.ts` 从 XMCL 的 Fabric/Quilt/Forge API、NeoForge 官方 Maven（含 1.20.1 legacy 路径）和 LiteLoader 官方 `versions.json` 查询版本；`InstanceCreateForm.tsx` 提供五种加载器、正式版过滤回正、Java 模式与错误显示。`tests/catalog.test.ts` 9 项、`tests/renderer/InstanceCreateForm.test.ts` 2 项、`tests/application-create.test.ts` 6 项、`tests/ipc.test.ts` 4 项覆盖。
- Forge/NeoForge 安装：由独立会话实现 `src/core/loaders/forge.ts`、`neoforge.ts`；`tests/forge-loader.test.ts` 12 项覆盖现代/legacy profile、处理器与失败清理 fixture。`src/core/instances/create.ts` 与 `src/core/pack/install.ts` 按加载器/游戏版本调用 `resolveInstallerJava`，把 `installerJavaPath` 传给适配器，并在记录中区分 `runtimeJavaMajor` 与 `installerJavaMajor`；无法确定运行 Java 时以 `JAVA_INCOMPATIBLE`（`java-requirement-unknown`）明确失败。`tests/create-instance.test.ts` 6 项、`tests/install.test.ts` 19 项、`tests/installer-java.test.ts` 5 项、`tests/java-rules.test.ts` 9 项覆盖。Fabric/Quilt 适配器补直接编排测试并统一错误映射：`tests/fabric-quilt-loader.test.ts` 6 项覆盖 manifest 解析、实际 versionId、业务错误保留、取消与失败映射。
- 兼容规则与记录：`javaMajorForMinecraft` 只对已核对范围返回主版本，未知 1.x（如 1.99）返回 undefined；Forge legacy 处理器 Java 8，现代 Forge/NeoForge 跟随运行规则；不再把任意未来主版本映射为 Java 25。`validateInstanceRecord` 对 auto/manual/managed 校验必需字段并丢弃冲突字段；`tests/instances.test.ts` 覆盖 schema 1 迁移、迁移失败保留原记录及存档、三种 Java 模式。
- Mod 元数据与 LiteLoader：`verifyModIds` 支持 `fabric.mod.json`、`quilt.mod.json`、`META-INF/mods.toml`、`META-INF/neoforge.mods.toml`、`mcmod.info`（数组/`modList`）与 `litemod.json`，跨格式重复 ID 以 `PACK_DUPLICATE_MOD` 拒绝，合法库 JAR 不误判；`tests/mrpack.test.ts` 42 项。LiteLoader 适配器生成 launchwrapper/tweakClass profile、要求上游 SHA-1；`tests/liteloader-loader.test.ts` 8 项。本地 `.litemod` 导入通过 `instances:import-litemod` 接入 ApplicationService、IPC、preload 与 UI，校验扩展名、游戏版本与重复 name，并更新 `modCount`；`tests/litemod.test.ts` 5 项、`tests/application-create.test.ts` 覆盖成功/非 LiteLoader/取消。历史资源布局（`virtual`、`map_to_resources`）在 `src/core/game/vanilla.ts` 明确以 `PACK_UNSUPPORTED` 阻断；旧参数、natives 与真实 Java 8 运行未验证。
- authlib-injector：固定 build 56/1.2.8/SHA-256 不变；`status()` 只按版本/构建号判定新版，同版本哈希变化仍为 `AUTHLIB_INTEGRITY_FAILED`（`metadata-same-version-hash`）；同版本更高构建号报告 `updateAvailable`，更低构建号忽略；下载、缓存复用、损坏重取、断网、并发、取消与镜像策略见 `tests/authlib-injector.test.ts` 18 项。`GameService` 预检 agent 文件与地址，并把 `yggdrasilAgent` 传给 `@xmcl/core`；`tests/launch.test.ts` 20 项新增缺失文件拒绝与实际转发断言。已核对 `@xmcl/core@2.16.3` 源码：客户端 `-javaagent:<jar>=<server>` 与 `-Dauthlibinjector.side=client` 由 XMCL 生成，启动器不重复注入。
- 取消与锁：独立会话修复 `src/core/loaders/runtime.ts` 的父进程先退出、终止未确认与 Windows taskkill 回退；`tests/loader-runtime.test.ts` 8 项、`tests/loader-install-lock.test.ts` 3 项通过。未确认终止时保留锁并隔离，避免重试与旧处理器写入重叠；成功/取消在 close 后收尾。
- CI：`.github/workflows/ci.yml` 在 `pnpm check` 后新增 `pnpm test`，再执行 `pnpm exec electron-vite build`；尚未在 GitHub 实际运行。
- 全量命令（macOS arm64，Node v24.14.1、pnpm 12.26.0，2026-12-07）：`pnpm check` 通过（skills 链接、ESLint、node/web TypeScript）；`pnpm test` 35 文件、398 测试通过；`pnpm build` 通过（main/preload/renderer 产物生成）。测试使用临时目录、mock fetch/adapter，不代表真实上游或游戏启动。
- 未验证：T03 真实社团账号登录/注入/进服；T20/T21 Windows/Linux/macOS 组合实机、旧实例与存档保留；Forge/NeoForge/Quilt 真实冷装与进服、LiteLoader Java 8 启动与 Mod 加载、authlib-injector 在 Java 25 下的 javaagent 行为；BMCLAPI 镜像（本机 TLS 失败，未启用）；T13 的“无法预检”UI 明细、T15 全部历史资源布局/旧参数、T18 真实服务器元数据预取均未完成；PRD 支持矩阵未更新（T22）。

## 阶段证据（2026-12-07，启动器审查修复）

本阶段处理 AGY 对相对 HEAD 全部工作区差异的只读审查（Critical 2 项、High 9 项、Medium 13 项、Low 3 项，共 27 项）。逐项复核后确认成立并在本批启动器改动范围内修复；未改变 T03/T20/T21 的未验收状态。

- Critical 1（mrpack TOML）：`src/core/pack/mrpack.ts` 的 `readTomlModIds` 改为按 `[[mods]]` 区块提取，`[[dependencies.*]]` 的 modId 不再当作自身 ID，注释剥离改为引号感知；`tests/mrpack.test.ts` 覆盖多依赖整合包与带 `#` 的引号值。
- Critical 2（LiteLoader profile）：`src/core/loaders/liteloader.ts` 改为写入 `arguments.game` 追加 `--tweakClass`，保留 vanilla 参数；`tests/liteloader-loader.test.ts` 断言 profile 结构与 tweakClass。
- High 3（隔离锁恢复）：`src/core/loaders/install.ts`、`runtime.ts` 的隔离 marker 绑定精确 `lockPath`/`lockToken`，恢复只删除匹配的锁并保留其他加载器锁；无 marker 时不再走全局 recovery 锁热路径（`clearQuarantineIfResolved` 先无锁检查）。`tests/loader-install-lock.test.ts` 覆盖不同加载器/版本键在无 marker 时互不阻塞、恢复串行化与锁绑定；`tests/loader-runtime.test.ts` 覆盖 marker 往返。
- High 4（锁原子性）：`src/core/locks.ts` 引入短期 reclaim claim，所有清理在 claim 持有下进行；新锁通过独占发布避免空文件被误判 stale，`releaseOwnedLock` 容忍空/损坏内容。`tests/locks.test.ts` 覆盖并发获取、stale 接管与空文件释放。
- High 5（本地产物）：`runtime.download` 复用有效本地库（大小/校验通过即跳过网络，缺 sidecar 不再失败）；NeoForge 适配器提取安装器内 `maven/*` 到共享 libraries。`tests/loader-runtime.test.ts` 新增本地复用测试，`tests/forge-loader.test.ts` 新增 maven 提取测试。
- High 6（下载安全）：`fetchWithinDeadline` 逐跳强制 HTTPS（拒绝降级）、限制重定向次数，读取改用流式字节上限并在超限时取消；`tests/vanilla.test.ts` 覆盖 HTTPS 降级、重定向上限、声明超限与无 content-length 的流式超限。
- High 7（Java 路径）：IPC/创建路径要求绝对路径且文件名匹配 Java 可执行文件，拒绝控制字符（`src/shared/paths.ts`、`register.ts`、`create.ts`）；`tests/ipc.test.ts` 与 `tests/create-instance.test.ts` 覆盖相对路径/控制字符负例。
- High 8（路径段）：`minecraftVersion`/`runtimeId` 统一使用 `isSafePathSegment` 拒绝 `.`/`..` 与分隔符（IPC、create、store）；`tests/ipc.test.ts` 覆盖点段负例。
- High 9（natives）：`src/core/game/vanilla.ts` 按 `library.natives` 映射解析，补齐 macOS `natives-osx` 及架构回退；`tests/vanilla.test.ts` 覆盖 macOS/Windows/arm64 映射。
- High 10（ZIP bomb）：`src/core/fs/extract.ts` 的 `readZipEntryText` 在解压流上实时计数，超限 `destroy` 并拒绝，不再只信任 `uncompressedSize`；`tests/mrpack.test.ts` 覆盖超限条目。
- High 11（materialize）：`src/core/download/downloader.ts` 使用唯一 `.materialize` 临时文件 + fsync + 原子 rename，避免并发 copy 截断；`tests/downloader.test.ts` 覆盖并发物化。
- Medium 12–14（终止隔离）：POSIX marker 缺 `processGroup` 或损坏时 fail-closed；Windows taskkill 0/128 结合 child close 判定，128 且已退出不误隔离；持久化失败传播并清理竞争 marker。`tests/loader-runtime.test.ts` 覆盖上述分支。
- Medium 15–16（Java 主版本）：启动与安装统一 `resolveRuntimeJavaMajor(minecraftVersion, resolved.javaVersion?.majorVersion, runtimeJavaMajor)`；`resolveInstallerJava` 接收运行 Java 主版本，legacy Forge 保留 Java 8，元数据缺失时显式失败。`tests/java-rules.test.ts`、`tests/installer-java.test.ts`、`tests/launch.test.ts`、`tests/create-instance.test.ts` 覆盖。
- Medium 17（agent 预检）：`src/core/launch/service.ts` 要求 agent 地址 HTTPS、拒绝 jar 路径含 `=` 与控制字符，并在获取实例锁前失败；`tests/launch.test.ts` 覆盖非 HTTPS、非法 URL 与路径注入。
- Medium 18–19（并发写）：`src/core/instances/store.ts` 串行化 instance.json 读改写；`src/core/java/runtime.ts` 同一 runtimeId 安装串行并唯一暂存；下载 `.part` 按目标键排队。`tests/instances.test.ts`、`tests/installer-java.test.ts`、`tests/downloader.test.ts` 覆盖。
- Medium 20（版本比较）：`src/core/loaders/catalog.ts` 的 `compareLoaderVersions` 数值/文本段分别比较，发布版高于同号预发布，最新优先稳定；`tests/catalog.test.ts` 覆盖 NeoForge 预发布排序。
- Medium 21–23（IPC）：`requireSettingsPatch` 逐字段白名单校验（含 `lastInstanceId` 的 null/UUID），错误上下文按白名单裁剪路径/PID/token；`tests/ipc.test.ts` 的字节上限改用合法字段并断言 `field`，另覆盖未知错误脱敏。
- Medium 24（UI）：文件选择取消不提示成功；`InstanceJavaControls` 用渲染期派生状态保留未保存手动路径、源路径变化时重置；`restoreSessionOnce` 失败后允许重试且并发共享单次调用；创建表单提交期间禁用并忽略过期响应。`tests/renderer/InstanceJavaControls.test.ts` 新增，`tests/renderer/hooks.test.ts`、`tests/renderer/InstanceCreateForm.test.ts` 扩展。
- Low 25–27：`assetIndex.id` 做路径段检查（`tests/vanilla.test.ts`）；启动预检使用解析后的 `ResolvedVersion` 与归一平台，输出按行缓冲再脱敏（`tests/launch.test.ts` 覆盖跨 chunk 凭据）；补齐窗口缺失/已销毁、未知错误、点段路径、创建表单与临时目录清理测试。
- CI：`.github/workflows/ci.yml` 保持 `pnpm check` → `pnpm test` → `pnpm exec electron-vite build`；尚未在 GitHub 实际运行，不能据此宣称 CI 通过。
- 全量命令（macOS 27.2.1 arm64，Node v24.14.1、pnpm 12.26.0，2026-12-07）：`pnpm check` 通过（skills 链接、ESLint、node/web TypeScript）；`pnpm test` 37 文件、437 测试通过；`pnpm build` 通过（main 322.46 kB、preload 4.53 kB、renderer JS 608.57 kB）。测试使用临时目录与 mock fetch/adapter，不代表真实上游或游戏启动。
- 仍未验证：T03 真实社团账号登录/注入/进服；T20/T21 Windows/Linux/macOS 组合实机与旧实例/存档保留；Forge/NeoForge/Quilt 真实冷装进服、LiteLoader Java 8 启动与 Mod 加载、authlib-injector 在 Java 25 下的 javaagent 行为；BMCLAPI 镜像（本机 TLS 失败，未启用）；T13/T15/T18 的剩余 UI 与历史布局/元数据预取细节；GitHub CI 实跑。

## 阶段证据（2026-12-07，第二轮启动器审查修复）

本阶段处理 AGY 对相对 HEAD 全部工作区差异的第二轮只读复核（Critical 1 项、High 6 项、Medium 10 项、Low 3 项，共 20 项）。逐项复核后确认成立并在本批启动器改动范围内修复；未改变 T03/T20/T21 及其他未验收任务的勾选状态。

- Critical 1（终止未确认隔离链路）：`src/core/loaders/install.ts` 在 catch 中即使运行时已先写入 marker，也会回写精确 `lockPath`/`lockToken` 并调用 `markTerminationUnconfirmed`，不再因 active marker 提前抛出而跳过锁绑定；任一写入失败返回 `termination-quarantine-unpersisted` 且保持隔离，非本进程的旧 marker 不再钉住当前锁。`tests/loader-install-lock.test.ts` 覆盖“运行时已持久化 marker 后仍绑定保留锁”、无关 marker 不阻塞、隔离清除后锁回收。
- High 2（POSIX 进程组探测）：`src/core/locks.ts` 分离 `process.kill(-group, 0)` 的组探测，不再把负 group 传给按 pid 探测的函数；存在 quarantine pids 但缺 processGroup 时 fail-closed。`tests/locks.test.ts` 覆盖仅组存活时保留锁、缺组时 fail-closed、pid 与组均消失后回收。
- High 3（Java 主版本来源）：新增 `src/core/java/metadata.ts#readExplicitJavaMajor`，沿 `inheritsFrom`（上限 8 层）读取显式 `javaVersion.majorVersion`；`application.ts`、`launch/service.ts`、`pack/install.ts` 按“显式元数据 > 实例 `runtimeJavaMajor` > 规则表”解析，无来源时拒绝。`tests/java-metadata.test.ts` 直接用真实 `Version.parse` 验证缺省 8 不被当作元数据，并覆盖继承父级与优先级；`tests/application-java.test.ts` 覆盖未知要求显式失败。
- High 4（instance.json 跨进程并发）：`src/core/data/paths.ts` 新增 `instance-record-<id>.lock`；`store.ts` 的迁移、`updateJava`、`updateModCount` 在进程内队列外再持跨进程文件锁，迁移前重读仍为 legacy，写入前保留 `.schema1.bak`；`application.ts#importLitemod` 将导入与 `updateModCount` 放入同一实例锁；`java/runtime.ts` 增加 `downloadsRoot/.runtime-install-<id>.lock`。`tests/instances.test.ts` 覆盖外部持锁等待、持锁期间延迟迁移、直接更新迁移并保留备份；`tests/java.test.ts` 覆盖外部运行时锁返回 `LOCKED`。
- High 5（UNC 与手动 Java 路径）：`src/shared/paths.ts` 增加 `isUncPath`，`isSafeJavaPathInput`/`isJavaExecutablePath` 拒绝 `\\\\server\\share` 与 `//server/share`，同时保留绝对 JDK/JRE 根目录；`detect.ts` 先解析 `<home>/bin/java` 再校验可执行目标，`create.ts`、`settings.ts`、IPC 统一使用。`tests/java.test.ts` 新增 UNC 拒绝与 JDK 根目录合法用例，保留 `resolves <home>/bin/java` 测试。
- High 6（路径段 '.'/'..'）：`isSafePathSegment` 统一用于目录清单过滤（`game/catalog.ts`）、加载器目录版本与游戏版本入参（`loaders/catalog.ts`）、受管运行时 ID（`java/runtime.ts`）。`tests/catalog.test.ts` 增加清单及 `listLoaderVersions` 的 `.`/`..` 负例，`tests/java.test.ts` 增加 `.`/`..` runtimeId 负例；`tests/ipc.test.ts` 保留 IPC 点段负例。
- High 7（NeoForge maven 解压上限）：`neoforge.ts` 的 `maven/*` 提取改为 `extractZipEntries` + `MAVEN_EXTRACTION_LIMITS`（条目数、单文件、总字节上限），拒绝符号链接与越界路径，目标大小写去重，处理器数据读取亦设字节上限；暂存目录失败清理。`tests/forge-loader.test.ts` 使用恶意多条目 fixture 断言超限拒绝，并覆盖 maven 提取与越界条目。
- Medium 8（claim 发布）：`locks.ts` 对竞争者 claim 消失（ENOENT）重试，对损坏 claim 按老化回收；`publishExclusive` 在硬链接不可用时回退 `open('wx')` 并清理 `.tmp`。`tests/locks.test.ts` 覆盖老化损坏 claim、新获取者竞争，`tests/locks-publish-fallback.test.ts` 覆盖无硬链接回退。
- Medium 9（单边 marker 写入）：`install.ts` 在 marker 或锁标记任一写入失败时仍保持隔离并返回 `termination-quarantine-unpersisted`，不再吞错宣称隔离完成；`tests/loader-install-lock.test.ts` 断言该错误上下文。
- Medium 10（本地产物校验）：`loader-runtime.ts#existingInstallFileValid` 对 `size<=0` 且无哈希的本地库改用结构性校验（可读 ZIP 等），无效归档回退下载并以 `DOWNLOAD_FAILED` 失败；`tests/loader-runtime.test.ts` 覆盖 size=-1/无哈希复用与损坏 ZIP 拒绝。
- Medium 11（NeoForge/assetIndex 路径）：NeoForge maven 条目与处理器数据使用 `isSafeRelativePath`、`resolveInside` 及大小写不敏感去重；`vanilla.ts` 的 `assetIndex.id` 使用严格单段校验。`tests/vanilla.test.ts` 覆盖 `../escape`、反斜杠、盘符、`CON`；`tests/forge-loader.test.ts` 覆盖越界 maven 条目。
- Medium 12（TOML 多行字符串）：`mrpack.ts` 的 `stripTomlLine` 增加 `'''`/`"""` 跨行状态与转义处理，`[Features]` 或伪 `modId` 位于描述内时不再切换区块；`tests/mrpack.test.ts` 新增多行字面量/基本字符串用例。
- Medium 13（natives 映射）：`vanilla.ts#nativeClassifierKeys` 对 arm64 映射补充回退到 `64` 的历史 classifier，macOS arm64 回退加入 `natives-osx`；Windows 目标按小写去重。`tests/vanilla.test.ts` 覆盖 Windows ARM64 与 osx arm64 回退及大小写变体只下载一次。
- Medium 14（JAVA_HOME 输入）：`isSafeJavaPathInput` 在 resolve 前允许绝对 JDK 根目录，解析后再由 `isJavaExecutablePath` 校验目标 basename；`tests/java.test.ts` 的 `<home>/bin/java` 用例覆盖。
- Medium 15（agent URL 规范化）：`launch/service.ts#preflightAgent` 返回 `new URL()` 规范化后的字符串，启动参数使用该值；`tests/launch.test.ts` 断言带空格/大小写的主机输入传给游戏进程的是规范化 HTTPS URL。
- Medium 16（输出脱敏与 drain）：`launch/service.ts` 先脱敏后截断；超长未闭合行进入丢弃状态直到换行，避免 accessToken 前缀泄漏；`exit` 只记录状态，`close` 后最终 flush 并移除监听。`tests/launch.test.ts` 覆盖超长 JSON accessToken 脱敏、跨 chunk 凭据、stdout/stderr 在 close 前 drain。
- Medium 17（表单过期响应测试）：`tests/renderer/InstanceCreateForm.test.ts` 用 `act` 等待 `resolveLoaders` 后的状态更新，删除保护后测试会失败；`InstanceCreateForm` 过期响应守卫保留。
- Low 18（下载边界）：`fetchWithinDeadline` 对已 aborted signal 立即 `DOWNLOAD_CANCELLED`，非法 `Location` 转为 `DOWNLOAD_FAILED`/`invalid-redirect`，非 2xx 响应取消 body；`downloader.ts` 队列唤醒后复查 destination/cache 与 signal；`installManagedRuntime` 在入队/唤醒时复查 signal，队列键包含 `runtimesRoot`。`tests/vanilla.test.ts`、`tests/downloader.test.ts`、`tests/java.test.ts` 覆盖上述边界。
- Low 19（创建表单禁用）：名称输入与“仅正式版”复选框在 disabled/pending 时禁用，submit 入口拦截 `disabled || pending`；`tests/renderer/InstanceCreateForm.test.ts` 覆盖重复提交与禁用提交。
- Low 20（IPC 上下文脱敏）：`tests/ipc.test.ts` 新增直接断言，敏感键（password/token/file/url/marker/processGroup/output/pid）被移除，白名单键（reason/status/retryable）保留，序列化错误不含敏感值。
- CI：`.github/workflows/ci.yml` 保持 `pnpm check` → `pnpm test` → `pnpm exec electron-vite build`；尚未在 GitHub 实际运行，不能据此宣称 CI 通过。
- 全量命令（macOS arm64，Node v24.14.1、pnpm 12.26.0，2026-12-07）：`pnpm check` 通过（skills 链接、ESLint、node/web TypeScript）；`pnpm test` 39 文件、469 测试通过；`pnpm build` 通过（main 338.82 kB、preload 4.53 kB、renderer JS 608.68 kB）。测试使用临时目录与 mock fetch/adapter，不代表真实上游或游戏启动。
- 仍未验证：T03 真实社团账号登录、注入与进入主城；T20/T21 Windows/Linux/macOS 组合实机、旧实例与存档保留；Forge/NeoForge/Quilt 真实冷装进服、LiteLoader Java 8 启动与 Mod 加载、authlib-injector 在 Java 25 下的 javaagent 行为；BMCLAPI 镜像（本机 TLS 失败，未启用）；T13/T15/T18 的剩余 UI 与历史布局/元数据预取细节；GitHub CI 实跑。

## 实施调查记录（2026-12-07）

> 本节只记录本机已核对的事实，供 T04/T09/T11/T14/T16 实施复用，不代表对应任务已验收。

### 依赖与 XMCL 行为

- `package.json` 锁定 `@xmcl/core@2.16.3`、`@xmcl/installer@6.3.7`；本地类型与编译产物以这两个版本为准，在线文档不作为 API 保证。
- Fabric / Quilt 工作流只生成 profile JSON（`materialize` 写入版本 JSON 和必要文件），不会替调用方下载版本 JSON 中的 libraries；适配器必须自行按 rules 下载库文件并取得上游强校验值。
- Forge 现代工作流按 installer、读取安装器、下载处理器输入、执行处理器、下载最终库的顺序工作；处理器需要显式 `javaPath`、工作目录、超时、取消和输出脱敏。取消时必须终止子进程树；处理器部分输出沿工作目录清理。
- `InstallFile.checksum` 是可选的。NeoForge 的安装器解析在 `.sha1` 获取失败时可能静默缺少校验值；适配器必须自行获取并拒绝无强校验的下载，不能把下载后自算哈希当作上游来源。
- 默认 `createNodeInstallRuntime().materialize` 的 `merge-zip` 依赖 `yazl`（仅为传递依赖）；项目需使用自有 materialize（只操作游戏根目录内路径），避免依赖未声明的传递包。
- Quilt 上游 profile 的实际 `id` 可能不同于请求版本命名，安装结果应读取 profile JSON 的 `id` 作为实例 `versionId`。
- Forge 现代工作流按 installer → profile → 处理器输入 → 处理器 → 最终库执行；`createModernForgeInstallWorkflow` 内部 `walkForgeInstallerEntries` 将安装器路径硬编码为 `maven/net/minecraftforge/forge/${forgeVersion}/...`。NeoForge 安装器的 Maven 路径不同，不能直接假定该工作流可用；实现 T12 前必须检查实际 NeoForge 安装器条目，或在取得 profile 后改用独立的 profile/materialize 路径，禁止混用 Forge 版本与产物。

### LiteLoader 物料

- 官方元数据：`https://dl.liteloader.com/versions/versions.json`。其中 `1.10.2`、`1.9.4` 存在 `com.mumfrey:liteloader` 的 `latest` 物料；`1.12.2` 在当前元数据中没有可直接使用的 `latest` 条目，不能按下载页存在安装器就假定可自动安装。
- 官方仓库实际重定向到 `https://repo.mumfrey.com/content/repositories/liteloader/`；`1.10.2` 与 `1.9.4` 的 `.sha1` 可取得，分别为 `d80a4ed46c118b8924889c2f7d2d42d2b86a25f5`、`e13600fee9dcb8ee342c48f2b65288af32fa8ce3`（2026-12-07 核对）。
- 已下载 `1.10.2` JAR 核对 SHA-256 为 `ead0bab3d48e2ada8d61549d32a51510731b4d76f86b6e0d97f86aebdb6d32e5`，Manifest 为 `LiteLoader 1.10.2`，TweakClass 为 `com.mumfrey.liteloader.launch.LiteLoaderTweaker`。JAR 内未发现统一许可证文件，分发与再分发义务仍需在 T14/T22 单独确认；启动器只做运行时下载，不内置该 JAR。
- LiteLoader 依赖 `net.minecraft:launchwrapper:1.12` 与 `org.ow2.asm:asm-all:5.0.3`，属于旧式 tweakClass 启动路径；不能把 LiteLoader 当成现代 profile 加载器或 mrpack 标准依赖。

### authlib-injector

- 官方 `https://authlib-injector.yushi.moe/artifact/latest.json` 在 2026-12-07 返回 build 56、version `1.2.8`、下载地址 `https://authlib-injector.yushi.moe/artifact/56/authlib-injector-1.2.8.jar`、`checksums.sha256` 为 `9c7f4343e6c82034958ffb48c14a2cb0c85928be7283103ce17da00c6d5a7b10`；该值是固定配置来源，不采用下载后自算值冒充上游校验。
- BMCLAPI 的 authlib-injector 镜像基础地址为 `https://bmclapi2.bangbang93.com/mirrors/authlib-injector/`，入口为 `artifact/latest.json`；本机当前访问该主机 TLS 握手失败（curl exit 35），因此尚未启用镜像，也未得出“BMCLAPI 不镜像”的结论。启用前必须核对其元数据与固定 SHA-256 一致。
- 同版本但哈希变化不能显示为“发现新版”，应作为完整性异常拒绝；只有版本/构建号确实更新且校验字段可信时才报告 `updateAvailable`。

## 证据记录模板

每项任务追加：实施文件和最终行为；命令/操作及结果；系统、架构、游戏、加载器、Java、组件版本；mock 与外部服务边界；失败原因和未验证项。真实凭据不写入文档。
