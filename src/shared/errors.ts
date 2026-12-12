export type ErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_CONFIGURED'
  | 'IO_ERROR'
  | 'INTERNAL_ERROR'
  | 'SETTINGS_INVALID'
  | 'SETTINGS_CORRUPTED'
  | 'SETTINGS_WRITE_FAILED'
  | 'LOCKED'
  | 'LOCK_STALE'
  | 'TASK_NOT_FOUND'
  | 'TASK_CONFLICT'
  | 'TASK_INTERRUPTED'
  | 'TASK_RUNNING'
  | 'TASK_CANCELLED'
  | 'INSTANCE_NOT_FOUND'
  | 'INSTANCE_INVALID'
  | 'INSTANCE_BUSY'
  | 'CONTENT_NOT_FOUND'
  | 'CONTENT_CONFLICT'
  | 'PACK_INVALID'
  | 'PACK_UNSUPPORTED'
  | 'PACK_PATH_UNSAFE'
  | 'PACK_HASH_MISMATCH'
  | 'PACK_DUPLICATE_MOD'
  | 'PACK_LIMIT_EXCEEDED'
  | 'MODPACK_FILES_MISSING'
  | 'LOADER_INSTALL_FAILED'
  | 'LOADER_UNSUPPORTED'
  | 'DOWNLOAD_FAILED'
  | 'DOWNLOAD_HASH_MISMATCH'
  | 'DOWNLOAD_CANCELLED'
  | 'SOURCE_UNAVAILABLE'
  | 'JAVA_NOT_FOUND'
  | 'JAVA_INCOMPATIBLE'
  | 'JAVA_PROBE_FAILED'
  | 'JAVA_INSTALL_FAILED'
  | 'AUTH_INVALID_CREDENTIALS'
  | 'AUTH_NETWORK'
  | 'AUTH_SESSION_EXPIRED'
  | 'AUTH_PROFILE_REQUIRED'
  | 'AUTH_PROFILE_INVALID'
  | 'AUTH_STORAGE_UNAVAILABLE'
  | 'AUTH_SERVER_ERROR'
  | 'LAUNCH_PRECHECK_FAILED'
  | 'LAUNCH_SPAWN_FAILED'
  | 'GAME_CRASHED'
  | 'AUTHLIB_UNAVAILABLE'
  | 'AUTHLIB_INTEGRITY_FAILED'
  | 'UPDATE_DISABLED'
  | 'UPDATE_UNAVAILABLE'
  | 'UPDATE_NO_MATCH'
  | 'ROOT_NOT_FOUND'
  | 'ROOT_INVALID'
  | 'ROOT_OVERLAP'
  | 'ROOT_OFFLINE'
  | 'ROOT_BUSY'
  | 'RESOURCE_UNAVAILABLE'
  | 'RESOURCE_NOT_FOUND'
  | 'RESOURCE_RESTRICTED'
  | 'RESOURCE_CONFLICT'
  | 'RESOURCE_PLAN_EXPIRED'
  | 'RESOURCE_PLAN_STALE'
  | 'RESOURCE_NO_COMPATIBLE_VERSION'
  | 'AUTH_ISSUER_INVALID'
  | 'AUTH_PROVIDER_UNAVAILABLE'
  | 'AUTH_DEVICE_FLOW'
  | 'AUTH_ENTITLEMENT_REQUIRED'
  | 'AUTH_OPERATION_NOT_FOUND'
  | 'DIAGNOSTICS_UNSUPPORTED'
  | 'REPAIR_PLAN_EXPIRED'
  | 'REPAIR_NOT_APPLICABLE'
  | 'STORAGE_INSUFFICIENT'
  | 'STORAGE_PLAN_EXPIRED'
  | 'CLEANUP_CONFLICT'
  | 'ENV_INVALID'
  | 'MIGRATION_FAILED'

export type ErrorStage =
  | 'settings'
  | 'download'
  | 'java'
  | 'install'
  | 'auth'
  | 'launch'
  | 'update'
  | 'diagnostics'
  | 'onboarding'
  | 'ipc'
  | 'resources'
  | 'storage'
  | 'migrate'
  | 'general'

export type NextAction =
  | 'retry'
  | 'reload'
  | 'configure'
  | 'choose-java'
  | 'install-java'
  | 'switch-source'
  | 'import-local'
  | 'login'
  | 'select-profile'
  | 'select-account'
  | 'open-skin-site'
  | 'confirm-registration'
  | 'open-logs'
  | 'open-settings'
  | 'download-manual'
  | 'export-report'

