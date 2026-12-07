# 启动器业务层 · Task

状态：本地业务层已实施，静态检查与本地行为测试通过；真实物料、Electron 实机、Windows x64 实机与进服验收未完成。编号 Txx 为本方案执行编号，不是新增 US/FR。任务依赖与验收同时参考 [Spec](spec.md)、[Design](design.md)、[Plan](plan.md)。

每项完成应记录：修改文件、真实命令与结果、证据位置、未验证项。只有代码和对应证据齐备才勾选；真实环境阻塞时保持未完成，允许分开记录已完成的本地测试。

## 本地验证基线（2026-12-07）

- 环境：宿主 macOS（darwin 27.2.0，arm64）、Node v26.3.0、pnpm 12.26.0、Electron 44.12.1（devDependency）、vitest 5.1.2。
- `pnpm test`：19 个测试文件、269 个用例全部通过；仅使用临时目录、本地 HTTP fixture、受控子进程与合成凭据，不连接真实认证/下载/更新服务。
- `pnpm check`：exit 0（`pnpm ai:check`、ESLint 0 error、node/web 两套 TypeScript 检查通过）。
- `pnpm build`：exit 0（`out/main/index.js` 188.17 kB、`out/preload/index.js` 3.25 kB、`out/renderer` JS 590.15 kB）。
- `tests/core-boundary.test.ts`：扫描 `src/core` 全部 TypeScript，未发现 electron/react 引用。
- Electron 冒烟（隔离 `--user-data-dir=/tmp/xauatmcl-smoke`，`--remote-debugging-port=9333`）：应用启动并加载 `out/renderer/index.html`；preload 暴露 app/settings/java/auth/instances/game/tasks/onboarding/diagnostics/updates 十组 API；`app.getInfo()` 返回 Electron 44.12.1 / Node 24.23.0 / darwin arm64；`settings.get()` 返回默认值，`settings.update()` 写入 `0600` 文件并可回写；真实服务推导的 onboarding 返回 Java complete、注册 manual-confirm、登录/实例 pending；非法 settings patch 与非法外链返回 `INVALID_INPUT`；第二实例 0 秒退出；退出时日志记录 `app.shutdown`。
- Electron 重载追加验证（隔离 `--user-data-dir=/tmp/xauatmcl-startup-check`，`--remote-debugging-port=9335`）：CDP `Page.reload` 前后均能建立并卸载 `tasks.subscribe`，`tasks.list`、`instances.list`、`game.getRun`、`onboarding.getStatus` 返回 `ok`，页面重新渲染；未覆盖任务/游戏终态竞态。
- 真实凭据适配器追加验证（Electron 44.12.1，`app.setName('xauatmcl')`，合成令牌）：加密可用，保存文件 `0600` 且不含令牌原文，加载一致，损坏载荷返回 undefined，只读目录保存返回 `EACCES` 且旧文件保留，清理后文件消失。
- 双进程锁验证：将 `src/core/locks.ts` 临时编译为 CommonJS 后，进程 A 持锁时进程 B 获取返回 `LOCKED`，A 被终止后 B 通过死 pid 回收成功。
- 风险记录：本地宿主 Node v26.3.0 高于 `package.json#engines.node` 的 `<25` 范围；Electron 运行时 Node 24.23.0 在声明范围内。`@xmcl/unzip@2.2.0` 发布包入口缺陷已通过 pnpm patch 修复。
- `pnpm install --frozen-lockfile` 在干净目录以 `--offline --ignore-scripts` 复验通过（577 个包复用、补丁生效）；完整脚本安装因 Electron 二进制 GitHub 下载极慢被中止，冒烟所用 Electron 由本机缓存包解压（`unzip -t` 校验通过），不将缓存修复视为安装验证。

## P0 · 接入前核实

