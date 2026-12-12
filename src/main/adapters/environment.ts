import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { EnvironmentInfo, IntegrationStatus } from '../../shared/dto-capabilities'

const ENV_FILE_MAX_BYTES = 64 * 1024
const ENV_FILE_MAX_LINES = 200
const WHITELIST = new Set(['CURSEFORGE_API_KEY', 'MICROSOFT_CLIENT_ID'])
const CLIENT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const API_KEY_PATTERN = /^[\x21-\x7e]{8,512}$/

export interface IntegrationSecrets {
  curseforgeApiKey?: string
  microsoftClientId?: string
}

export interface LoadedEnvironment {
  secrets: IntegrationSecrets
  info: EnvironmentInfo
}

export interface LoadEnvironmentOptions {
  isPackaged: boolean
  dataRoot: string
  devRoot?: string
  env?: NodeJS.ProcessEnv
}

interface ParsedFile {
  values: Map<string, string>
  source: 'external-file' | 'dev-file'
}

function normalizeValue(raw: string): string {
  let value = raw.trim()
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1)
  }
  return value
}

function parseEnvFile(content: string): Map<string, string> {
  const values = new Map<string, string>()
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines.length > ENV_FILE_MAX_LINES) return values
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    const key = match[1]
    if (!WHITELIST.has(key)) continue
    const value = normalizeValue(match[2] ?? '')
    if (value.length === 0 || value.includes('\u0000')) continue
    values.set(key, value)
  }
  return values
}

async function readEnvFile(path: string, source: ParsedFile['source']): Promise<ParsedFile | null> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > ENV_FILE_MAX_BYTES) return null
    const content = await readFile(path, 'utf8')
    if (Buffer.byteLength(content, 'utf8') > ENV_FILE_MAX_BYTES) return null
    return { values: parseEnvFile(content), source }
  } catch {
    return null
  }
}

function resolveExternalFile(dataRoot: string, env: NodeJS.ProcessEnv): string {
  const explicit = env['XAUATMCL_ENV_FILE']?.trim()
  if (explicit && isAbsolute(explicit)) return explicit
  return join(dataRoot, 'environment.env')
}

function classifyApiKey(value: string | undefined): IntegrationStatus['curseforge'] {
  if (value === undefined) return 'missing'
  return API_KEY_PATTERN.test(value) ? 'configured' : 'invalid'
}

function classifyClientId(value: string | undefined): IntegrationStatus['microsoft'] {
  if (value === undefined) return 'missing'
  return CLIENT_ID_PATTERN.test(value) ? 'configured' : 'invalid'
}

/**
 * Reads integration secrets from an explicit, whitelisted set of sources.
 * Values never leave the main process and are never logged; only statuses are
 * exposed to the renderer.
 */
export async function loadIntegrationEnvironment(
  options: LoadEnvironmentOptions
): Promise<LoadedEnvironment> {
  const env = options.env ?? process.env
  const fromProcess = new Map<string, string>()
  for (const key of WHITELIST) {
    const value = env[key]?.trim()
    if (value) fromProcess.set(key, value)
  }

  const external = await readEnvFile(
    resolveExternalFile(options.dataRoot, env),
    'external-file'
  )
  const dev =
    !options.isPackaged && options.devRoot
      ? await readEnvFile(join(options.devRoot, '.env'), 'dev-file')
      : null

  let source: EnvironmentInfo['envSource'] = 'none'
  const secrets: IntegrationSecrets = {}
  const merged = new Map<string, string>()
  for (const entry of [dev, external]) {
    if (!entry) continue
    for (const [key, value] of entry.values) merged.set(key, value)
  }
  const hasMerged = merged.size > 0
  for (const [key, value] of fromProcess) merged.set(key, value)
  if (fromProcess.size > 0) source = 'process'
  else if (external && external.values.size > 0) source = 'external-file'
  else if (hasMerged) source = 'dev-file'

  const curseforgeApiKey = merged.get('CURSEFORGE_API_KEY')
  const microsoftClientId = merged.get('MICROSOFT_CLIENT_ID')
  const curseforge = classifyApiKey(curseforgeApiKey)
  const microsoft = classifyClientId(microsoftClientId)
  if (curseforge === 'configured') secrets.curseforgeApiKey = curseforgeApiKey
  if (microsoft === 'configured') secrets.microsoftClientId = microsoftClientId

  return {
    secrets,
    info: {
      integrations: { curseforge, microsoft },
      envSource: source
    }
  }
}
