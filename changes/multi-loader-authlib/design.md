# 多加载器与 authlib-injector · Design

状态：本机主链路实施完成（2026-12-07）；五类加载器、实例 Java、authlib-injector、IPC/UI、迁移与测试已落地，真实账号进服、Windows/Linux 与跨平台实机验收未完成。证据见 [Task](task.md)；接口、目录与实施顺序仍为设计建议，产品验收项未全部勾选。

阅读顺序：[Spec](spec.md) → [Design](design.md) → [Plan](plan.md) → [Task](task.md)。需求依据为 [PRD](../../docs/PRD.zh-Hans.md)。

## 1. 安装与启动架构

统一业务流程：

```text
整合包导入 / 创建实例
    → 标准化安装计划
    → 兼容性检查与 Java 解析
    → 原版游戏准备
    → 对应加载器安装适配器
    → Mod / overrides 安装与检查
    → 校验安装结果并提交实例
    → 按认证方式准备会话和注入器
    → 统一启动、进程跟踪与诊断
```

建议在 `src/core/loaders/` 维护实际用到的适配器，不提前创建空实现。适配器负责兼容性解析、安装 Java 要求、加载器安装及结果诊断；共用下载器、校验、缓存、锁、任务取消和进度机制。

安装结果至少包含加载器类型与版本、实际 `versionId`、游戏运行 Java 要求及安装文件校验信息。共用启动层使用 `@xmcl/core` 解析该版本，不自行拼接各加载器的主类和参数。

### 1.1 实例元数据与迁移

- 将加载器类型扩展为 Fabric、Forge、NeoForge、Quilt、LiteLoader 的判别联合。
- 新元数据增加实际安装的 `versionId`、Java 要求及必要的安装来源信息，并升级 schema。
- 兼容现有 schema 1：按旧 Fabric 规则推导版本 ID，检查本地游戏元数据后使用；迁移失败保留原记录并报告原因。
- 迁移通过原子写入和必要备份完成，禁止因读取失败删除实例或存档。
- 修改 DTO 时同步 preload 声明、IPC 参数校验、调用方和测试 fixture。

### 1.2 安装隔离与共享文件

实例在同一文件系统的暂存目录完成安装，再提交为可启动实例。失败或取消不得留下可误启动的实例记录。

公共文件可共享缓存，但加载器 profile、处理器产物应按完整版本组合隔离。并发安装需防止同一版本目录互相覆盖，只有校验成功的文件才能复用。Forge/NeoForge 处理器运行需提供 Java、工作目录、超时、取消、退出码与脱敏输出；取消时清理子进程及不完整产物。

不能将第三方安装器调用绕开当前下载源、完整性校验或任务管理。对上游缺少强校验值的物料，应在技术验证中确认可信校验来源并记录策略，不能拿下载后自行算出的哈希宣称已验证来源。

### 1.3 Java 与旧版本游戏

分别解析安装处理器 Java 和游戏运行 Java。优先使用游戏及加载器元数据；缺失时使用按版本验证过的兼容规则，不能统一回退到 Java 25。

受管目录允许多个 Java 主版本并存，实例可以选择自动、手动或受管运行时。自动选择按目标实例判断；手动路径也需检查版本及架构。旧版的架构模拟只有验证后才开放，不假定 Apple Silicon 能原生运行所有历史 natives。

当前资源准备拒绝 `virtual`、`map_to_resources` 等历史资源布局。LiteLoader 与旧 Forge 接入需验证这些布局、旧式启动参数、natives 和依赖下载，不能仅增加下拉选项。

### 1.4 Mod 检查

按适用年代识别 `fabric.mod.json`、`quilt.mod.json`、Forge 的 `mods.toml` / `mcmod.info`、NeoForge 对应元数据，以及 LiteLoader 的 `.litemod` / `litemod.json`。

检查路径、重复文件和可识别的重复 Mod ID。未知或不完整元数据标记为无法预检，不将合法的库 JAR 一律拒绝，也不宣称依赖一定兼容。Quilt 对 Fabric Mod 的兼容按具体版本验证，不承诺所有 Mod 通用。

### 1.5 依赖验证

优先复用锁定的 `@xmcl/core` 和 `@xmcl/installer`。当前安装包中存在 Forge、NeoForge、Quilt 相关能力，但与在线文档的导出名称不同，实施前必须核对本地类型、实际运行 API、取消行为和处理器执行方式。

LiteLoader 的依赖支持单独做技术验证；若当前版本不提供所需 API，再评估升级或独立适配，不依据在线文档直接假定已支持。依赖变更只维护 pnpm 锁文件，并在干净环境重复安装。

## 2. authlib-injector 管理

### 2.1 “未配置”的含义

社团认证服务器地址已配置为 `https://skin.xauatcraft.com/api/yggdrasil`。缺少的是可信 `authlib-injector.jar` 的版本、下载地址和 SHA-256。

启动器取得皮肤站会话后，游戏 JVM 还需要通过类似下列参数加载认证组件：

```text
-javaagent:/path/authlib-injector.jar=https://skin.xauatcraft.com/api/yggdrasil
```

当前 `ApplicationService.resolveAuthlibInjector()` 在三个配置字段缺失时返回 `NOT_CONFIGURED`，因此会话登录成功也不能越过这个启动检查。当前已有的下载、校验、缓存和 `@xmcl/core` 注入调用可以继续使用。

