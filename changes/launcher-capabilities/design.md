# 启动器能力扩展 · Design

状态：建议设计，未实施。范围与验收以 [Spec](spec.md) 为准，顺序见 [Plan](plan.md)，执行记录见 [Task](task.md)，验证见 [Test](test.md)。

## 1. 架构与模块

保留 Electron + TypeScript + React + Vite。通过真实纵向功能逐步拆分当前 ApplicationService 的编排职责，不做无关重构。下列是拟新增模块，不代表已有目录，也不要求预先创建空文件。

| 层             | 拟扩展位置                                                                      | 职责                                                |
| -------------- | ------------------------------------------------------------------------------- | --------------------------------------------------- |
| core           | `instances/roots.ts`、`operations.ts`、`backup.ts`、`content.ts`                | 目录注册、复制导入、备份恢复、受控内容操作          |
| core           | `resources/providers/`、`catalog.ts`、`resolve.ts`、`install.ts`、`lockfile.ts` | 统一资源提供方、依赖图、安装事务、来源记录          |
| core           | `pack/curseforge.ts`                                                            | CF 包清单归一化，接入既有包安装编排                 |
| core           | `auth/providers/`、`accounts.ts`                                                | Yggdrasil/Microsoft 会话与启动身份                  |
| core           | `diagnostics/rules.ts`、`analyze.ts`、`repair.ts`                               | 有界分析、结构化建议和修复计划                      |
| core           | `network/`、`storage/`                                                          | 代理/请求策略、全局下载预算、统计/清理/迁移         |
| main           | `adapters/environment.ts`、服务组合与 IPC                                       | 环境配置、safeStorage、目录选择、浏览器、凭据与权限 |
| shared/preload | DTO、通道、声明、桥接                                                           | 参数白名单、有限查询结果、任务订阅                  |
| renderer       | 实例详情、资源浏览、账号管理、诊断中心、下载/存储设置                           | 操作预览、确认、进度、错误恢复与无障碍交互          |

网络/磁盘/进程都作为可注入依赖；core 不引用 Electron/React。所有长任务复用 tasks，不在组件卸载时丢失。IPC 延续 `IpcResult<T>`，新增错误同步中文文案与调用方。

## 2. 数据模型与迁移

### 2.1 根目录与实例

建议 `roots.json` 保存版本、rootId、主进程登记的规范化真实路径、用途和状态；renderer 只能引用 rootId。默认根由现有 userData 路径登记。拒绝重叠根、根路径别名、指向 userData 本身/系统目录的危险目标，Windows 同卷大小写按文件系统规则处理。根离线不删除登记，也不创建替代目录。

实例记录建议升为 schema 3，增加 `rootId`、`preferences`、`accountRef`；物理目录仍由根和 UUID 推导，记录中的旧 directory 不作为任意文件访问授权。保留实际 loader.versionId 与 Java 模式。schema 1 先走现有迁移，再迁到 3；未知较新 schema 只提示升级，不覆盖。凭据身份暂时无法映射时清除失效偏好并提示选择。

rootId 注册、实例提交和索引变更采用版本化记录和恢复日志；列表以完整提交标记为准。显示名仅改元数据。已有外部实例导入先读取版本继承链、加载器及必要文件，生成预览；不复制其他启动器账号、程序与未知脚本，不执行扫描所得可执行文件。

### 2.2 资源来源与任务

每实例独立 `resource-lock.json`：schema、revision、provider、projectId、versionId/fileId、资源种类、相对路径、上游哈希、大小、依赖边、安装时间和本地 SHA-256。只有 SHA-1 的上游文件仍按可信 SHA-1 校验，同时记录本地 SHA-256；fingerprint 仅辅助识别。文件名不能用作身份。

资源计划包括 planId、实例 revision、提供方/版本、依赖、下载元数据快照、冲突/限制、预计空间和过期时间；原始下载 URL、请求头和密钥由 main 持有。UI 获得可展示的摘要，提交时重读实例 revision、提供方限制和目标文件哈希，过期计划重新生成，不能直接信任 renderer 回传的计划内容。

任务持久化仅记录可重建的资源 ID、实例/根引用、网络策略的非敏感部分和事务阶段，不保存 key、密码、access/refresh token 或代理密码。重启后以当时可用凭据重新获取下载地址，无法恢复则进入“需要操作”，不无限重试。

