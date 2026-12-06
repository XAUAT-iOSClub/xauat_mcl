# Downloader 接入依据

## 已知调用样例

来源为同组织 ios_club_app 的 `.github/workflows/release.yml` 和 `scripts/release.sh`，只读参考，未调用服务验证。该 workflow 在标签版本校验、构建完成后上传 Downloader，成功后创建 GitHub Release。

脚本以 `X-API-Key` 请求头发送发布权限 Key，API root 来自配置。旧示例使用 `RELEASE_SERVER_API`、`RELEASE_SERVER_API_KEY`、`RELEASE_APP_ID`、`RELEASE_CHANNEL_ID`；本框架把公开配置放 JSON，密钥仍由 Secret `RELEASE_SERVER_API_KEY` 注入。

### 创建版本

`POST /api/Release`，JSON 字段：

| 字段          | 含义                                  |
| ------------- | ------------------------------------- |
| `name`        | 版本名称                              |
| `description` | 发布说明                              |
| `releaseId`   | 用户可见版本号，来自去掉前导 v 的标签 |
| `appId`       | Downloader 中的应用 ID                |

样例从响应的 `id` 取得数据库版本 ID，用于后续上传；它与用户可见 `releaseId` 不同。

### 上传安装包

`POST /api/Soft/upload`，multipart 字段为 `name`、`description`、`releaseId`、`channelId`、`file`。这里的 `releaseId` 是上一步返回的数据库 ID。

原脚本默认筛选 `*.apk`；日志摘要不能证明 Linux 包也已上传。本项目的 NSIS、DMG、ZIP、AppImage、blockmap 与更新元数据需要重新确定筛选和登记规则，不能直接照搬 APK 默认值。

## 尚未确认的契约

- xauat_mcl 专用 appId、稳定／预发布 channelId、发布 Key 的有效权限与 API root。
- 版本和文件查询方式、重复版本处理、资产哈希与冲突语义、删除或替换权限。
- OS、CPU 架构、包格式、大小与 SHA-256 是否有独立字段，客户端如何准确选择产物。
- 先建版本再上传文件期间，latest 接口是否暴露未完成版本；有无隐藏／草稿／完成提交机制。
- 文件上传超时但远端成功时如何恢复，多个平台部分成功时如何继续；没有确认结果不能盲目重复 POST。
- Electron 更新元数据托管和客户端下载入口；发布侧成功不代表自动安装和重启已实现。

PRD 中的更新查询为 `GET {XAUATMC_UPDATE_BASE}/api/app/{XAUATMC_UPDATE_APP_ID}/latest`，目前仍需针对本应用联调。参考项目使用的旧变量名称和基于文件名猜测平台方式，不作为本项目兼容承诺。

## 后续适配器的职责

读取已校验的发布计划和完整产物清单，核对所有目标、签名与哈希；再查询／复用版本，登记缺失文件，并核对远端结果。持久记录实际数据库 ID 和已上传资产，区分失败、部分完成和全渠道完成。授权恢复时重用已有状态，不能为了获得成功结果而重建同名版本。

当前 `scripts/release/publish.mjs` 只是阻断式接口骨架。以上职责尚未实现，也未宣称服务支持幂等、事务或预发布隔离。待用户启动联调时，根据服务端真实契约实现。
