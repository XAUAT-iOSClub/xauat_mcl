---
name: xauatmc-release
description: 为 xauat_mcl 准备版本标签、桌面发布配置、GitHub 与 Downloader 双渠道发布计划或排查发布流程时使用。
---

<!-- Source: .ai/skills/xauatmc-release/SKILL.md; edit source, then pnpm ai:sync. -->

# 发布框架

先读取仓库根 `docs/release/README.md`、`docs/release/downloader.md` 和 `scripts/release/config.example.json`。

- 当前只交付框架：发布 workflow 默认关闭，Downloader 适配器未联调并拒绝上传。搭建或解释框架不包含创建标签、上传产物或登记版本。
- 发布前核对实际 tag、package 版本、提交、品牌标识、目标平台和产物清单。PRD 首轮目标为 Windows x64、macOS arm64、Linux x64，实际支持需另行验证。
- 参考 ios_club_app 的创建版本、上传文件、再创建 GitHub Release 顺序。它的 APK 默认过滤与 Apple App Store 逻辑不适用于本项目桌面发行。
- 版本配置使用公开 ID，密钥只从环境／Secrets 读取。不能复用其他应用的 appId、channelId 或凭据，也不将密钥输出到报告。
- 启用前必须落实重复版本复用、部分上传失败恢复、平台／架构匹配、签名与公证、产物完整性和渠道隔离。未知项写成待接入，不能跳过校验后宣称成功。
- 后续真实发布需遵循用户当时授权；人工合并、推送标签触发自动发布是既定团队设计。

交付版本计划、实际状态、缺失配置和下一步。`pnpm release:plan -- --tag v1.0.0` 只生成本地计划，不构建、不联网、不发布。