export interface BusinessError {
  code: ErrorCode
  message: string
  stage: ErrorStage
  retryable: boolean
  nextActions: NextAction[]
  context?: Record<string, string | number | boolean>
}

export const NEXT_ACTION_LABELS: Record<NextAction, string> = {
  retry: '重试',
  reload: '刷新',
  configure: '检查配置',
  'choose-java': '选择 Java',
  'install-java': '安装 Java',
  'switch-source': '切换下载源',
  'import-local': '改为本地导入',
  'login': '登录皮肤站',
  'select-profile': '选择角色',
  'select-account': '选择账号',
  'open-skin-site': '打开皮肤站',
  'confirm-registration': '确认已完成人工步骤',
  'open-logs': '打开日志',
  'open-settings': '打开设置',
  'download-manual': '手动下载',
  'export-report': '导出诊断'
}

interface CatalogEntry {
  message: string
  stage: ErrorStage
  retryable: boolean
  nextActions: NextAction[]
}

const CATALOG: Record<ErrorCode, CatalogEntry> = {
  INVALID_INPUT: {
    message: '请求参数无效，请检查输入后重试。',
    stage: 'general',
    retryable: false,
    nextActions: ['reload']
  },
  NOT_CONFIGURED: {
    message: '该功能尚未配置，暂时无法使用。',
    stage: 'general',
    retryable: false,
    nextActions: ['configure']
  },
  IO_ERROR: {
    message: '读写本地文件失败，请检查磁盘空间和权限。',
    stage: 'general',
    retryable: true,
    nextActions: ['retry', 'open-logs']
  },
  INTERNAL_ERROR: {
    message: '启动器内部错误，请重试或导出诊断日志。',
    stage: 'general',
    retryable: true,
    nextActions: ['retry', 'open-logs']
  },
  SETTINGS_INVALID: {
    message: '设置内容无效，未保存。',
    stage: 'settings',
    retryable: false,
    nextActions: ['reload']
  },
  SETTINGS_CORRUPTED: {
    message: '设置文件已损坏，原文件已备份并使用默认设置。',
    stage: 'settings',
    retryable: false,
    nextActions: ['open-logs']
  },
  SETTINGS_WRITE_FAILED: {
    message: '保存设置失败，请检查磁盘空间和写入权限。',
    stage: 'settings',
    retryable: true,
    nextActions: ['retry']
  },
  LOCKED: {
    message: '另一个操作正在使用该资源，请稍后重试。',
    stage: 'general',
    retryable: true,
    nextActions: ['retry']
  },
  LOCK_STALE: {
    message: '检测到上次异常退出留下的锁，已自动回收。',
    stage: 'general',
    retryable: false,
    nextActions: []
  },
  TASK_NOT_FOUND: {
    message: '找不到该任务。',
    stage: 'install',
    retryable: false,
    nextActions: ['reload']
  },
  TASK_CONFLICT: {
    message: '已有相同安装任务在进行中，已复用该任务。',
    stage: 'install',
    retryable: false,
    nextActions: []
  },
  TASK_INTERRUPTED: {
    message: '上次安装因应用退出而中断，请重试。',
    stage: 'install',
    retryable: true,
    nextActions: ['retry', 'import-local']
  },
  TASK_RUNNING: {
    message: '任务正在进行中。',
    stage: 'install',
    retryable: false,
    nextActions: []
  },
  TASK_CANCELLED: {
    message: '任务已取消，未提交实例。',
    stage: 'install',
    retryable: true,
    nextActions: ['retry']
  },
  INSTANCE_NOT_FOUND: {
    message: '找不到该实例。',
    stage: 'launch',
    retryable: false,
    nextActions: ['reload']
  },
  INSTANCE_INVALID: {
    message: '实例不完整，无法启动，请重新安装。',
    stage: 'launch',
    retryable: false,
    nextActions: ['retry', 'import-local']
  },
  INSTANCE_BUSY: {
    message: '该实例正在运行或正在安装，不能重复操作。',
    stage: 'launch',
    retryable: false,
    nextActions: []
  },
  CONTENT_NOT_FOUND: {
    message: '文件不存在，可能已被外部修改，请刷新后重试。',
    stage: 'general',
    retryable: false,
    nextActions: ['reload']
  },
  CONTENT_CONFLICT: {
    message: '目标文件已存在，无法完成该操作。',
    stage: 'general',
    retryable: false,
    nextActions: ['reload']
  },
  PACK_INVALID: {
    message: '整合包格式无效或已损坏。',
    stage: 'install',
    retryable: false,
    nextActions: ['import-local']
  },
  PACK_UNSUPPORTED: {
    message: '该整合包使用的游戏或加载器组合暂不支持。',
    stage: 'install',
    retryable: false,
    nextActions: ['import-local']
  },
  PACK_PATH_UNSAFE: {
    message: '整合包包含不安全的文件路径，已拒绝安装。',
    stage: 'install',
    retryable: false,
    nextActions: ['open-logs']
  },
  PACK_HASH_MISMATCH: {
    message: '整合包校验失败，文件可能不完整或被修改。',
    stage: 'install',
    retryable: true,
    nextActions: ['retry', 'import-local']
  },
  PACK_DUPLICATE_MOD: {
    message: '整合包包含重复的 Mod ID，已拒绝安装。',
    stage: 'install',
    retryable: false,
    nextActions: ['open-logs']
  },
  PACK_LIMIT_EXCEEDED: {
    message: '整合包超出安全解压限制，已拒绝安装。',
    stage: 'install',
    retryable: false,
    nextActions: ['open-logs']
  },
  MODPACK_FILES_MISSING: {
    message: '整合包包含受限或缺失的文件，请在官方页面手动下载后补充，再继续安装。',
    stage: 'install',
    retryable: false,
    nextActions: ['download-manual', 'import-local']
  },
  LOADER_INSTALL_FAILED: {
    message: '加载器安装失败，请重试或查看日志。',
    stage: 'install',
    retryable: true,
    nextActions: ['retry', 'open-logs']
  },
  LOADER_UNSUPPORTED: {
    message: '该游戏版本或加载器组合暂不支持。',
    stage: 'install',
    retryable: false,
    nextActions: ['reload']
  },
  DOWNLOAD_FAILED: {
    message: '下载失败，请检查网络或切换下载源后重试。',
    stage: 'download',
    retryable: true,
    nextActions: ['retry', 'switch-source']
  },
  DOWNLOAD_HASH_MISMATCH: {
    message: '下载文件校验不通过，不会标记为完成。',
    stage: 'download',
    retryable: true,
    nextActions: ['retry', 'switch-source']
  },
  DOWNLOAD_CANCELLED: {
    message: '下载已取消。',
    stage: 'download',
    retryable: true,
    nextActions: ['retry']
  },
  SOURCE_UNAVAILABLE: {
    message: '当前下载源不可用，请切换其他下载源。',
    stage: 'download',
    retryable: true,
    nextActions: ['switch-source', 'retry']
  },
  JAVA_NOT_FOUND: {
    message: '未找到可用的 Java，请安装或选择已有 Java。',
    stage: 'java',
    retryable: false,
    nextActions: ['install-java', 'choose-java']
  },
  JAVA_INCOMPATIBLE: {
    message: 'Java 版本或架构不满足游戏要求。',
    stage: 'java',
    retryable: false,
    nextActions: ['choose-java', 'install-java']
  },
  JAVA_PROBE_FAILED: {
    message: '无法检测该 Java 运行环境。',
    stage: 'java',
    retryable: false,
    nextActions: ['choose-java']
  },
  JAVA_INSTALL_FAILED: {
    message: 'Java 安装失败，请重试或手动选择已有 Java。',
    stage: 'java',
    retryable: true,
    nextActions: ['retry', 'choose-java']
  },
  AUTH_INVALID_CREDENTIALS: {
    message: '皮肤站账号或密码错误，请重新输入。',
    stage: 'auth',
    retryable: false,
    nextActions: ['login']
  },
  AUTH_NETWORK: {
    message: '连接皮肤站失败，请检查网络后重试。',
    stage: 'auth',
    retryable: true,
    nextActions: ['retry']
  },
  AUTH_SESSION_EXPIRED: {
    message: '登录会话已失效，请重新登录。',
    stage: 'auth',
    retryable: false,
    nextActions: ['login']
  },
  AUTH_PROFILE_REQUIRED: {
    message: '该账号有多个角色，请先选择角色。',
    stage: 'auth',
    retryable: false,
    nextActions: ['select-profile']
  },
  AUTH_PROFILE_INVALID: {
    message: '账号尚未创建可用角色，请先在皮肤站创建角色。',
    stage: 'auth',
    retryable: false,
    nextActions: ['open-skin-site']
  },
  AUTH_STORAGE_UNAVAILABLE: {
    message: '系统凭据存储不可用，登录仅在本次会话有效。',
    stage: 'auth',
    retryable: false,
    nextActions: []
  },
  AUTH_SERVER_ERROR: {
    message: '皮肤站返回异常响应，请稍后重试。',
    stage: 'auth',
    retryable: true,
    nextActions: ['retry']
  },
  LAUNCH_PRECHECK_FAILED: {
    message: '启动前检查未通过，未创建游戏进程。',
    stage: 'launch',
    retryable: false,
    nextActions: ['reload', 'open-logs']
  },
  LAUNCH_SPAWN_FAILED: {
    message: '无法启动游戏进程，请检查 Java 与实例文件。',
    stage: 'launch',
    retryable: true,
    nextActions: ['retry', 'open-logs']
  },
  GAME_CRASHED: {
    message: '游戏进程异常退出，请查看诊断日志。',
    stage: 'launch',
    retryable: true,
    nextActions: ['retry', 'open-logs']
  },
  AUTHLIB_UNAVAILABLE: {
    message: '认证组件获取失败，无法连接社团服务器；可重试或切换下载源。',
    stage: 'launch',
    retryable: true,
    nextActions: ['retry', 'switch-source', 'open-logs']
  },
  AUTHLIB_INTEGRITY_FAILED: {
    message: '认证组件校验失败，已拒绝启动；请重试重新获取。',
    stage: 'launch',
    retryable: true,
    nextActions: ['retry', 'switch-source', 'open-logs']
  },
  UPDATE_DISABLED: {
    message: '当前版本不检查启动器更新。',
    stage: 'update',
    retryable: false,
    nextActions: []
  },
  UPDATE_UNAVAILABLE: {
    message: '更新服务暂时不可用，不影响启动游戏。',
    stage: 'update',
    retryable: true,
    nextActions: ['retry']
  },
  UPDATE_NO_MATCH: {
    message: '暂未找到适配当前系统的启动器产物。',
    stage: 'update',
    retryable: false,
    nextActions: ['download-manual']
  },
  ROOT_NOT_FOUND: {
    message: '找不到该游戏目录，请重新登记。',
    stage: 'general',
    retryable: false,
    nextActions: ['reload']
  },
  ROOT_INVALID: {
    message: '该目录不能登记为游戏根目录。',
    stage: 'general',
    retryable: false,
    nextActions: ['reload']
  },
  ROOT_OVERLAP: {
    message: '该目录与已登记的游戏目录重叠或相同。',
    stage: 'general',
    retryable: false,
    nextActions: ['reload']
  },
  ROOT_OFFLINE: {
    message: '该游戏目录当前不可用，请连接磁盘或检查路径。',
    stage: 'general',
    retryable: true,
    nextActions: ['retry']
  },
  ROOT_BUSY: {
    message: '该目录正在执行其他操作，请稍后再试。',
    stage: 'general',
    retryable: true,
    nextActions: ['retry']
  },
  RESOURCE_UNAVAILABLE: {
    message: '该资源提供方当前不可用，请检查网络或配置。',
    stage: 'resources',
    retryable: true,
    nextActions: ['retry', 'configure']
  },
  RESOURCE_NOT_FOUND: {
    message: '找不到该资源或版本，可能已下架。',
    stage: 'resources',
    retryable: false,
    nextActions: ['reload']
  },
  RESOURCE_RESTRICTED: {
    message: '该资源限制了第三方下载，请在官方页面手动下载后本地补齐。',
    stage: 'resources',
    retryable: false,
    nextActions: ['download-manual', 'import-local']
  },
  RESOURCE_CONFLICT: {
    message: '资源与目标实例或依赖存在冲突。',
    stage: 'resources',
    retryable: false,
    nextActions: ['reload']
  },
  RESOURCE_PLAN_EXPIRED: {
    message: '安装计划已过期，请重新生成。',
    stage: 'resources',
    retryable: false,
    nextActions: ['reload']
  },
  RESOURCE_PLAN_STALE: {
    message: '实例或资源信息已变化，请重新确认安装计划。',
    stage: 'resources',
    retryable: false,
    nextActions: ['reload']
  },
  RESOURCE_NO_COMPATIBLE_VERSION: {
    message: '该资源没有适配当前游戏版本与加载器的版本。',
    stage: 'resources',
    retryable: false,
    nextActions: ['reload']
  },
  AUTH_ISSUER_INVALID: {
    message: '认证服务器地址无效，仅支持可访问的 HTTPS 根地址。',
    stage: 'auth',
    retryable: false,
    nextActions: ['reload']
  },
  AUTH_PROVIDER_UNAVAILABLE: {
    message: '该登录方式当前不可用。',
    stage: 'auth',
    retryable: false,
    nextActions: ['configure']
  },
  AUTH_DEVICE_FLOW: {
    message: 'Microsoft 登录未完成，请重新获取设备码。',
    stage: 'auth',
    retryable: true,
    nextActions: ['retry']
  },
  AUTH_ENTITLEMENT_REQUIRED: {
    message: '该 Microsoft 账号没有可用的 Minecraft 游戏权益。',
    stage: 'auth',
    retryable: false,
    nextActions: ['open-skin-site']
  },
  AUTH_OPERATION_NOT_FOUND: {
    message: '登录操作已结束或不存在，请重新开始。',
    stage: 'auth',
    retryable: false,
    nextActions: ['login']
  },
  DIAGNOSTICS_UNSUPPORTED: {
    message: '当前诊断信息不足，无法给出确定结论。',
    stage: 'diagnostics',
    retryable: false,
    nextActions: ['export-report']
  },
  REPAIR_PLAN_EXPIRED: {
    message: '修复计划已过期，请重新分析。',
    stage: 'diagnostics',
    retryable: false,
    nextActions: ['reload']
  },
  REPAIR_NOT_APPLICABLE: {
    message: '该修复不适用于当前实例状态。',
    stage: 'diagnostics',
    retryable: false,
    nextActions: ['reload']
  },
  STORAGE_INSUFFICIENT: {
    message: '目标磁盘空间不足，请清理空间后重试。',
    stage: 'storage',
    retryable: false,
    nextActions: ['open-settings']
  },
  STORAGE_PLAN_EXPIRED: {
    message: '清理计划已过期，请重新生成。',
    stage: 'storage',
    retryable: false,
    nextActions: ['reload']
  },
  CLEANUP_CONFLICT: {
    message: '有文件正在使用或已被引用，清理已停止。',
    stage: 'storage',
    retryable: false,
    nextActions: ['reload']
  },
  ENV_INVALID: {
    message: '配置文件解析失败，请检查格式。',
    stage: 'settings',
    retryable: false,
    nextActions: ['open-settings']
  },
  MIGRATION_FAILED: {
    message: '目录迁移未完成，原始数据仍保留。',
    stage: 'migrate',
    retryable: true,
    nextActions: ['retry', 'open-logs']
  }
}