### 2.3 账号

建议本地 accountId 使用随机 UUID，去重键为 providerId + issuerId + 远端账户标识；Yggdrasil 的账号身份与角色 UUID 分离。issuerId 由规范化 HTTPS 根定义，endpoint 变化视为新 issuer。界面 DTO 只含账号显示名、角色、有效性、存储状态，不含授权凭据。

现有加密账号载荷迁移至带提供方的版本化 envelope，原有账号全部归入社团 issuer，保持选中角色；迁移原子写入且失败不丢原载荷。Microsoft refresh token 和 Yggdrasil token 分提供方存储；safeStorage 不可用时只存在内存。旧 token 派生 accountKey 不再暴露为新持久身份，兼容旧入口直到调用方迁移完毕。

### 2.4 设置

settings schema 升级：download 增加 concurrency、bandwidthKiB、timeout、retry、proxyRef；storage 增加保留期/自动清理开关；实例 preferences 保存内存/窗口覆盖。升级保留现有下载源、Java 和内存，非法值拒绝且不覆盖旧配置。路径存主进程注册表，代理秘密存凭据适配器，环境 key 不写入 settings。

## 3. 文件事务、锁与恢复

统一操作顺序：全局维护锁 → rootId 排序的根锁 → UUID 排序的实例操作锁 → 记录锁 → 内容哈希排序的缓存锁。只获取所需锁，禁止逆序升级；等待可取消并有上限。迁移/清理持全局维护锁，调度器禁止新任务，并确认后台进程、游戏和下载已停止；不得靠启动器退出推断游戏已退出。

根内 staging 与实例目标处于同卷。资源写入用事务日志记录 planned/staged/committing/committed；下载在持实例写锁前完成，提交时持锁复核 revision 与文件，旧文件进入受控备份。多文件提交不是天然原子：日志列出每一步与摘要，重启必须先完成恢复/回退，再允许启动，清单最后提交。不能在提交一半时宣告成功或开放实例。取消在提交前生效，提交临界区延迟取消并报告最终结果。

复制/备份不与游戏运行并发，逐文件防链接逃逸，归档设文件数/总大小/单文件上限，流式处理，拒绝路径穿越及仅大小写冲突。归档先写临时文件并校验，完成后发布。跨盘迁移先写目标副本与清单，核验摘要后原子切换 roots 注册表；日志记录旧/新根及提交点，旧根保留为只读恢复来源，失败不清空源。中断发生在切换前使用旧根，切换后使用新根；模糊状态需恢复处理，不同时开放两份写入。

## 4. 资源提供方与网络

Provider 接口建议：capabilities、search、getProject、listVersions、getVersion、resolveFile；返回统一资源类型和明确限制，同时保留 provider 扩展字段。CF/Modrinth ID 不互换，分页游标携带提供方与筛选摘要，不强行合并不一致的计数。用已验证游戏/加载器标签生成筛选，服务端与本地兼容性再核对。

CurseForge 使用官方 API 的 x-api-key 头，分页上限、分类和 loader 枚举按官方契约映射。处理 401/403/404/429/5xx，遵守 Retry-After，有限指数退避；非幂等请求不通用重试。Modrinth 设置可识别的 User-Agent，遵守其限流头。缓存按 provider、API 版本和筛选隔离，建议列表 TTL 10 分钟、版本 TTL 5 分钟（可调整）；不缓存鉴权失败或认证响应，不把过期地址写为永久下载依据。

依赖解析对 required/optional/incompatible/embedded 等关系逐项映射，嵌入依赖不重复安装；限制图深度/节点数，报告环及无法唯一选版的节点。不同提供方的同名资源不自动替代。Mod 提交前复用既有元数据/重复 ID 检查，材质包与光影分别验证包结构和已知兼容信息。服务端专用资源不安装到客户端。

包下载走既有强哈希门槛；CF manifest.zip 的每个文件从对应 API 元数据取得可信摘要，不因 ZIP 自带文件名而跳过校验；受限缺件以待补充状态保存，UI 选择文件后由 main 校验。CF 包转换成内部计划，不输出伪造标准 mrpack 字段。