- [x] T01 核实并锁定候选依赖。对应 US-031 / FR-50；在干净目录验证 XMCL 安装、目标元数据、Fabric、Java 与参数能力，记录 Node/Electron 兼容和许可；输出可复现记录及版本清单。无前置依赖。
  - 实施：`package.json` 锁定 `@xmcl/core@2.16.3`、`@xmcl/installer@6.3.7`、`tar@7.5.1`、`yauzl@3.2.0`、`fflate@0.8.2`；新增 `patches/@xmcl__unzip@2.2.0.patch` 与 `pnpm-workspace.yaml#patchedDependencies`，修复发布包 `main` 指向不存在 `index.ts` 的问题，实测 `import('@xmcl/core')`、`import('@xmcl/installer')` 成功。
  - 干净目录验证：在 `/tmp/xauatmcl-clean` 仅复制 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`.npmrc` 与 `patches/`，执行 `pnpm install --frozen-lockfile --ignore-scripts --offline` exit 0（577 包复用，`@xmcl/unzip` 补丁生效）；随后 Node 导入 `@xmcl/core`/`@xmcl/installer` 成功，`Version.parse` 可用。
  - 证据：`tests/provision.test.ts` 8 项通过，使用未 mock 的真实 `@xmcl/core` 解析目标版本、Fabric 继承版本并生成启动参数；`tests/java.test.ts` 24 项通过。
  - 兼容与许可：Electron 44.12.1 运行时 Node 24.23.0（在 `engines` 范围），宿主 Node v26.3.0 超出声明范围但静态检查/测试通过；`pnpm licenses list --prod` 显示 XMCL 系列为 MIT，`tar` 为 ISC，`yauzl` 为 MIT。完整许可证清单仍需交接整理。

- [ ] T02 确认外部物料与公共配置。对应 US-002、US-003、US-004、US-011～US-013；核实 Java/镜像/代理来源、固定包和锁定清单、测试账号渠道、Downloader 契约；逐项记录已知/待定，不填假地址和密钥。与 T01 可独立开展。
  - 已确认：`src/shared/config.ts` 固化应用标识、游戏 26.2 / Fabric 0.19.5 / Java 25、BMCLAPI 镜像与两个服务器；`featuredPack.url/sha256`、`authlibInjector.url/sha256`、`update.baseUrl/appId` 均为 `null`，缺配置时返回 `NOT_CONFIGURED` 或 `UPDATE_DISABLED`，未填假地址或密钥。
  - 未完成：固定 8.1.0 包下载地址/SHA-256/清单、测试账号渠道、authlib-injector 可信元数据、Downloader 响应 schema。保持未勾选。

- [x] T03 确认应用数据根与核心工程接入。对应 US-001、US-031；确认标识，新增首个真实 core 模块时调整 TypeScript include、构建和桌面组合入口；选择业务测试工具并加脚本，证明新代码确实被检查。依赖 T01，数据根写入前完成标识确认。
  - 实施：应用标识 `com.xauatmc.launcher`（`src/shared/config.ts`、`electron-builder.yml`）；数据根使用 `app.getPath('userData')`（`src/main/index.ts:72`）；`tsconfig.node.json` 纳入 `src/core`、`src/shared`、`tests`，`tsconfig.web.json` 纳入 `src/shared`；新增 `vitest.config.ts` 与 `pnpm test` 脚本。
  - 证据：`pnpm check`、`pnpm build` exit 0；`tests/core-boundary.test.ts` 3 项通过；`tests/settings.test.ts` 等测试证明新目录被实际执行；Electron 冒烟使用隔离 `--user-data-dir=/tmp/xauatmcl-smoke`，`app.getInfo().dataRoot` 与 `settings.json`、`tasks/`、`logs/` 均落在该数据根。
  - 未验证：最终发布标识确认属于发布任务。

## P1 · 数据、下载与 Java

- [x] T04 实现版本化设置、实例 DTO、安全错误和原子 JSON 存储。对应 US-005、US-015、US-031；处理无效设置、损坏文件、schema 不兼容及磁盘错误，测试无声覆盖和越界输入不会发生。依赖 T03。
  - 实施：`src/shared/dto.ts`、`src/shared/errors.ts`（完整错误码与中文目录）、`src/core/settings.ts`、`src/core/fs/atomic.ts`、`src/core/data/paths.ts`。
  - 证据：`tests/settings.test.ts` 14 项通过：缺省、往返、损坏 JSON/schema 隔离备份、非法 patch 不修改文件、原子写入、临时文件清理、隔离重命名、只读目录写入返回 `SETTINGS_WRITE_FAILED` 且旧文件与目录内容不变、手工 Java 相对路径拒绝（Windows 盘符路径接受）、并发更新不丢 patch。
  - 未验证：真实磁盘写满场景（权限失败已由只读目录用例覆盖）。