export class BusinessErrorCarrier extends Error {
  constructor(readonly detail: BusinessError) {
    super(detail.message)
    this.name = 'BusinessErrorCarrier'
  }
}

export function unwrapBusinessError(value: unknown): BusinessError | undefined {
  if (isBusinessError(value)) return value
  if (value instanceof BusinessErrorCarrier) return value.detail
  return undefined
}

export function businessError(
  code: ErrorCode,
  options: {
    stage?: ErrorStage
    message?: string
    retryable?: boolean
    nextActions?: NextAction[]
    context?: BusinessError['context']
  } = {}
): BusinessError {
  const entry = CATALOG[code]
  return {
    code,
    message: options.message ?? entry.message,
    stage: options.stage ?? entry.stage,
    retryable: options.retryable ?? entry.retryable,
    nextActions: options.nextActions ?? entry.nextActions,
    ...(options.context ? { context: options.context } : {})
  }
}

export function isBusinessError(value: unknown): value is BusinessError {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<BusinessError>
  return (
    typeof candidate.code === 'string' &&
    candidate.code in CATALOG &&
    typeof candidate.message === 'string' &&
    typeof candidate.stage === 'string' &&
    typeof candidate.retryable === 'boolean' &&
    Array.isArray(candidate.nextActions)
  )
}

export function errorFromUnknown(
  error: unknown,
  fallbackCode: ErrorCode = 'INTERNAL_ERROR'
): BusinessError {
  const carried = unwrapBusinessError(error)
  if (carried) return carried
  if (error instanceof Error && error.name === 'AbortError') {
    return businessError('DOWNLOAD_CANCELLED')
  }
  return businessError(fallbackCode, {
    context: error instanceof Error ? { name: error.name } : undefined
  })
}
