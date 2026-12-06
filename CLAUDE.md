@AGENTS.md

项目上下文统一维护在 `AGENTS.md`，不要在本文件另存一份。
Claude Code 的 `.claude/skills` 是指向 `../.agents/skills` 的相对符号链接。
直接维护 `.agents/skills/`；链接缺失时运行 `pnpm ai:link`，无需生成或同步副本。
