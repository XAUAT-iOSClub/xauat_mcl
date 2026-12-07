# 启动器业务层 · Design

状态：技术设计已按本地实现落地（2026-12-07）；模块与测试证据见 [Task](task.md)，真实环境验收未完成。范围与验收依据见 [Spec](spec.md)。

## 1. 模块依赖

```text
React 业务状态 → preload 具体 API → main 应用服务 → core
                                            ↓
                                  凭据/对话框/更新

自动化测试 → core（不依赖 Electron）
```

| 拟新增路径                   | 责任与约束                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| `src/core/`                  | 纯 Node/TypeScript：版本、Java、下载、包解析、实例、启动、任务基础能力；禁止导入 Electron 和 React |
| `src/shared/`                | JSON 可序列化 DTO、错误码、IPC 输入校验规则；不得引入 Node/Electron 运行时进入 renderer            |
| `src/main/services/`         | 应用任务注册、账号会话、引导、设置、更新与诊断；通过端口给 core 注入凭据等平台能力                 |
| `src/main/adapters/`         | Electron 凭据、系统对话框、受控外链与应用版本/平台信息适配                                         |
| `src/main/ipc/`              | 注册明确通道、验证调用来源与参数、执行权限边界、返回 DTO                                           |
| `src/preload/`               | `window.api` 的类型化方法与事件订阅；同步更新实现和 `index.d.ts`                                   |
| `src/renderer/src/features/` | 可供后续页面使用的业务调用、状态同步与错误映射；不改 CSS 和页面布局                                |

按真实纵向任务逐步建立目录，不先创建所有空服务。新增 core/shared 后同步调整 TypeScript include、构建入口和测试配置；保留 `@renderer` 别名，不引入参考项目的 Tauri/Rust/Next.js 结构。

## 2. 数据目录与模型

由桌面主进程解析应用数据根并注入核心；自动化测试注入独立临时目录。数据采用以下布局和版本化 schema：

```text
<dataRoot>/
  settings.json
  instances/<instanceId>/instance.json + .minecraft/
  staging/<operationId>/
  cache/game/ + downloads/ + runtimes/ + agents/
  tasks/<taskId>.json
  logs/
```

- 应用标识与正式数据根须在首次产品写入前确认；不把模板 `com.electron` 当作最终值，不自动迁移参考项目数据。
- `InstanceRecord`：`schemaVersion`、`id`、名称、相对目录、Minecraft/Fabric 版本、Java 选择、`source`、创建时间。`source` 区分本地包与固定包，可记录包版本和内容摘要；不引入云 `pack_ref`。
- `Settings`：下载策略、显式 Java 路径或托管运行时 ID、内存设置、上次选择实例及 schema 版本。公共配置含认证端点、预置服务器、固定包下载信息和更新服务配置；发布 Key 永不进入客户端。
- `TaskSnapshot`：任务 ID、类型、目标、状态、阶段、已完成/总字节或文件数、实际来源、安全错误、更新时间、单调递增 revision。总量未知时不伪造百分比。
- `SessionSummary`：账号 ID、可选角色、选中角色、会话有效性与持久化方式；不包含 access token、client token 或密码。
- JSON 先验证 schema 再读；写临时文件、刷盘后替换，并保留可诊断的损坏记录。路径由内部 ID 解析，外部输入不能决定实例目录。

## 3. 独立核心与第三方适配

优先验证 `@xmcl/core`、`@xmcl/installer` 的版本解析、文件安装、Fabric 与启动参数能力；`@xmcl/user` 仅为认证候选。正式引入前，在干净目录核对当前版本、Node/Electron 兼容、许可、元数据、平台架构、代理注入、进度取消与重试能力并锁入 pnpm。本文未核验线上 API，不依赖猜测的方法签名。

core 通过小范围端口隔离候选依赖：`VersionResolver`、`ArtifactInstaller`、`RuntimeProvider`、`AuthClient`、`ProcessRunner`。只有存在替换或测试需求的边界抽象，避免为每个函数创建接口。Java 发行方、镜像和 authlib-injector 来源在依赖验证阶段确定，不伪造可用下载地址。