- [x] T05 实现跨进程数据根/实例锁与缓存文件锁。对应 US-012～US-015、US-031；验证应用重复启动、任务竞争、陈旧锁回收、所有权释放，不能只测试单进程内存互斥。依赖 T04。
  - 实施：`src/core/locks.ts` 使用 `open('wx')` 创建文件锁，记录 pid/token/时间，校验所有权，支持死进程、超龄与损坏内容回收；`src/main/index.ts` 使用 `app.requestSingleInstanceLock()` 并聚焦既有窗口。
  - 证据：`tests/locks.test.ts` 11 项通过：二次获取 LOCKED、幂等释放、不删除他人 token 锁、死 pid/超龄/损坏锁回收、`withFileLock` 成功与异常释放、游戏 pid 记录保持 token、释放后不再接受游戏 pid、启动器死亡但游戏存活时锁仍有效、游戏退出后即使启动器 pid 存活也可回收；`tests/tasks.test.ts` 覆盖任务去重与并发；真实 Electron 第二实例在 0 秒内退出；临时编译锁模块后两进程验证持锁方存在时返回 `LOCKED`、持锁方被终止后成功回收。

- [x] T06 实现下载计划、官方/镜像/自动策略、校验缓存与重试。对应 US-004、US-015 / FR-7、FR-50；用本地 HTTP fixture 测超时、切源、哈希错误、取消、完整缓存复用及部分文件处理，返回实际来源。依赖 T01、T04、T05。
  - 实施：`src/core/download/downloader.ts`、`src/core/download/mirror.ts`、`src/core/fs/hash.ts`。
  - 证据：`tests/downloader.test.ts` 29 项通过：强哈希前置校验、官方/镜像/自动切源、有限重试、404 不重试、超时与超时后 Range 重试、超时错误上下文、Range 续传、忽略 Range 重下、超大 `.part` 丢弃、哈希/大小错误、缓存复用与物化、取消、已取消信号、来源返回、并发任务共享缓存键时使用独立临时文件且缓存只保留最终文件。
  - 未验证：真实上游网络、代理与超时环境。

- [x] T07 实现 Java 探测、用户选择及托管安装。对应 US-007、US-015、US-031 / FR-50；测试版本/架构不符、探测超时、路径无效、下载损坏、安全解压和不修改系统 Java。依赖 T02、T06。
  - 实施：`src/core/java/detect.ts`、`src/core/java/runtime.ts`（Adoptium 响应归一、zip/tar.gz 安全解压、托管安装、真实探测、已安装复用）。
  - 证据：`tests/java.test.ts` 24 项通过：版本/架构不符拒绝、探测超时、无效路径、zip 与 tar.gz 安装、真实可执行探测、sha256 不符拒绝、危险 runtime id/归档名拒绝、复用已安装记录。
  - 未验证：真实 Adoptium 下载与 Windows 运行时（fixture 替身）。

## P2 · 游戏与启动核心

- [x] T08 实现 Mojang/Fabric 解析与公共资源安装。对应 US-031 / FR-50；接入锁定的适配器，覆盖客户端、libraries、assets、natives 及目标加载器，拒绝不兼容组合，记录官方与镜像行为。依赖 T01、T06、T07。
  - 实施：`src/core/game/provision.ts`，接入真实 `@xmcl/core`/`@xmcl/installer`，解析 Mojang manifest/version、Fabric profile、libraries/classifiers/assets，写入版本 JSON 并解析合并版本。
  - 证据：`tests/provision.test.ts` 8 项通过（未 mock 真实包）：完整安装（client、library、native、Fabric、asset）、官方/镜像来源、缺版本与不安全 asset hash 拒绝、篡改 client 哈希拒绝且不落版本 jar、继承版本解析与参数生成、元数据请求停滞按超时失败、不可解析 JSON 映射 `DOWNLOAD_FAILED`。
  - 未验证：真实 Mojang/Fabric 网络、Windows natives 实机。

