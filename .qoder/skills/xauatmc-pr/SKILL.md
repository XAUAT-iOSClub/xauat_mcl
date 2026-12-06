---
name: xauatmc-pr
description: 为 xauat_mcl 起草 PR 标题与说明、整理分支差异和交接证据，或按授权创建 GitHub PR 时使用。
---

<!-- Source: .ai/skills/xauatmc-pr/SKILL.md; edit source, then pnpm ai:sync. -->

# Pull Request

读取仓库根 `CONTRIBUTING.md` 与 `.github/pull_request_template.md`。

- 核对实际 remote、当前分支与目标分支，不默认仓库地址或 `main` 已存在。
- 检查目标分支至 HEAD 的完整差异和提交记录，另列未提交内容，不只概括最后一次提交。
- 开头写具体问题与改后行为，关联已有需求／Issue；列实际验证结果、mock 与未完成依赖。框架已建和真实联调已完成必须分开说明。
- skills 源与生成文件一起交付，通过 `pnpm ai:check`；按任务列相关 lint、类型检查与其他证据。
- 根据当前任务授权选择只起草或创建 PR。先完成可审阅内容再执行外部动作，文档草案可以保存在交接中。推送、合并与发布不由创建 PR 自动授权。
- 团队维护者人工审查合并；没有独立审查者或分支保护配置时如实记录，不伪造审查通过。