公共下载计划描述逻辑文件、大小、期望摘要、来源候选及缓存键。镜像只重写已支持的 Mojang/游戏资源映射，不擅自改写任意 Mod 直链、认证请求或 Java 下载。自动策略采用有限超时与失败切换；默认首装来源通过目标网络测试确定。

## 4. 安装事务与任务生命周期

安装流水线：检查输入 → 读取包索引 → 解析游戏/加载器/Java → 下载并校验公共文件 → 下载包文件与解压 overrides → 检查客户端内容 → 首次服务器预置 → 校验实例 → 提交。

1. 本地文件通过系统选择得到主进程持有的文件引用；固定远程包来自可信公共配置，校验整包 SHA-256 后进入同一解析流程。
2. 校验 `modrinth.index.json` 格式、依赖及哈希，处理客户端 `required/optional/unsupported`；可选文件策略在安装前固定并记入计划，覆盖默认可启动配置。只支持本轮已验证的 Vanilla/Fabric 组合，不支持依赖明确报错。
3. 所有包路径归一化后检查目标根、Windows 盘符/UNC/保留名与大小写冲突；拒绝符号链接越界，限制解压数量、单文件及总大小。`overrides/` 与 `client-overrides/` 按已核实格式确定覆盖次序，个人存档等禁止内容不得进入正式社团包。
4. 同内容下载按摘要锁定和复用，临时文件校验通过后原子进入缓存。断网重试复用完整且已校验文件；部分文件仅在服务器支持且可验证时续传，否则重新下载。
5. 最终实例 ID 在主进程生成；实例数据与元数据在同文件系统 staging 中完整写入，提交以目录原子重命名为边界，已存在目标不覆盖。列表从有效已提交目录读取，避免另一个索引写入成为必需的二次提交。
6. 提交前取消删除当前暂存工作、保留有效缓存；进入提交临界区后不接受取消，返回当前状态。清理只针对当前操作拥有的路径，不删除共享或已提交数据。

任务状态：`queued → running → succeeded | failed | cancelled`；阶段另用 `resolving/downloading/verifying/installing/committing` 等表达。取消请求进入清理流程后才标记 `cancelled`。重试创建带 `retryOf` 的新任务，原终态保留。

活动任务按“操作类型 + 包摘要/固定来源版本 + 目标意图”去重，同一 UI 重复请求复用任务。实例锁保护启动和修改，共享缓存另设文件级锁。应用使用单实例机制，保护重复启动时的数据根访问；实现时验证异常退出后的陈旧锁回收，测试任务竞争与缓存并发写入。无需为命令行与桌面共享目录设计协议。

renderer 重载只重新订阅和拉取状态。应用崩溃后，下次启动将未完成任务记为 `failed`，错误为 `INTERRUPTED`，扫描提交目录与暂存标记后提供重试；不宣称跨应用重启无缝恢复网络请求。提交已成功但任务记录未更新时，以匹配安装标记的完整实例修正结果，避免重复提交。

## 5. Java、认证与启动

Java 检测覆盖用户选择路径、PATH 与受支持系统位置；执行 `java` 探测需超时，读取实际版本和架构。运行时选择同时考虑游戏元数据、PRD 首版目标及当前平台；不把所有未来版本硬编码为 Java 25。托管 Java 解压也使用路径限制和临时提交，不修改系统全局 Java。

认证由主进程侧 AuthService 编排登录、角色选择、验证/刷新和退出。底层使用已验证 Yggdrasil 契约，令牌只在服务和启动核心内部传递。多角色无选择时返回 `PROFILE_REQUIRED`，不得静默选错角色。主进程使用系统保护凭据能力，须探测后端是否真正安全；不安全或不可用时降级内存会话。密码只经具体登录接口传入认证服务，不保存，不进入日志或事件流。