API、图标、下载 URL 和重定向均使用协议/主机/解析 IP 校验，防止回环、私网、metadata 地址与 DNS 重绑定；生产文件源限明确验证的 HTTPS/CDN，测试通过注入传输访问本地 fixture。自定义认证与可信源列表互相独立。鉴权头不跟随跨源重定向或发送给 CDN。外部描述默认纯文本，必须显示 HTML 时先消毒并阻断脚本与非预期导航。

## 5. `.env` 与密钥生命周期

```dotenv
# 未来 .env.example 的示例，仅占位；不是实际密钥。
CURSEFORGE_API_KEY=replace-with-your-local-key
MICROSOFT_CLIENT_ID=replace-with-this-project-public-client-id
```

main 在服务创建前显式加载允许的变量（Node 24 的环境文件 API 或经验证的解析器），不依赖 Vite 自动加载，更不能用 `VITE_`、`MAIN_VITE_` 前缀或 define 把 key 内联进构建。建议优先级：进程环境 > 指定外部文件 > 开发根 `.env`；空值与缺失均视为未配置，文件解析失败返回安全配置错误。只读白名单变量，不将文件内容交给 renderer。

开发模式从已知项目根读取 `.env`；打包后从 `userData/config/.env` 或启动环境中显式指定的绝对文件读取，不从任意 cwd/实例包中搜寻。`.env`/`.env.*` 已被 gitignore 排除，未来模板仅包含占位值；electron-builder 需要验证所有秘密文件均被排除。外部 `.env` 建议仅当前用户可读，诊断只返回“已配置/缺失/无效”，禁止输出值、长度或头尾片段。

生产直连要求操作者在本地配置自己的 key。把团队 key 写进安装包、asar、源码、CI 构建常量或“加密文件”都不能保证对安装者保密。团队统一服务如成为发行要求，另建服务端代理：key 只留服务端 `.env`，固定 API 范围、鉴权、限流、配额与响应校验后才能开启；本轮不假设代理已存在，不阻塞 Modrinth/本地能力先交付。

日志脱敏扩展到 x-api-key、Authorization、Cookie、refresh token、设备码、代理凭据与 URL 敏感查询参数；请求异常对象不能直接序列化。启动环境文件不复制到实例备份、迁移清单或发行物。

## 6. 认证与启动

AuthenticationProvider 接口建议 beginLogin/cancelLogin/refresh/validate/logout/resolveLaunchIdentity；短密码登录仅适用于 Yggdrasil，Microsoft 不接收密码。设备码流程返回 UI 可显示的 userCode、已校验 verificationUri、到期时间与 operationId；deviceCode 保留在 main。轮询遵守 interval、slow_down、到期/取消，窗口关闭或应用退出释放请求。拒绝把设备码写入持久任务/诊断。

Microsoft client ID 为公开配置，client secret 不适用于桌面 public client。scope、tenant 与 Xbox/Minecraft 接口可用性须在 P0 用本项目应用实验确认；优先评估现有 XMCL 认证包的兼容性及许可，再决定是否引入，当前未依赖 `@xmcl/user`，不能假定可直接调用。官方 OAuth 文档只证明授权协议，不证明 Minecraft 接入资格。

会话刷新按 accountId 去重，切换/删除递增会话 revision，迟到响应不能覆盖新选择。启动时冻结明确的身份快照，刷新失效必须重新登录；Microsoft 获取 Java profile/有效权益后启动，Yggdrasil 根据 issuer 构造 agent 参数，凭据不进入运行 DTO/任务/诊断。动态 issuer URL 同时用于对应纹理下载的受控验证，不沿用社团地址假设。

## 7. 诊断与修复

规则输入为脱敏结构化环境与有界日志，不在 renderer 运行正则。建议每次最多读取 2 MiB/5000 行，文件读取和分析超时，正则须避免灾难回溯；真实值由实验调整。结果包含 ruleId/version、category、confidence、证据行、建议动作及限制，允许多个原因并存，未知时保持未知。

修复计划绑定 instanceId/revision/runId、目标哈希和允许的 action 枚举，运行中拒绝改文件。UI 只能请求 actionId，不能提交 shell、任意 URL 或路径。计划提交前复核，重新下载只针对受管清单，停用 Mod 必须选择文件并展示依赖风险。驱动/OpenGL 建议只打开明确官方帮助，不下载执行驱动程序。repair 完成后重新校验并显示“已验证/仍失败/需要再次启动”，不自动反复启动游戏。