- [x] T09 实现启动预检、结构化参数与进程生命周期。对应 US-014、US-015、US-031；用受控子进程验证启动失败、正常/异常退出、锁释放及脱敏；在线认证完成前不宣称真服启动成功。依赖 T05、T08。
  - 实施：`src/core/launch/service.ts`：实例/目录/版本/Java 版本与架构/文件/agent 预检、实例锁、运行状态、受控 spawn、输出脱敏、退出与错误处理。
  - 证据：`tests/launch.test.ts` 14 项通过：缺实例/缺 `.minecraft`/缺文件/Java 不兼容/架构不符/内存与凭据校验、正常退出、非零退出 `GAME_CRASHED`、同步抛错与异步 error、同实例并发 `INSTANCE_BUSY`、锁释放、运行期间实例锁记录游戏 pid 且退出后删除。
  - 未验证：真实账号进入服务器；不声称真服启动成功。

- [x] T10 实现独立核心集成测试。对应 US-031；注入临时数据根、网络 fixture 与受控进程，验证空目录安装、Java 选择、参数生成和安全错误结果，不新增 CLI。依赖 T07～T09；真实安装和进服在 T17/T22 通过 Electron 验证。
  - 实施：测试使用临时目录、本地 HTTP fixture、受控 `SpawnLike`，未新增 CLI。
  - 证据：`tests/provision.test.ts`、`tests/launch.test.ts`、`tests/java.test.ts` 共 46 项通过；覆盖空目录安装、Java 选择、参数生成、安全错误。
  - 未验证：真实安装与进服留给 T17/T22。

## P3 · 整合包、任务与实例

- [x] T11 实现 `.mrpack` 索引与 overrides 解析。对应 US-012 / FR-16～FR-25 客户端部分；验证客户端文件选择、格式版本、哈希、依赖及覆盖次序，测试路径穿越、链接、大小写冲突、解压超限和不支持加载器。依赖 T04、T06、T08。
  - 实施：`src/core/pack/mrpack.ts`、`src/core/fs/extract.ts`（zip/tar 路径安全与大小限制）。
  - 证据：`tests/mrpack.test.ts` 36 项通过：索引/schema/加载器/hash/env 校验、客户端文件选择、覆盖层合并与优先级、路径穿越/符号链接/大小写冲突/大小限制、跨层仅大小写不同的路径拒绝、Fabric mod ID 读取与重复检测。
  - 未验证：真实 Modrinth 包样本。

- [ ] T12 实现实例暂存、校验与原子提交。对应 US-012、US-014；只有完整实例可列出和启动，校验重复 Mod ID；用固定包校验锁定文件/21 个 Mod，用合成包验证失败、磁盘错误及提交窗口崩溃，旧实例和存档不变。依赖 T05、T11；真实包部分依赖 T02。
  - 实施：`src/core/instances/store.ts`、`src/core/pack/install.ts`：staging 目录、校验、目录重命名提交、失败清理、实例记录。
  - 证据：`tests/install.test.ts` 15 项通过：端到端安装、overrides、servers.dat、原子提交、可选文件、哈希失败/取消/中断不提交、路径冲突/穿越/重复 Mod ID 拒绝、旧文件保留、提交阶段只读目录返回 `IO_ERROR` 且不留下暂存实例；提交已落盘但任务未更新的恢复对账由 `tests/tasks.test.ts` 覆盖；`tests/instances.test.ts` 9 项通过：列表仅含已提交且 ID 合法的目录并按时间倒序、损坏记录忽略、缺少提交标记或内容目录不可启动、空内容目录可启动、缺失/非法 ID 返回 `INSTANCE_NOT_FOUND`、记录 ID 不一致返回 `INSTANCE_INVALID`。
  - 未完成：固定 8.1.0 包与 21 个 Mod 清单校验（T02 物料缺失）。保持未勾选。

