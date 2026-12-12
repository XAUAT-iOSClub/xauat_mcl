import type {
  DiagnosticActionId,
  DiagnosticActionRef,
  DiagnosticCategory,
  DiagnosticConfidence
} from '../../shared/dto-capabilities'
import { redactText } from './redact'

/**
 * Version of the rule catalog. Bump whenever a rule id/pattern/confidence
 * changes so reports and repair plans remain traceable.
 */
export const RULES_VERSION = 1

/** Evidence lines are intentionally short; analysis output is user facing. */
export const MAX_EVIDENCE_LENGTH = 300

export interface DiagnosticRule {
  id: string
  version: number
  category: DiagnosticCategory
  confidence: DiagnosticConfidence
  title: string
  summary: string
  /** Case-insensitive, linear-time patterns; never evaluated with `g`. */
  patterns: RegExp[]
  actions: DiagnosticActionId[]
}

export interface RuleMatch {
  rule: DiagnosticRule
  /** First matching line, redacted and capped to MAX_EVIDENCE_LENGTH. */
  matchedLine: string
  /** Zero-based index in the analyzed line list. */
  lineIndex: number
}

const ACTION_LABELS: Record<DiagnosticActionId, string> = {
  'install-java': '安装 Java',
  'choose-java': '选择 Java',
  relogin: '重新登录',
  'retry-download': '重试下载',
  'open-settings': '打开设置',
  'verify-files': '校验文件',
  'disable-mod': '停用选中的 Mod',
  'open-logs': '打开日志',
  'export-report': '导出诊断报告'
}

const DESTRUCTIVE_ACTIONS = new Set<DiagnosticActionId>(['disable-mod'])

export function actionRef(actionId: DiagnosticActionId): DiagnosticActionRef {
  return {
    actionId,
    label: ACTION_LABELS[actionId],
    ...(DESTRUCTIVE_ACTIONS.has(actionId) ? { destructive: true } : {})
  }
}

export function actionRefs(actions: readonly DiagnosticActionId[]): DiagnosticActionRef[] {
  return actions.map((action) => actionRef(action))
}

function escapeLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Anchored literal patterns: no nested quantifiers, no catastrophic backtracking. */
function literal(...values: string[]): RegExp[] {
  return values.map((value) => new RegExp(escapeLiteral(value), 'i'))
}

/** Small, reviewed expressions only (bounded whitespace classes, no nesting). */
function expression(...sources: string[]): RegExp[] {
  return sources.map((source) => new RegExp(source, 'i'))
}

const MOD_ACTIONS: DiagnosticActionId[] = ['disable-mod', 'verify-files', 'open-logs']
const JAVA_ACTIONS: DiagnosticActionId[] = ['install-java', 'choose-java']
const GRAPHICS_ACTIONS: DiagnosticActionId[] = ['open-settings', 'open-logs']
const DOWNLOAD_ACTIONS: DiagnosticActionId[] = ['retry-download', 'open-settings']

/**
 * Ordered catalog used by the analyzer. Rule ids are stable API: repair plans
 * and reports reference them, so prefer adding a rule over renaming one.
 */