## 8. 下载与存储

NetworkPolicyAdapter 覆盖 core 的 fetch 与 XMCL 下载路径；实施时逐项清点调用点，不能只给新资源接口加代理。代理支持先锁定 HTTP CONNECT/HTTP(S) 代理并用真实包验证；SOCKS 后续处理。代理凭据按 proxyRef 从 main 适配器取得，连接异常与普通上游故障区分。

DownloadScheduler 统一发放全局 worker 和带宽令牌，取消释放预算，各任务公平排队；仅在单个 downloadFiles 内设 concurrency 无法满足全局限制。速度限制按网络读取字节计算，重试也计入；磁盘缓存命中不计带宽。来源策略只应用于明确映射的游戏源，不把带 key 的 CF API 请求转发到游戏镜像。

StorageService 扫描时排除符号链接、不跟随越界挂载，返回分类大小、完成度和取消状态；硬链接按文件标识去重，空间回收给估计值。安装空间包含归档、解压、暂存、新旧资源备份和安全余量；未知展开比例用上限或明确提示，不只比较下载大小。

清理采用 previewId + 清单 revision + 过期时间；执行取得维护锁并重新扫描引用，新增引用使计划失效。受管 Java/agent 需同时查实例、活跃进程、安装任务引用；无法确认无引用则保留。回收站/隔离目录设置保留期，统计其实际占用，预览不能将“移至隔离”宣称为立即释放空间。

## 9. 拟新增 IPC 与交互

| API 组          | 建议方法（非已有接口承诺）                                                                                       | 权限与结果                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| roots           | list、chooseAndRegister、scanImport、planMigration、migrate                                                      | 路径由系统选择；导入/迁移返回任务   |
| instances       | rename、copy、backup、restore、updatePreferences                                                                 | ID/受控选项；长任务可取消与恢复     |
| instanceContent | listWorlds、backupWorld、restoreWorld、listScreenshots、exportScreenshot、listServers、updateServer、queryServer | 相对条目 ID，不传绝对路径；写入互斥 |
| resources       | capabilities、search、getProject、listVersions、planInstall、commitInstall、checkUpdates                         | 只传 provider/资源 ID；安装复核计划 |
| auth            | listProviders、addIssuer、removeIssuer、beginLogin、cancelLogin、selectAccount                                   | 独立 operationId，非敏感状态订阅    |
| diagnostics     | analyze、planRepair、applyRepair                                                                                 | 受控 actionId；修复返回任务         |
| storage         | usage、planCleanup、cleanup                                                                                      | 过期计划拒绝；清理与任务互斥        |

同步维护 `shared/ipc.ts`、`shared/dto.ts`、`main/ipc/register.ts`、preload 实现/声明、renderer 与 previewMock；保留 sender/subframe 检查。列表分页、有界尺寸、ID/枚举严格校验。UI 的 `.env` 提示只解释配置缺失与入口，不显示 key。实例页增加存档/截图/服务器，独立资源页绑定目标实例，设置页区分下载与存储，账号面板展示提供方，游戏失败入口展示可执行建议。

## 10. 外部依据与实验边界

2026-12-12 阅读以下公开资料；实现时重新验证契约与许可，不固定复用 SJMCL 代码。

- [CurseForge REST API](https://docs.curseforge.com/rest-api/)：鉴权、分页、文件与依赖信息。
- [CurseForge 分发开关](https://support.curseforge.com/support/solutions/articles/9000207877)：第三方分发限制需保留。
- [Modrinth API](https://docs.modrinth.com/api/)：请求标识、限流与资源接口。
- [Microsoft 设备码授权](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code)：轮询、到期和取消语义；Xbox/Minecraft 另行验证。
- [SJMCL 实例服务](https://github.com/UNIkeEN/SJMCL/blob/main/src/services/instance.ts)、[诊断规则](https://github.com/UNIkeEN/SJMCL/blob/main/src/utils/game-error.ts)：能力参考，当前方案独立设计；若实际复用代码，先记录来源许可并调整分发义务。