- [x] T13 实现任务注册、去重、进度、取消、重试与中断恢复。对应 US-013～US-015 / FR-16～FR-19；覆盖重复请求、不同包不误合并、提交临界区取消和应用重启修正结果，复用已校验缓存。依赖 T06、T12。
  - 实施：`src/core/tasks/manager.ts`：任务快照/订阅、revision、dedupeKey、取消、重试、持久化与重启恢复。
  - 证据：`tests/tasks.test.ts` 11 项通过：去重仅限活动任务、不同 dedupeKey 并行、进度/来源/revision 订阅、取消状态、取消竞态保留成功结果、重试 failed/cancelled、恢复中断与损坏记录、关闭后拒绝创建。
  - 未验证：Electron 重启后的真实任务恢复（属 T22）。

- [ ] T14 实现固定包一键安装与服务器首次预置。对应 US-008、US-013；远程包校验 SHA-256 后复用本地链路，缺可信配置时提示本地导入；验证已有空 `servers.dat` 仍保留，新文件条目可在目标游戏读取。依赖 T02、T12、T13。
  - 实施：`src/main/services/application.ts` 固定包任务要求 `url+sha256`，否则 `NOT_CONFIGURED`；`src/core/install/serversDat.ts` 生成 gzip NBT。
  - 证据：`tests/install.test.ts` 与 `tests/onboarding.test.ts` 覆盖 servers.dat 创建/保留/空列表；`tests/provision.test.ts` 覆盖远端下载链路。
  - 未完成：真实固定包配置、目标游戏实际读取服务器列表。保持未勾选。

## P4 · 账号与真实启动

- [x] T15 实现社团 AuthService 与角色选择。对应 US-002 / FR-3；覆盖登录、恢复、验证/刷新、退出、无角色、多角色、错误密码和网络失败，令牌不进入 DTO、日志或参数输出。依赖 T01、T04、T10。
  - 实施：`src/core/auth/yggdrasil.ts`、`src/core/auth/service.ts`：登录/验证/刷新/登出、角色选择、凭据存储接口、内存降级。
  - 证据：`tests/auth.test.ts` 23 项通过：请求体、刷新、单角色自动选择、无角色/多角色 `AUTH_PROFILE_REQUIRED`、角色校验、恢复/刷新/清除、存储失败降级、注销、网络/契约/超时错误映射；`SessionSummary` 不含令牌，测试断言持久化对象不含密码。
  - 未验证：真实皮肤站账号与网络（T17）。

- [ ] T16 实现桌面安全凭据适配及内存降级。对应 US-002；真实 Electron 环境验证可用后端、不可用/不安全后端、保存失败、退出清理。依赖 T15。
  - 实施：`src/main/adapters/credentials.ts`：`safeStorage` 加密文件、`basic_text` 拒绝、0600 权限、schema/损坏文件忽略。
  - 证据：`tests/credentials.test.ts` 5 项通过（mock `safeStorage`）：不可用返回 null、Linux `basic_text` 拒绝、仅加密载荷落盘、权限 0600、损坏/版本不符忽略、安全存储变为不可用时工厂返回 null 并可删除遗留加密文件。
  - 真实 Electron 追加验证：以 `app.setName('xauatmcl')` 的 Electron 44.12.1 进程加载编译后的真实适配器，`isEncryptionAvailable()` 为 true；合成会话保存后文件权限 `600`、原文不含令牌、schema 为 1，`load()` 字段一致；损坏载荷返回 undefined；只读目录保存返回 `EACCES` 且既有文件保留；`clear()` 后文件为 `ENOENT`；两次独立应用启动验证保存后可恢复（令牌一致）并在第二次启动清理成功。
  - 未完成：真实环境“不可用/不安全后端”无法在本机复现（仅 mock 覆盖），退出路径清理未单独实测。保持未勾选。

