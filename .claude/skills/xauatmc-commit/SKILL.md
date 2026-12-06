---
name: xauatmc-commit
description: 根据 xauat_mcl 实际差异起草提交信息，或在用户授权后创建 Git 提交时使用。
---

<!-- Source: .ai/skills/xauatmc-commit/SKILL.md; edit source, then pnpm ai:sync. -->

# 提交信息

读取仓库根 `CONTRIBUTING.md`。

1. 先确认 Git 仓库存在，查看 `git status --short`、`git diff --cached` 和近期提交。无仓库时说明前提，不自行创建远端或假设分支状态。
2. 提交信息以暂存差异为准；只有未暂存改动时可以起草建议并明确依据。生成 skills 应随源文件一起提交，先执行 `pnpm ai:check`。
3. 使用 `type(scope): 具体变化`，如 `chore(ai): 增加四工具技能同步机制`。正文只解释必要原因、限制与实际检查结果，勿加入未实现能力。
4. 用户只要求信息时只交付文本。已授权提交时，检查本次文件后精确暂存，保留无关改动；不默认 `git add .`、推送或修改历史。
