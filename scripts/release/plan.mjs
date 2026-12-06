import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2).filter((arg) => arg !== '--')
if (args.includes('--help')) {
  console.log('Usage: pnpm release:plan --tag v1.0.0 [--config path] [--output path]')
  console.log('Local plan only. No build, signing, network request or publication.')
} else {
  const options = new Map()
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]
    const value = args[index + 1]
    if (!['--tag', '--config', '--output'].includes(key) || !value || options.has(key)) {
      throw new Error('Expected --tag, --config or --output followed by one value; use --help.')
    }
    options.set(key, value)
  }
  const tag = options.get('--tag')
  if (
    !tag ||
    !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z.-]+)?$/.test(tag)
  ) {
    throw new Error('Provide a version tag such as --tag v1.0.0')
  }
  if (process.env.GITHUB_ACTIONS === 'true' && !process.env.GITHUB_REF?.startsWith('refs/tags/')) {
    throw new Error('Release workflow must run against a tag, not a branch.')
  }
  const pkg = JSON.parse(await readFile(joinRoot('package.json'), 'utf8'))
  if (tag.slice(1) !== pkg.version) {
    throw new Error(`Tag ${tag} does not match package.json version ${pkg.version}`)
  }
  const configPath = options.get('--config') ?? 'scripts/release/config.example.json'
  const config = JSON.parse(await readFile(joinRoot(configPath), 'utf8'))
  if (config.schemaVersion !== 1 || !Array.isArray(config.targets) || !config.targets.length) {
    throw new Error('Invalid release config: expected schemaVersion 1 and nonempty targets.')
  }
  for (const target of config.targets) {
    if (
      !['win', 'mac', 'linux'].includes(target.platform) ||
      !['x64', 'arm64'].includes(target.arch) ||
      !Array.isArray(target.packages) ||
      !target.packages.length ||
      typeof target.signingRequired !== 'boolean'
    ) {
      throw new Error('Invalid release target; see scripts/release/config.example.json.')
    }
  }
  const prerelease = pkg.version.includes('-')
  const downloader = config.downloader ?? {}
  const plan = {
    status: 'framework-only',
    publicationReady: false,
    tag,
    version: pkg.version,
    commit: process.env.GITHUB_SHA ?? null,
    prerelease,
    applicationId: config.applicationId ?? '',
    targets: config.targets,
    downloader: {
      apiRoot: downloader.apiRoot ?? '',
      appId: downloader.appId ?? '',
      channelId: (prerelease ? downloader.prereleaseChannelId : downloader.stableChannelId) ?? ''
    },
    stages: [
      'verify-version',
      'build-and-sign',
      'verify-artifacts',
      'downloader',
      'github-release'
    ],
    pending: [
      'Confirm application identity and platform/architecture metadata.',
      'Configure application/channel IDs and scoped publish credentials.',
      'Implement and verify signing, notarization and artifact checksums.',
      'Integrate Downloader duplicate-version lookup and partial-upload recovery.',
      'Implement channel adapters and verify both channels before enabling release.'
    ]
  }
  const text = `${JSON.stringify(plan, null, 2)}\n`
  if (options.has('--output')) {
    const output = joinRoot(options.get('--output'))
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, text)
  }
  process.stdout.write(text)
}

function joinRoot(path) {
  return resolve(root, path)
}