- [ ] T17 接入可信 authlib-injector 并完成 Windows x64 冷装进服。对应 US-002、US-008、US-012～US-015、US-031；固定包清单校验后登录测试账号进入主城，记录 Java/游戏/包/启动耗时与多人列表。依赖 T02、T09、T10、T14～T16、T18 的最小登录/安装/启动接口及无样式验证入口；T18 增量交付，不依赖本项完成。
  - 阻塞：缺 authlib-injector 可信 URL/SHA-256、固定 8.1.0 包、测试账号、Windows x64 环境。代码侧 agent 解析要求 `version+url+sha256` 并校验摘要（`src/main/services/application.ts`）。保持未勾选。

## P5 · Electron 业务桥接与支持能力

- [x] T18 实现 main 应用服务、具体 IPC 和 preload 声明。对应本轮纳入故事的桌面业务部分；替换空 `api` 与演示通道，验证 sender、参数、路径引用和受控外链，renderer 不可获取凭据/任意系统权限。依赖 T13～T16，按方法组增量接入。
  - 实施：`src/main/services/application.ts`、`src/main/ipc/register.ts`、`src/shared/ipc.ts`、`src/preload/index.ts`、`src/preload/index.d.ts`；`src/main/index.ts` 启用 sandbox/contextIsolation、禁用 nodeIntegration、拒绝 window.open/webview/越权导航。
  - 证据：`tests/ipc.test.ts` 4 项通过：全部通道注册/释放、非法 ID/link/登录/设置 patch 拒绝且不调用服务、伪造 sender/subframe 拒绝、合法参数透传与业务错误包装；preload 仅暴露类型化 `window.api`，无令牌/任意 shell 接口；Electron 冒烟中 `window.api` 十组接口可用，`app.getInfo/settings.get/onboarding.getStatus/tasks.list/instances.list/game.getRun` 均返回 `ok`，非法 patch 与非法外链返回 `INVALID_INPUT`。
  - 未验证：文件对话框等真实窗口交互（T22）。

- [ ] T19 实现 renderer 业务调用与任务/进程状态同步。对应 US-014、US-015；通过 revision、快照和订阅处理重载、终态竞态及卸载，返回明确加载/失败状态；不改 CSS 和产品页面布局。依赖 T18。
  - 实施：`src/renderer/src/features/useIpcQuery.ts`、`useIpcAction.ts`、`useTaskFeed.ts`、`useGameRun.ts`、`useLauncherQueries.ts`、`src/renderer/src/components/BusinessConsole.tsx`；订阅先于快照并按 revision 去重，卸载取消订阅。
  - 已验证：Electron 冒烟中 renderer 成功渲染验证入口，查询状态、错误与设置写入经真实 IPC 往返；CDP `Page.reload` 后重新建立并卸载任务订阅，任务/实例/游戏/引导查询恢复 `ok`，页面重新渲染。
  - 自动化测试：新增 `@testing-library/react`、`@testing-library/dom`、`jsdom`（devDependencies）与 `tests/renderer/hooks.test.ts` 6 项通过：任务快照与订阅暂存合并、revision 去重与排序、reload 重建订阅、卸载释放订阅、游戏运行状态只增不减且忽略旧运行、查询成功/失败与重试、动作 pending/错误清理；`tsconfig.web.json` 纳入 renderer 测试，`tsconfig.node.json` 排除该目录。
  - 修复：renderer 错误文案此前拼接原始 `nextActions` 代码，现改用 `NEXT_ACTION_LABELS` 输出中文动作。
  - 未完成：任务/游戏终态竞态实机验证。保持未勾选。

- [x] T20 实现引导状态、设置、版本信息与固定帮助链接。对应 US-001、US-005、US-007、US-009、US-010 非公告部分；状态由真实服务推导，人工注册单独确认，重开引导不重置已安装内容，中文错误映射齐全。依赖 T04、T07、T15、T18。
  - 实施：`src/core/onboarding.ts` 由 Java/会话/实例/人工确认实时推导，不持久化引导进度；设置与版本信息经 ApplicationService/IPC 提供；固定链接白名单见 `src/shared/config.ts` 与 `src/main/ipc/register.ts`。
  - 证据：`tests/onboarding.test.ts` 8 项通过（全部状态组合、空角色视为未登录）、`tests/settings.test.ts` 14 项、`tests/ipc.test.ts` 链接白名单；`src/shared/errors.ts` 覆盖全部错误码中文消息与下一步动作；Electron 冒烟中真实服务返回四步状态（Java complete、注册 manual-confirm、登录/实例 pending），设置默认值与 0600 持久化均通过真实 IPC。
  - 未验证：Electron 内逐控件交互（T22）。