### 2.2 SJMCL 二开项目的参考内容

本地参考项目为相邻的 `XAUATMCL`（Rust / Tauri），不是当前 Electron 项目的运行依赖。

| 参考文件（相对于 `XAUATMCL`）                                 | 可参考行为                                                        |
| ------------------------------------------------------------- | ----------------------------------------------------------------- |
| `src-tauri/src/account/helpers/authlib_injector/jar.rs`       | 请求 `artifact/latest.json`、读取本地 JAR Manifest 版本、下载组件 |
| `src-tauri/src/resource/helpers/misc.rs`                      | 官方源及 BMCLAPI 镜像来源                                         |
| `src-tauri/src/launch/helpers/command_generator.rs`           | javaagent、客户端模式和服务器元数据预取                           |
| `src-tauri/src/account/helpers/authlib_injector/constants.rs` | 社团皮肤站地址预置                                                |
| `LICENSE`、`LICENSE.EXTRA`                                    | 引用或移植实现前核对许可与附加声明                                |

参考实现的局部下载路径没有 SHA-256 校验，并直接写入固定 JAR；最新元数据查询发生在本地版本比较之前，且部分网络异常会直接返回，不能原样照搬为可靠回退流程。

本项目采用 TypeScript 独立实现，借鉴上游公开协议和流程；若实际复用代码，再记录来源、版本和适用许可，核对分发义务。

### 2.3 两阶段接入

**第一阶段：固定可信版本，解除启动阻断。**

1. 从官方发布物选择候选版本，记录固定 URL、版本、可信 SHA-256、来源和适用许可。
2. 在目标游戏与 Java 组合上验证后配置到公开发布配置；这些字段不是密钥。
3. 下载至临时文件，校验成功后提交到按版本隔离的缓存目录。
4. 启动前复核文件完整性；缺失时下载，损坏时重新获取，失败时给出重试入口。
5. 保持密码、会话令牌和完整认证响应不进入日志、UI 或诊断导出。

**第二阶段：自动检查与受控切换。**

建议增加 `src/core/auth/injector.ts`（或同职责模块），负责解析元数据、校验、缓存、并发去重和版本选择；由主进程编排任务，渲染层只展示状态和重试操作。

- 参考官方 `/artifact/latest.json` 查询及镜像配置，但先验证当前响应结构和哈希字段。参考项目只读取版本和 URL，不能假定其元数据已提供本项目要求的 SHA-256。
- 动态版本只有通过已确定的可信校验策略和兼容性策略才允许激活。若可信校验来源不满足要求，继续使用内置固定版本，不退化为无校验下载。
- 官方源和镜像的请求异常、状态异常、解析异常应分别处理，并按策略尝试下一来源。
- 将“发现新版”与“替换当前可用版本”分开；首期以固定版本为基准，未经验证的最新版不自动激活。
- 网络或元数据失败时可继续使用经过校验且仍被允许的本地版本。首次缺失组件时明确失败，不能绕过认证注入后假称可进服。
- 按版本保存文件和校验记录，下载完成前不覆盖当前版本；记录故障版本以便回退。回退策略不包含已明确撤销的版本。
- 自定义 JAR 路径不是首期玩家流程；如未来提供，需要单独设计校验、风险提示和故障诊断。

### 2.4 注入参数与认证边界

检查 `@xmcl/core` 实际生成参数后再补充 `-Dauthlibinjector.side=client`，避免重复注入。认证服务器元数据预取为可选优化：限制响应大小和超时，按规范编码，并通过真实服务器测试后启用。

认证方案与加载器相互独立，五种加载器按第三方认证策略使用同一组件服务。测试必须同时覆盖相应 Java 与 authlib-injector 的兼容性；未来新增其他登录方式时，不能强制所有启动都加载该组件。

## 3. 主进程接口与界面

建议接口覆盖：可用游戏与加载器版本查询、兼容性结果、创建实例、按实例扫描/选择/安装 Java、认证组件状态与重试。传入的加载器枚举、版本、实例 ID 和路径均在主进程校验。

创建实例依次选择游戏、加载器、加载器版本、Java；只展示可用组合。整合包导入则从清单识别并锁定这些信息。实例卡显示加载器和版本，任务展示解析、下载、执行处理器、校验及提交阶段。

组件下载失败应明确显示“认证组件获取失败”，与密码错误、认证服务不可用、Java 不兼容和游戏异常退出区分。网络、文件、进程和凭据操作保持在核心与主进程，React 不接入 Node API。

## 4. 参考资料

- [Modrinth `.mrpack` 规范](https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack)：标准依赖字段和文件结构。
- [XMCL 安装模块](https://xmcl.app/en/core/installer)：能力参考；实际 API 以锁定依赖为准。
- [LiteLoader 官方下载页](https://www.liteloader.com/download)：历史游戏版本安装物料。
- [Quilt FAQ](https://quiltmc.org/en/about/faq/)：与 Fabric Mod 的兼容定位。
- [authlib-injector 启动器技术规范](https://yushijinhun.github.io/authlib-injector/en/launcher-technical-specification.html)：javaagent 和认证元数据协议。
- [authlib-injector 官方发布](https://github.com/yushijinhun/authlib-injector/releases)：候选版本来源。
- 本地 SJMCL 二开项目 `XAUATMCL`：本设计 2.2 列明参考路径；本地检出不作为在线最新版本保证。