启动顺序：检查已提交实例 → 校验 Java 与必要文件 → 校验/刷新选中会话 → 准备已校验 authlib-injector → 生成结构化参数 → `spawn`（不使用 shell）→ 采集脱敏日志与退出信息。进程句柄由核心/主进程持有，renderer 只收运行摘要。Quick Play 默认不启用，真实目标服务器验证后才开放；首次进服以预置服务器列表为可靠入口。

应用退出时若有安装任务，执行取消与清理；如有游戏进程，明确提示并按确认策略保留游戏或退出，不偷偷终止游戏。桌面重启时不凭 PID 单独认领或杀死旧进程，跨重启进程恢复在实现阶段验证进程身份和锁回收。

## 6. IPC 与 renderer 业务契约

拟议 `window.api` 方法组：

| 方法组             | 代表操作                                                  | 返回/事件                        |
| ------------------ | --------------------------------------------------------- | -------------------------------- |
| `settings` / `app` | `get`、`update`、`getInfo`、`openLink(linkId)`            | 设置、版本、允许的固定链接       |
| `java`             | `scan`、`select`、`install`                               | 候选列表、运行时信息或任务 ID    |
| `auth`             | `login`、`selectProfile`、`restore`、`logout`             | 无凭据的会话摘要                 |
| `instances`        | `list`、`get`、`importLocal`、`installFeatured`、`launch` | 实例信息、任务 ID 或运行 ID      |
| `tasks`            | `list`、`get`、`cancel`、`retry`、`subscribe`             | 快照与状态事件；订阅返回卸载函数 |
| `game`             | `getRun`、`subscribe`                                     | 脱敏运行状态、退出结果           |
| `onboarding`       | `getStatus`、`confirmManualStep`                          | 可重复查询的真实步骤状态         |
| `diagnostics`      | `export`                                                  | 系统保存对话框结果或安全错误     |
| `updates`          | `check`、`download`、`openDownload`                       | 更新状态、受验证的产物或下载任务 |

请求成功返回 DTO，失败返回 `BusinessError`：`code`、`stage`、安全上下文、`retryable`、允许的 `nextActions`，不序列化原始 Error。所有 IPC 运行时验证大小、枚举、路径引用和实例所有权，验证 sender/frame；renderer 不可传任意 shell 命令、任意目标写路径或任意外链。收敛演示用通用 IPC 与 `shell.openExternal(details.url)`，改为明确业务入口。

订阅与快照通过 revision 去重：先订阅并暂存事件，再查询快照，之后只应用较新 revision，避免重载时丢终态。renderer 卸载时释放订阅；main 不向已销毁窗口发送事件。renderer 业务层仅保存可显示状态，令牌不进入 React、localStorage 或事件流。

## 7. 更新、诊断与许可

更新只接 Downloader 的客户端查询边界。`UpdateProvider` 将真实响应归一成版本、说明、系统、架构、格式、大小、摘要与下载信息；真实 schema、频道和完整性字段待联调，不按文件名猜平台。开发版或缺配置返回 `disabled`，网络/契约异常返回 `unavailable`；二者均不阻断启动。

基础交付为查询与可信下载/手动安装入口；下载到临时文件，校验后提供。Windows/macOS 自动安装只有在签名、ZIP/更新元数据与平台安装机制确认后另行接入，Linux 采用 AppImage 手动更新。查询客户端绝不携带发布 API Key，不修改现有阻断式发布适配器。

日志采用结构化业务事件，记录任务 ID、阶段、来源和耗时；认证响应、完整启动参数、进程原始输出在持久化和转发前脱敏。导出再次过滤，附上应用/系统/Java/实例版本，排除凭据存储和用户存档，限制体积及保留期。测试应放入合成令牌验证所有输出出口。

新增依赖、Java、authlib-injector 及包内容来源分别记录许可；确认是否随包分发或运行时获取。声明生成和随产物交付与后续发布流程衔接，不能用依赖名称列表代替许可核对。
