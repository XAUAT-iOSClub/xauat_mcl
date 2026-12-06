# 发布框架

## 状态

当前为未启用、未联调的发布骨架。`.github/workflows/release.yml` 默认只解释未启用状态；必须将仓库变量 `XAUATMC_RELEASE_ENABLED` 设为 `true` 才进入准备阶段。准备阶段还会调用 `scripts/release/publish.mjs --check-ready`，该适配器当前始终以非零状态报告 `RELEASE_NOT_READY`。

单独设置变量不会开始构建或上传。只有后续明确启动发布接入、实现并检查适配器后，才能解除阻断。本轮没有创建标签、Release 或 Downloader 版本，也没有验证远程工作流。

## 既定流程

任务分支 → PR 与 CI → 维护者人工合并 → 推送版本标签 → 全部目标产物构建与验证 → Downloader 登记／上传 → GitHub Release。

`v1.0.0` 对应 `package.json` 的 `1.0.0`；`v1.0.0-alpha.1` 对应 `1.0.0-alpha.1`。本地计划区分预发布版本，但测试渠道是否存在、是否与正式渠道隔离仍待联调。两个演练版本的渠道暂未选择，本轮不需要决定。

Downloader 在前、GitHub 在后可避免 Downloader 失败后 GitHub 仍宣称完成，但这不是跨服务事务。部分上传或 GitHub 失败仍可能留下远端状态，适配器必须在未来接入时支持查询、复用与恢复，不能简单无限重试创建版本。

## 本地计划

```bash
# 使用无密钥的示例配置，只输出本地 JSON，不构建、不联网
pnpm release:plan --tag v1.0.0

# 后续维护者准备好公开配置时，可复制 example 为 config.json
pnpm release:plan --tag v1.0.0 --config scripts/release/config.json --output .release/plan.json
```

`scripts/release/config.example.json` 的空字段表示尚未确定，不是可直接发布的配置。`applicationId` 是 Electron 应用标识；`downloader.appId` 是服务端应用 ID，两者用途不同。配置文件只存公共信息，可随代码审查；不在其中写 API Key、私钥或密码。

计划始终标记 `framework-only`、`publicationReady: false`。它校验 tag 与 package 版本、配置基本结构，并保留待接入事项；不验证证书、当前服务状态或产物是否存在。

## 桌面产物与待接入点

| 目标        | 计划包格式 | 启用前事项                                 |
| ----------- | ---------- | ------------------------------------------ |
| Windows x64 | NSIS       | 确定品牌与应用标识、代码签名、安装实机检查 |
| macOS arm64 | DMG、ZIP   | 签名、公证、更新元数据、macOS 13+ 实机检查 |
| Linux x64   | AppImage   | 确定基准发行版、安装启动与手动更新入口     |

这些来自现有 PRD，不是本轮已经验证的支持承诺。工作流矩阵是待接入骨架，配置中的 targets 也必须与之保持一致；当前不实现动态矩阵。现有 electron-builder 的默认 appId、品牌名、更新地址及 macOS 公证关闭状态仍需后续调整。

后续接入需补齐：

- 产物命名包含产品、版本、平台、架构，生成文件清单、大小和 SHA-256；逐个核对所有预期产物，不能只检查目录非空。
- 对要求签名的平台完成签名／公证并验证。签名缺失不应被当作正式产物通过。
- 记录更新元数据、包格式和 Downloader 平台匹配契约，避免错误架构回退。
- 在上传前检查完整产物集；打包时使用 `--publish never`，集中到发布阶段调用渠道适配器。
- 实现 Downloader 和 GitHub 的已有版本查询、资产复用、内容冲突检测和失败恢复；同一标签内容冲突时停止报告。
- 在已合并主分支的提交上发布，保护标签与发布权限；这些仓库设置未由模板自动创建。

## 配置入口

| 项目                                         | 位置                                          | 当前状态                       |
| -------------------------------------------- | --------------------------------------------- | ------------------------------ |
| 启用开关                                     | Repository Variable `XAUATMC_RELEASE_ENABLED` | 默认关闭，接入完成前保持未设置 |
| 应用标识、API root、app/channel ID、目标平台 | `scripts/release/config.json`                 | 尚未创建，参考 example         |
| Downloader 发布权限 Key                      | Secret `RELEASE_SERVER_API_KEY`               | 未读取、未配置                 |
| GitHub Release 权限                          | publish job 的 `contents: write`、`GH_TOKEN`  | 仅声明接口，适配器未接入       |
| Windows 签名、Apple 签名／公证材料           | 后续按选定签名方案配置 Secrets                | 当前未接入                     |

`publish.mjs` 的预留接口为 `--check-ready` 或 `--channel downloader|github --plan <json>`；它当前不读取密钥、不发网络请求，任何发布调用都失败。不要将一个固定 `return 0` 当作完成接入。

GitHub Actions 的 Node 和 pnpm 与项目固定版本一致；工作流示例依据官方 [checkout](https://github.com/actions/checkout)、[setup-node](https://github.com/actions/setup-node)、[upload-artifact](https://github.com/actions/upload-artifact)、[download-artifact](https://github.com/actions/download-artifact) 接口编写。
