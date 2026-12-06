---
name: xauatmc-plan-task
description: 为 xauat_mcl 澄清开发任务、对应 US/FR 需求编号、更新项目 PRD 或梳理实施边界时使用。
---

<!-- Source: .ai/skills/xauatmc-plan-task/SKILL.md; edit source, then pnpm ai:sync. -->

# 需求与任务

从仓库根读取 `AGENTS.md`、`docs/development/workflow.md`，业务需求再读取 `docs/PRD.zh-Hans.md` 对应章节。

- 先核对实现：PRD 的阶段和验收项不代表当前代码已完成。确认目标使用者、输入、预期结果、边界与外部依赖。
- 已有需求沿用 `US-xxx` / `FR-xx`，不重复编号；纯工程任务可注明“工程维护”，不强行增加产品需求。
- 任务说明包含目标、范围、涉及模块、验证方式与未决问题。只询问会改变范围、行为或依赖的重要问题，常规实现细节由开发者决定。
- 用户只要求规划时，交付计划并等待实施指令。用户已经授权实施时，不再重复请求常规修改确认。
- 修改 PRD 时保留仍有效的约束，在原章节更新事实；没有验证证据不勾选验收项。

交付一份可直接交给另一位开发者的任务说明。记录实际仍未确定的事项及其影响，不把建议写成用户已经选择的要求。
