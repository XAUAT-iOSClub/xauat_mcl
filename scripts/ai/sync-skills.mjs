import { readdir, readFile, writeFile, mkdir, rm, lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const sourceRoot = join(root, '.ai/skills')
const targets = ['.agents/skills', '.claude/skills', '.qoder/skills']
const manifestName = '.xauatmc-generated.json'
const check = process.argv.includes('--check')

if (process.argv.slice(2).some((arg) => arg !== '--check')) {
  throw new Error('Usage: node scripts/ai/sync-skills.mjs [--check]')
}

async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function walk(directory, prefix = '') {
  const files = []
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name, 'en')
  )) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...(await walk(join(directory, entry.name), relative)))
    else if (entry.isFile()) files.push(relative)
    else throw new Error(`Skills must contain regular files/directories, not symlinks: ${relative}`)
  }
  return files
}

function isManagedPath(path) {
  const parts = path.split('/')
  return (
    !path.includes('\\') &&
    /^xauatmc-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(parts[0]) &&
    parts.length > 1 &&
    parts.slice(1).every((part) => part !== '' && part !== '.' && part !== '..')
  )
}

const expected = new Map()
const skills = []
for (const entry of (await readdir(sourceRoot, { withFileTypes: true })).sort((a, b) =>
  a.name.localeCompare(b.name, 'en')
)) {
  if (!entry.isDirectory() || !/^xauatmc-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)) {
    throw new Error(`Unexpected skill source: ${entry.name}`)
  }
  const skillRoot = join(sourceRoot, entry.name)
  const skill = await readFile(join(skillRoot, 'SKILL.md'), 'utf8')
  const frontmatter = skill.match(/^---\r?\n([\s\S]+?)\r?\n---(?:\r?\n|$)/)
  if (
    !frontmatter ||
    !frontmatter[1].split(/\r?\n/).includes(`name: ${entry.name}`) ||
    !/^description: .+/m.test(frontmatter[1])
  ) {
    throw new Error(`Missing or mismatched name/description: ${entry.name}/SKILL.md`)
  }
  skills.push(entry.name)
  for (const file of await walk(skillRoot)) {
    const path = `${entry.name}/${file}`
    expected.set(path, await readFile(join(skillRoot, file)))
  }
}
if (!skills.length) throw new Error('No source skills found')

const manifest = `${JSON.stringify({ schemaVersion: 1, source: '.ai/skills', files: [...expected.keys()] }, null, 2)}\n`
const problems = []

// Inspect every target before writing; never take ownership of an existing user skill.
const plans = []
for (const target of targets) {
  const directory = join(root, target)
  let current = root
  for (const part of target.split('/')) {
    current = join(current, part)
    if ((await exists(current)) && !(await lstat(current)).isDirectory()) {
      throw new Error(`Not a regular directory: ${current}`)
    }
  }
  const manifestPath = join(directory, manifestName)
  if ((await exists(manifestPath)) && !(await lstat(manifestPath)).isFile()) {
    throw new Error(`Not a regular manifest file: ${target}/${manifestName}`)
  }
  const previousText = (await exists(manifestPath)) ? await readFile(manifestPath, 'utf8') : null
  const previous = previousText ? JSON.parse(previousText) : null
  if (
    previous &&
    (previous.schemaVersion !== 1 ||
      previous.source !== '.ai/skills' ||
      !Array.isArray(previous.files) ||
      previous.files.some((path) => typeof path !== 'string' || !isManagedPath(path)))
  ) {
    throw new Error(`Invalid ownership manifest: ${target}/${manifestName}`)
  }
  const owned = new Set(previous?.files ?? [])
  const ownedSkills = new Set([...owned].map((path) => path.split('/')[0]))
  const directories = new Set([...skills, ...ownedSkills])
  for (const skill of directories) {
    const path = join(directory, skill)
    if (!(await exists(path))) continue
    if (!(await lstat(path)).isDirectory())
      throw new Error(`Not a regular directory: ${target}/${skill}`)
    if (!ownedSkills.has(skill))
      throw new Error(`Refusing to overwrite unmanaged skill: ${target}/${skill}`)
    for (const file of await walk(path)) {
      if (!owned.has(`${skill}/${file}`)) {
        throw new Error(`Unmanaged file in generated skill: ${target}/${skill}/${file}`)
      }
    }
  }
  const changed = []
  for (const [path, data] of expected) {
    const absolute = join(directory, path)
    if (!(await exists(absolute)) || !(await readFile(absolute)).equals(data)) changed.push(path)
  }
  const stale = [...owned].filter((path) => !expected.has(path))
  if (changed.length || stale.length || previousText !== manifest) {
    problems.push(`${target}: ${changed.length} missing/changed, ${stale.length} stale file(s)`)
  }
  plans.push({ directory, changed, stale, ownedSkills })
}

if (check) {
  if (problems.length) {
    console.error(problems.join('\n'))
    console.error('Run pnpm ai:sync and commit the generated files.')
    process.exitCode = 1
  } else
    console.log(
      `Skills in sync: ${skills.length} source skills, ${targets.length} target directories.`
    )
} else {
  for (const { directory, changed, stale, ownedSkills } of plans) {
    await mkdir(directory, { recursive: true })
    for (const path of changed) {
      const absolute = join(directory, path)
      await mkdir(dirname(absolute), { recursive: true })
      await writeFile(absolute, expected.get(path))
    }
    for (const path of stale) await rm(join(directory, path), { force: true })
    for (const skill of ownedSkills) {
      if (!skills.includes(skill))
        await rm(join(directory, skill), { recursive: true, force: true })
    }
    await writeFile(join(directory, manifestName), manifest)
  }
  console.log(`Generated ${skills.length} skills into ${targets.join(', ')}.`)
}
