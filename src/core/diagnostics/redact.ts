const SECRET_KEY =
  /^(password|passwd|accessToken|clientToken|token|authorization|secret|credential|username|serverId)$/i

const JSON_SECRET =
  /("(?:password|passwd|accessToken|clientToken|token|authorization|secret|credential|username|serverId)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi
const KEY_VALUE_SECRET =
  /(\b(?:password|passwd|accessToken|clientToken|token|authorization|secret|credential|username|serverId)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi
const JVM_TOKEN = /(--accessToken)([=\s]+)([^\s]+)/g
const BEARER = /(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi
const QUERY_SECRET = /([?&](?:accessToken|clientToken|token|password|username|serverId)=)[^&\s#]+/gi

export function redactText(text: string): string {
  return text
    .replace(JSON_SECRET, '$1"[REDACTED]"')
    .replace(JVM_TOKEN, '$1$2[REDACTED]')
    .replace(BEARER, '$1 [REDACTED]')
    .replace(KEY_VALUE_SECRET, '$1[REDACTED]')
    .replace(QUERY_SECRET, '$1[REDACTED]')
}

export function redactDeep(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactText(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactText(value.message)
    }
  }
  if (Array.isArray(value)) {
    return value.slice(0, 200).map((item) => redactDeep(item, depth + 1))
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(key)) {
        result[key] = '[REDACTED]'
      } else {
        result[key] = redactDeep(item, depth + 1)
      }
    }
    return result
  }
  return String(value)
}

export function redactLines(lines: readonly string[], limit = 200): string[] {
  return lines.slice(-limit).map((line) => redactText(line))
}