export const RULES: DiagnosticRule[] = [
  /* Java runtime -------------------------------------------------------- */
  {
    id: 'java-unsupported-class-version',
    version: RULES_VERSION,
    category: 'java',
    confidence: 'high',
    title: 'Java 版本过低',
    summary: '游戏或 Mod 由更高版本的 Java 编译，当前 Java 无法加载；请安装或选择匹配的 Java。',
    patterns: literal('UnsupportedClassVersionError'),
    actions: JAVA_ACTIONS
  },
  {
    id: 'java-version-required',
    version: RULES_VERSION,
    category: 'java',
    confidence: 'medium',
    title: '需要特定 Java 版本',
    summary: '日志提示需要某个 Java 版本；请按实例元数据选择对应的 Java 运行时。',
    patterns: literal('requires Java', '需要 Java'),
    actions: JAVA_ACTIONS
  },
  {
    id: 'java-vm-create-failed',
    version: RULES_VERSION,
    category: 'java',
    confidence: 'high',
    title: '无法创建 Java 虚拟机',
    summary: 'Java 启动参数或运行时自身无法创建虚拟机；请检查所选 Java 与内存参数。',
    patterns: literal('Could not find or create the Java Virtual Machine'),
    actions: JAVA_ACTIONS
  },
  {
    id: 'java-not-found',
    version: RULES_VERSION,
    category: 'java',
    confidence: 'high',
    title: '找不到可用的 Java',
    summary: '启动器没有检测到可用的 Java 运行时；请安装或手动选择 Java。',
    patterns: expression(
      '\\bno\\s+java\\b',
      '\\bjava\\s+not\\s+found\\b',
      '找不到\\s*Java',
      '未检测到\\s*Java'
    ),
    actions: JAVA_ACTIONS
  },

  /* Memory -------------------------------------------------------------- */
  {
    id: 'memory-out-of-memory',
    version: RULES_VERSION,
    category: 'memory',
    confidence: 'high',
    title: '游戏内存不足',
    summary: '游戏运行时耗尽了 Java 堆内存；请在设置中提高实例内存上限并关闭占用较高的程序。',
    patterns: literal('OutOfMemoryError', 'Java heap space'),
    actions: ['open-settings']
  },
  {
    id: 'memory-insufficient',
    version: RULES_VERSION,
    category: 'memory',
    confidence: 'high',
    title: '系统可用内存不足',
    summary: '系统无法提供游戏所需内存；请降低其他程序占用或调整实例内存设置。',
    patterns: literal('There is insufficient memory'),
    actions: ['open-settings']
  },
  {
    id: 'memory-reserve-failed',
    version: RULES_VERSION,
    category: 'memory',
    confidence: 'high',
    title: '无法预留 Java 堆内存',
    summary: '为 Java 预留连续内存失败；请降低最大内存或关闭占用内存的程序后重试。',
    patterns: literal('Could not reserve enough space'),
    actions: ['open-settings']
  },

  /* Graphics / platform -------------------------------------------------- */
  {
    id: 'graphics-opengl-exception',
    version: RULES_VERSION,
    category: 'graphics',
    confidence: 'high',
    title: 'OpenGL 初始化失败',
    summary: '图形驱动或 OpenGL 能力不满足游戏要求；请更新显卡驱动并检查远程桌面或虚拟机限制。',
    patterns: literal('OpenGLException'),
    actions: GRAPHICS_ACTIONS
  },
  {
    id: 'graphics-pixel-format',
    version: RULES_VERSION,
    category: 'graphics',
    confidence: 'medium',
    title: '图形像素格式不受支持',
    summary: '显卡驱动未提供游戏需要的像素格式；请更新官方驱动或在设置中调整渲染选项。',
    patterns: literal('Pixel format not accelerated'),
    actions: GRAPHICS_ACTIONS
  },
  {
    id: 'graphics-glfw',
    version: RULES_VERSION,
    category: 'graphics',
    confidence: 'medium',
    title: '窗口或 GLFW 创建失败',
    summary: '游戏无法创建图形窗口；请检查显卡驱动、显示环境与启动参数。',
    patterns: literal('GLFW error', 'Failed to create window'),
    actions: GRAPHICS_ACTIONS
  },
  {
    id: 'graphics-unsupported-platform',
    version: RULES_VERSION,
    category: 'graphics',
    confidence: 'medium',
    title: '系统或架构不受支持',
    summary: '当前系统、架构或图形环境不受游戏或 Mod 支持；请更换匹配的运行环境。',
    patterns: literal('Unsupported OS/architecture'),
    actions: ['open-settings', 'open-logs']
  },
  {
    id: 'graphics-access-violation',
    version: RULES_VERSION,
    category: 'graphics',
    confidence: 'low',
    title: '进程发生访问冲突',
    summary: '游戏进程发生本机访问冲突，常见于图形驱动或本机组件问题，但仍可能由其他原因引起。',
    patterns: literal('EXCEPTION_ACCESS_VIOLATION'),
    actions: ['open-settings', 'open-logs', 'export-report']
  },

  /* Mods ----------------------------------------------------------------- */
  {
    id: 'mods-incompatible-set',
    version: RULES_VERSION,
    category: 'mods',
    confidence: 'high',
    title: 'Mod 组合不兼容',
    summary: '检测到不兼容的 Mod 组合；请停用相关 Mod 或改用兼容版本。',
    patterns: literal('Incompatible mod set'),
    actions: MOD_ACTIONS
  },
  {
    id: 'mods-missing-dependency',
    version: RULES_VERSION,
    category: 'mods',
    confidence: 'high',
    title: '缺少必需的 Mod 依赖',
    summary: '某个 Mod 缺少必需依赖或依赖版本不满足；请补齐或停用相关 Mod。',
    patterns: literal('Missing or unsupported mandatory dependencies'),
    actions: MOD_ACTIONS
  },
  {
    id: 'mods-required-mod',
    version: RULES_VERSION,
    category: 'mods',
    confidence: 'medium',
    title: 'Mod 依赖缺失或被拒绝',
    summary: '日志提示某个 Mod 需要另一个 Mod；请检查依赖关系并补齐或停用。',
    patterns: literal('requires mod'),
    actions: MOD_ACTIONS
  },
  {
    id: 'mods-duplicate',
    version: RULES_VERSION,
    category: 'mods',
    confidence: 'high',
    title: '检测到重复 Mod',
    summary: '存在重复的 Mod ID 或同功能 Mod；请保留一个版本后重试。',
    patterns: literal('Duplicate mod'),
    actions: MOD_ACTIONS
  },
  {
    id: 'mods-incompatible',
    version: RULES_VERSION,
    category: 'mods',
    confidence: 'medium',
    title: 'Mod 与当前版本不兼容',
    summary: '某个 Mod 与当前游戏或加载器版本不兼容；请更换匹配版本或停用该 Mod。',
    patterns: literal('is not compatible with'),
    actions: MOD_ACTIONS
  },
  {
    id: 'mods-mixin-failed',
    version: RULES_VERSION,
    category: 'mods',
    confidence: 'high',
    title: 'Mixin 注入失败',
    summary: 'Mixin 转换失败通常由 Mod 与游戏/其他 Mod 冲突引起；请定位并停用相关 Mod。',
    patterns: literal('Mixin apply failed', 'MixinTransformerError'),
    actions: MOD_ACTIONS
  },

  /* Integrity ------------------------------------------------------------ */
  {
    id: 'integrity-zip-end-header',
    version: RULES_VERSION,
    category: 'integrity',
    confidence: 'high',
    title: '压缩包结构损坏',
    summary: 'ZIP 或 JAR 文件头尾不完整，通常是下载中断或文件被截断；请校验并重新获取。',
    patterns: literal('zip END header not found'),
    actions: ['verify-files', 'retry-download']
  },
  {
    id: 'integrity-corrupt-jar',
    version: RULES_VERSION,
    category: 'integrity',
    confidence: 'high',
    title: 'JAR 文件已损坏',
    summary: 'Java 无法读取该 JAR；请校验受管文件并重新下载损坏项。',
    patterns: literal('Invalid or corrupt jarfile'),
    actions: ['verify-files', 'retry-download']
  },
  {
    id: 'integrity-read-error',
    version: RULES_VERSION,
    category: 'integrity',
    confidence: 'low',
    title: '读取文件时出错',
    summary: '日志中出现文件读取错误，可能指向损坏或不完整的资源，需要结合上下文确认。',
    patterns: literal('Error reading'),
    actions: ['verify-files', 'open-logs']
  },
  {
    id: 'integrity-download-failed',
    version: RULES_VERSION,
    category: 'integrity',
    confidence: 'medium',
    title: '文件下载失败',
    summary: '受管文件下载未完成；请重试下载，必要时切换下载源。',
    patterns: literal('Failed to download'),
    actions: ['retry-download', 'open-logs']
  },

  /* Auth ----------------------------------------------------------------- */
  {
    id: 'auth-invalid-session',
    version: RULES_VERSION,
    category: 'auth',
    confidence: 'high',
    title: '登录会话失效',
    summary: '当前账号会话已失效；请重新登录后再启动游戏。',
    patterns: literal('Invalid session'),
    actions: ['relogin']
  },
  {
    id: 'auth-verify-username',
    version: RULES_VERSION,
    category: 'auth',
    confidence: 'high',
    title: '用户名验证失败',
    summary: '服务器无法验证当前账号；请重新登录并确认账号有效。',
    patterns: literal('Failed to verify username'),
    actions: ['relogin']
  },
  {
    id: 'auth-servers-down',
    version: RULES_VERSION,
    category: 'auth',
    confidence: 'medium',
    title: '认证服务器不可用',
    summary: '认证服务器暂时不可用或无法连接；请稍后重试或重新登录。',
    patterns: literal('Authentication servers are down'),
    actions: ['relogin', 'open-logs']
  },
  {
    id: 'auth-invalid-credentials',
    version: RULES_VERSION,
    category: 'auth',
    confidence: 'high',
    title: '账号凭据无效',
    summary: '认证服务器拒绝了当前凭据；请重新登录并检查账号密码或角色。',
    patterns: literal('Invalid credentials'),
    actions: ['relogin']
  },

  /* Network -------------------------------------------------------------- */
  {
    id: 'network-unknown-host',
    version: RULES_VERSION,
    category: 'network',
    confidence: 'high',
    title: '无法解析服务器地址',
    summary: '域名解析失败；请检查网络、DNS 或代理设置后重试。',
    patterns: literal('UnknownHostException'),
    actions: DOWNLOAD_ACTIONS
  },
  {
    id: 'network-connect-exception',
    version: RULES_VERSION,
    category: 'network',
    confidence: 'high',
    title: '网络连接失败',
    summary: '无法建立到服务器的连接；请检查网络或代理设置后重试。',
    patterns: literal('ConnectException'),
    actions: DOWNLOAD_ACTIONS
  },
  {
    id: 'network-timeout',
    version: RULES_VERSION,
    category: 'network',
    confidence: 'medium',
    title: '网络连接超时',
    summary: '连接在超时时间内未完成；请检查网络质量或代理后重试。',
    patterns: literal('Connection timed out', 'connect timed out'),
    actions: DOWNLOAD_ACTIONS
  },
  {
    id: 'network-ssl-handshake',
    version: RULES_VERSION,
    category: 'network',
    confidence: 'high',
    title: 'TLS 握手失败',
    summary: 'TLS/SSL 握手失败，可能由代理、证书或系统时间引起；请检查代理与系统时间后重试。',
    patterns: literal('SSLHandshakeException'),
    actions: DOWNLOAD_ACTIONS
  },

  /* Storage -------------------------------------------------------------- */
  {
    id: 'storage-no-space',
    version: RULES_VERSION,
    category: 'storage',
    confidence: 'high',
    title: '磁盘空间不足',
    summary: '写入文件时磁盘已满；请清理空间或迁移到更大的磁盘后重试。',
    patterns: literal('No space left on device'),
    actions: ['open-settings', 'open-logs']
  },
  {
    id: 'storage-insufficient-space',
    version: RULES_VERSION,
    category: 'storage',
    confidence: 'medium',
    title: '可用空间不足',
    summary: '日志提示剩余空间不足；请清理磁盘后重试安装或下载。',
    patterns: literal('There is not enough space'),
    actions: ['open-settings']
  }
]

const CONFIDENCE_RANK: Record<DiagnosticConfidence, number> = {
  low: 0,
  medium: 1,
  high: 2
}

function evidenceLine(line: string): string {
  const redacted = redactText(line)
  return redacted.length > MAX_EVIDENCE_LENGTH ? redacted.slice(0, MAX_EVIDENCE_LENGTH) : redacted
}

/**
 * Matches a bounded line list against the catalog. Each rule contributes at
 * most one match: the first line that hits any of its patterns. If a duplicate
 * rule id ever appears, the higher-confidence definition wins.
 */
export function matchRules(lines: readonly string[]): RuleMatch[] {
  const matches = new Map<string, RuleMatch>()
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    for (const rule of RULES) {
      const existing = matches.get(rule.id)
      if (
        existing &&
        CONFIDENCE_RANK[existing.rule.confidence] >= CONFIDENCE_RANK[rule.confidence]
      ) {
        continue
      }
      if (!rule.patterns.some((pattern) => pattern.test(line))) continue
      matches.set(rule.id, {
        rule,
        matchedLine: evidenceLine(line),
        lineIndex: index
      })
    }
  }
  return [...matches.values()]
}