- [ ] T21 实现诊断事件、脱敏日志和受控导出。对应 US-015、US-031；从 T06 起增量接入日志，最终以合成令牌验证认证、下载 URL、启动摘要、进程输出、错误及导出全部出口，真实保存对话框与取消通过。依赖 T09、T13、T15、T18。
  - 实施：`src/core/diagnostics/logger.ts`、`redact.ts`、`export.ts`；`src/main/adapters/dialogs.ts` 导出 0600 文件。
  - 证据：`tests/diagnostics.test.ts` 11 项通过：JSON/键值/JVM/bearer/URL 凭据脱敏、数组与深度截断、日志保留上限、日志目录失败不抛出、合成 settings/error/output 导出脱敏、报告上限、多字节截断；`tests/dialogs.test.ts` 6 项通过：文件选择取消/非 mrpack/多选拒绝、诊断保存取消与默认文件名、退出确认仅响应“退出”。
  - 未完成：真实 Electron 保存对话框与用户取消。保持未勾选。

- [ ] T22 完成 Electron 实际业务验证。对应 US-002、US-007、US-012～US-015；用最小无样式入口验证本地选择、安装重复请求、renderer 重载、取消重试、游戏退出及应用退出清理，验证桌面调用独立核心完成完整业务链路。依赖 T17～T21。
  - 已验证部分：Electron 冒烟完成启动、preload/IPC 查询、设置写入、非法参数拒绝、单实例与优雅退出（日志 `app.shutdown`，activeGames 0）。
  - 阻塞：尚未完成文件选择、真实登录/凭据后端、任务取消重试、游戏启动/退出与 renderer 重载验收。保持未勾选。

## P6 · 启动器版本更新

- [ ] T23 实现更新客户端契约归一与状态机。对应 US-003 / FR-4～FR-6、FR-11 客户端部分；基于确认响应校验版本、系统、架构、摘要和格式，覆盖开发版禁用、无配置、404、损坏响应及无匹配产物。依赖 T02、T04；外部 schema 未确认时保持待联调。
  - 实施：`src/core/update/client.ts`：HTTP provider、版本比较、平台/架构归一、产物匹配、sha256 下载校验、开发版/未配置禁用。
  - 证据：`tests/update.test.ts` 32 项通过：版本比较、开发版/开关/配置禁用、HTTP 失败、包裹式 manifest、darwin/arm64 别名、重复平台、版本不符、无匹配、无效 size、下载摘要校验、zip 命名、篡改拒绝、无效元数据不发请求。
  - 已验证部分：Electron 冒烟中 `updates.check()` 在开发构建返回 `disabled`（`development-build`），不发起网络请求。
  - 未完成：真实 Downloader 响应 schema 未确认。保持未勾选。

- [ ] T24 实现可信更新下载与手动入口并接入 IPC。对应 US-003；校验临时下载后再开放产物，验证失败不影响游戏；用真实 Downloader 查询/下载补证据，不启用未验证自动安装或发布上传。依赖 T06、T18、T23。
  - 实施：`UpdateClient.download` 临时文件 + sha256 校验后暴露 `openDownload`；IPC `updatesCheck/updatesDownload/updatesOpenDownload` 已注册。
  - 证据：`tests/update.test.ts` 下载/校验用例、`tests/ipc.test.ts` 手动入口参数校验。
  - 未完成：真实 Downloader 查询/下载联调；未启用自动安装或上传。保持未勾选。

## P7 · 综合验证与交接

