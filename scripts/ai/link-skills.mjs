import { lstat, mkdir, readdir, readFile, readlink, symlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const source = join(root, '.agents/skills')
const targets = ['.claude/skills', '.qoder/skills']
const linkTarget = '../.agents/skills'
const check = process.argv.includes('--check')

if (process.argv.slice(2).some((arg) => arg !== '--check')) {
  throw new Error('Usage: node scripts/ai/link-skills.mjs [--check]')
}

async function stat(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

if (!(await stat(join(root, '.agents')))?.isDirectory() || !(await stat(source))?.isDirectory()) {
  throw new Error('Expected a real shared directory at .agents/skills')
}
const skills = (await readdir(source, { withFileTypes: true })).filter((entry) =>
  entry.isDirectory()
)
if (!skills.length) throw new Error('No shared skills found in .agents/skills')
for (const skill of skills) {
  await readFile(join(source, skill.name, 'SKILL.md'), 'utf8')
}

// Inspect all destinations before creating links. Existing files/directories are never removed.
const missing = []
for (const target of targets) {
  const parent = await stat(dirname(join(root, target)))
  if (parent && !parent.isDirectory())
    throw new Error(`Not a regular directory: ${dirname(target)}`)
  const path = join(root, target)
  const entry = await stat(path)
  if (!entry) {
    missing.push(target)
  } else if (
    !entry.isSymbolicLink() ||
    (await readlink(path)).replaceAll('\\', '/') !== linkTarget
  ) {
    throw new Error(
      `Expected ${target} -> ${linkTarget}; preserve and move existing content first.`
    )
  }
}

if (check && missing.length) {
  console.error(`Missing skill links: ${missing.join(', ')}. Run pnpm ai:link.`)
  process.exitCode = 1
} else {
  for (const target of missing) {
    const path = join(root, target)
    await mkdir(dirname(path), { recursive: true })
    try {
      await symlink(linkTarget, path, 'dir')
    } catch (error) {
      throw new Error(
        `Could not link ${target}; on Windows enable Developer Mode or symlink privileges.`,
        {
          cause: error
        }
      )
    }
  }
  console.log(`Shared skills: ${skills.length}. Both tool links point to .agents/skills.`)
}
