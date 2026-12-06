@AGENTS.md

项目上下文统一维护在 `AGENTS.md`，不要在本文件另存一份。
Claude Code 的项目 skills 从 `.ai/skills/` 生成到 `.claude/skills/`。
更新技能后运行 `pnpm ai:sync`；若没有自动发现技能，读取源目录中的 `SKILL.md`。