- [x] T25 完成静态与风险行为检查。执行实际新增的业务测试命令、`pnpm check`、`pnpm build`，记录输出及环境，确认 core 不依赖 Electron/React、新目录纳入检查。依赖前述代码任务；每阶段也执行适用检查。
  - 证据：`pnpm test` 19 文件 269 用例通过；`pnpm check` exit 0；`pnpm build` exit 0；`tests/core-boundary.test.ts` 3 项通过。命令、环境与限制记录于本文件「本地验证基线」及 `docs/development/verification.md`。
  - 未验证：以上仅证明本地静态与行为，不代表 Electron、真实上游或进服。

- [ ] T26 完成平台与网络矩阵。Windows x64、macOS arm64、选定 Linux x64 记录空目录安装、真实认证/进服、官方/镜像、暖缓存、错误诊断与服务器条目；没有环境的项保持未执行。依赖 T17、T22、T25。
  - 未执行：仅本地 macOS arm64 运行测试；Windows x64、Linux x64、真实网络与进服无环境。保持未勾选。

- [ ] T27 整理许可、开发文档与交接证据。对应 US-006、US-031；记录依赖/Java/代理/包内容来源与许可、核心测试与桌面操作、mock 范围、外部阻塞、已验证平台和性能数据，说明更新服务实际完成程度。依赖 T24～T26；缺外部条件可交阶段记录但不勾选最终完成。
  - 已交付：本文件逐项记录代码、命令、结果、mock 范围与阻塞；`docs/development/verification.md` 说明 `pnpm test` 边界。
  - 依赖许可快照（2026-12-07，`pnpm licenses list --prod --json` exit 0）：MIT 34 项（含 `@xmcl/core`、`@xmcl/installer`、`@xmcl/unzip`、`yauzl`、`electron`）、Apache-2.0 10 项、BSD-2-Clause 7 项、ISC 4 项（含 `tar`）、BlueOak-1.0.0 4 项；`@xmcl/unzip@2.2.0` 为 MIT 并应用本地 patch。
  - 未完成：Java 25、authlib-injector、固定包内容的来源与许可未取得；未生成或随产物分发许可证文本，Electron/Chromium 第三方许可清单未整理；真实物料来源与实机性能数据未完成。保持未勾选。

- [ ] T28 按完整证据复核 PRD 验收项。仅业务部分通过的共享故事继续未完成，UI、公告、云包、发布与两版本更新另行验收；不以编译、进程创建或 mock 成功代替真实入服。依赖 T27。
  - 未执行：未更新 PRD 勾选项；真实进服、UI、公告、云包与发布未验收。保持未勾选。

## 本次实施记录

- 已阅读项目指南、PRD、开发/验证流程、应用骨架、Package 配置与 Downloader 接入说明。
- 新增独立游戏核心 `src/core`、共享 DTO/错误/IPC 契约、main 服务与适配器、类型化 preload、renderer 业务调用层与无样式验证入口；未新增 CLI，未修改产品视觉样式。
- 修复 `@xmcl/unzip@2.2.0` 发布包入口缺陷并补充真实 `@xmcl/core` 集成测试；当前 `pnpm test` 19 文件 269 项、`pnpm check`、`pnpm build` 均通过。
- 复核阶段加固：并发下载共享缓存键使用独立临时文件并原子发布；实例锁记录游戏 pid 以判断跨启动器重启的存活；实例可启动性要求提交标记与内容目录同时存在；设置更新串行化并拒绝相对 Java 路径；启动优先显式 Java 选择并回退实例安装时记录；托管 Java 任务创建前解析运行时分发；安装成功后刷新设置缓存；整合包覆盖层拒绝跨层大小写冲突；元数据请求停滞按超时失败；安全存储不可用时清理遗留加密文件；renderer 错误动作改用中文标签并新增 hook 自动化测试。以上均有对应本地测试或实现记录。
- 服务器预置、认证、下载、Java、启动、整合包、任务、诊断与更新均已实现本地可测部分；真实物料、测试账号、Electron 实机、Windows x64 进服、Downloader 联调与 PRD 验收未完成，相关任务保持未勾选。
- 没有额外授权，未提交、推送、创建 PR 或发布。
