import type { ClientErrorCode } from './types'

export class ApiRequestError extends Error {
  readonly status: number
  readonly code: ClientErrorCode
  readonly retryAfter: number | null

  constructor(status: number, code: ClientErrorCode, retryAfter: number | null = null) {
    super(code)
    this.name = 'ApiRequestError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof DOMException
      ? error.name === 'AbortError'
      : typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error as { name?: unknown }).name === 'AbortError'
  )
}

export function isApiRequestError(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError
}

export function isUnconfirmed(error: ApiRequestError): boolean {
  return ['network_error', 'unexpected_response', 'unavailable', 'outcome_unknown'].includes(error.code)
}

export interface ErrorPresentation {
  title: string
  detail: string
  tone: 'warning' | 'danger' | 'info'
}

const ERROR_CATALOG: Record<ClientErrorCode, ErrorPresentation> = {
  control_disabled: {
    title: '当前实例不支持服务控制',
    detail: '请使用客户端镜像的正常部署模式。受限联调期间禁用重启和关机。',
    tone: 'warning',
  },
  invalid_config: {
    title: '配置未通过校验',
    detail: '请检查连接地址、令牌格式、名单和各项范围。当前配置未更改。',
    tone: 'warning',
  },
  config_changed: {
    title: '配置已更新',
    detail: '请重新读取最新配置后再编辑，避免覆盖其他页面的更改。',
    tone: 'warning',
  },
  config_readonly: {
    title: '当前配置为只读',
    detail: '文件模式和受限联调模式禁止通过 WebUI 修改配置。',
    tone: 'info',
  },
  invalid_request: {
    title: '请求格式无效',
    detail: '请求参数或字段结构不被服务端接受，请刷新页面后重试。',
    tone: 'warning',
  },
  invalid_path: {
    title: '请求路径非法',
    detail: '路径格式不合法，请确认访问地址未包含非法字符或查询串。',
    tone: 'warning',
  },
  invalid_credentials_format: {
    title: '凭据格式不符合要求',
    detail: '用户名需为 3–32 位 ASCII 字母/数字/_/-，新密码至少 10 个字符且不超过 256 字节、不含空字符。',
    tone: 'warning',
  },
  unauthorized: {
    title: '管理员会话已失效',
    detail: '当前登录会话已过期、被退出或服务端已重启，请重新登录。',
    tone: 'info',
  },
  forbidden_origin: {
    title: '来源校验未通过',
    detail: '请检查浏览器地址与反向代理配置，确保保留 Host、正确覆盖 X-Forwarded-Proto 且与 webui.publicUrl 一致。',
    tone: 'danger',
  },
  csrf: {
    title: '安全令牌已过期',
    detail: '可能因其他标签页重新登录导致 CSRF 令牌变更。已重新同步会话，请手动再次确认本次操作。',
    tone: 'warning',
  },
  invalid_credentials: {
    title: '凭据核验未通过',
    detail: '管理员账号、密码或初始化引导码不正确，请检查大小写与字符后重试。',
    tone: 'danger',
  },
  already_initialized: {
    title: '管理员已完成初始化',
    detail: '系统已存在管理员账号，正在为您切换至管理员登录界面。',
    tone: 'info',
  },
  account_locked: {
    title: '当前账号已由配置锁定',
    detail: '配置文件显式指定了 account.expectedUin，禁止在 WebUI 执行解绑操作。',
    tone: 'warning',
  },
  not_found: {
    title: '接口或资源不存在',
    detail: '目标路径未匹配到受支持的管理接口。',
    tone: 'warning',
  },
  method_not_allowed: {
    title: '请求方法不受支持',
    detail: '当前端点不允许使用该 HTTP 方法。',
    tone: 'warning',
  },
  setup_required: {
    title: '尚未初始化管理员',
    detail: '系统处于首次启动状态，请先完成一次性引导码初始化。',
    tone: 'info',
  },
  busy: {
    title: '服务正忙于其他关键操作',
    detail: '当前存在并发的凭据核验、登录操作或存储暂不可用，请稍后刷新状态再试。',
    tone: 'warning',
  },
  qr_unavailable: {
    title: '二维码暂时无法获取',
    detail: '登录页面已切换、图像校验未通过或存在并发采集，已清除旧码，请等待下一轮状态刷新。',
    tone: 'info',
  },
  login_unavailable: {
    title: '当前登录状态不支持该操作',
    detail: '原生登录页面可能已变化或对应按钮不可用，请查看最新状态后再决定操作。',
    tone: 'warning',
  },
  not_bound: {
    title: '当前未绑定 QQ 账号',
    detail: '系统内没有已绑定的账号记录，无需执行解绑。',
    tone: 'info',
  },
  binding_changed: {
    title: '绑定账号在核验期间发生变化',
    detail: '为防止误解绑，本次操作已中止。已刷新最新账号信息，请重新核对。',
    tone: 'warning',
  },
  too_large: {
    title: '请求体积超出限制',
    detail: '请求头或请求体超过 8192 字节上限。',
    tone: 'warning',
  },
  json_required: {
    title: '必须以 JSON 提交',
    detail: 'POST 请求需要携带 application/json 类型头与合法 JSON 对象。',
    tone: 'warning',
  },
  rate_limited: {
    title: '验证失败次数过多，已触发临时冷却',
    detail: '请等待倒计时结束后再重新提交凭据。',
    tone: 'danger',
  },
  unavailable: {
    title: '管理服务暂时不可用',
    detail: '后端处理遇到内部异常或存储故障，请检查服务健康状态并核对原操作是否已生效。',
    tone: 'danger',
  },
  outcome_unknown: {
    title: '操作已交付客户端，结果尚未确认',
    detail: '超时未取得可靠回执。请检查手机 QQ 提示并刷新下方状态，切勿盲目重复提交。',
    tone: 'warning',
  },
  network_error: {
    title: '无法连接管理服务',
    detail: '网络连接中断或服务尚未监听 6960 端口。请确认容器运行正常且代理配置无误后重试。',
    tone: 'danger',
  },
  unexpected_response: {
    title: '收到非预期响应格式',
    detail: '服务端或反向代理返回了非 JSON 内容（例如网关错误页），请核对代理转发与服务状态。',
    tone: 'danger',
  },
}

export function presentError(error: unknown, fallbackContext?: string): ErrorPresentation & { code: string } {
  if (isApiRequestError(error)) {
    const entry = ERROR_CATALOG[error.code]
    if (error.code === 'rate_limited' && error.retryAfter && error.retryAfter > 0) {
      return {
        ...entry,
        detail: `服务端已限流，请在 ${error.retryAfter} 秒后重试。`,
        code: error.code,
      }
    }
    if (error.code === 'invalid_credentials' && fallbackContext) {
      return {
        ...entry,
        detail: fallbackContext,
        code: error.code,
      }
    }
    return { ...entry, code: error.code }
  }
  return {
    title: '请求出现异常',
    detail: fallbackContext || '未能完成与管理服务的通信，请刷新状态后确认结果。',
    tone: 'danger',
    code: 'unknown',
  }
}
