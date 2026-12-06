---
name: xauatmc-verify
description: 为 xauat_mcl 的改动选择检查、定位失败、准备验证记录或进行用户要求的验收时使用。
---

<!-- Source: .ai/skills/xauatmc-verify/SKILL.md; edit source, then pnpm ai:sync. -->

# 检查与验证记录

读取仓库根 `docs/development/verification.md` 和目标差异，以实际行为选择检查。

- skills 改动运行 `pnpm ai:sync` 与 `pnpm ai:check`；不要用同步覆盖用户未授权管理的技能目录。
- TypeScript / React 改动执行适用的 lint、typecheck 与 build。当前没有产品测试套件，不虚构 `test` 命令或覆盖率。
- 业务逻辑新增测试要覆盖真实风险；文案、模板等低影响改动用相应基础检查即可。
- UI 检查包括实际交互和错误状态；跨进程、系统对话框、安装与更新需要 Electron 或产物验证，浏览器通过不能代替。
- 失败时区分改动引起、既有问题、依赖环境和外部服务；修复本次范围内的问题。新证据出现前不反复扩大检查。
- 用户要求暂不验收时，保留待验证项，完成必要文件与脚本自查后说明范围。

输出命令、结果、环境、mock／外部依赖、尚未执行的检查。没有执行的步骤明确写“未执行”，没有证据的产品项保持未完成。
