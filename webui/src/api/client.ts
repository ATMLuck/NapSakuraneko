import type {
  ApiRoutes,
  UpdateCheck,
  AuthState,
  ChangePasswordBody,
  ConfigView,
  SavedConfig,
  SaveConfigBody,
  Doctor,
  ErrorCode,
  Health,
  LoginAction,
  LoginBody,
  LoginPanel,
  RuntimeLogs,
  ServiceAccepted,
  ServiceAction,
  SetupBody,
  Status,
  UnbindBody,
  UnbindResult,
} from './types'
import { ApiRequestError, isAbortError } from './errors'

export type ApiPath = keyof ApiRoutes

export type ApiRequestOptions<P extends ApiPath> = {
  signal?: AbortSignal
} & (ApiRoutes[P] extends { body: infer B } ? { body: B } : { body?: never }) &
  (ApiRoutes[P]['csrf'] extends true ? { csrf: string } : { csrf?: never })

const KNOWN_ERROR_CODES = new Set<string>([
  'control_disabled',
  'invalid_config',
  'config_changed',
  'config_readonly',
  'invalid_request',
  'invalid_path',
  'invalid_credentials_format',
  'unauthorized',
  'forbidden_origin',
  'csrf',
  'invalid_credentials',
  'already_initialized',
  'account_locked',
  'not_found',
  'method_not_allowed',
  'setup_required',
  'busy',
  'qr_unavailable',
  'login_unavailable',
  'not_bound',
  'binding_changed',
  'too_large',
  'json_required',
  'rate_limited',
  'unavailable',
  'outcome_unknown',
])

function parseRetryAfter(headerValue: string | null): number | null {
  if (!headerValue) return null
  const trimmed = headerValue.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const seconds = Number.parseInt(trimmed, 10)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Fail closed on proxy error objects returned as HTTP 200. Check the fields
// driving routing, sensitive actions and the nested objects read by templates.
function validResponse(path: ApiPath, data: Record<string, unknown>): boolean {
  if (path === '/api/v1/updates') {
    const version = (v: unknown): v is string =>
      typeof v === 'string' && /^(0|[1-9]\d{0,9})(\.(0|[1-9]\d{0,9})){2}$/.test(v) &&
      v.split('.').every(part => Number(part) <= 4294967295)
    const date = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v))
    const { status, currentVersion, latestVersion, release, checkedAt, cached, updateAvailable } = data
    if (!version(currentVersion) || typeof cached !== 'boolean' || !date(checkedAt) ||
        updateAvailable !== (status === 'available')) return false
    if (status === 'no_release' || status === 'unavailable' || status === 'rate_limited')
      return latestVersion === null && release === null
    if (!version(latestVersion) || !record(release)) return false
    const current = currentVersion.split('.').map(Number)
    const diff = latestVersion.split('.').map((n, i) => Number(n) - current[i]!).find(n => n !== 0) ?? 0
    return status === (diff > 0 ? 'available' : diff < 0 ? 'ahead' : 'current') &&
      release.tag === 'v' + latestVersion && date(release.publishedAt) &&
      release.url === 'https://github.com/ATMLuck/NapSakuraneko/releases/tag/v' + latestVersion &&
      typeof release.name === 'string' && release.name.length <= 257 &&
      typeof release.notes === 'string' && release.notes.length <= 16385
  }
  if (path === '/api/v1/logs') {
    return typeof data.controlEnabled === 'boolean' && Array.isArray(data.entries) &&
      data.entries.length <= 200 && data.entries.every(e =>
        record(e) && Number.isSafeInteger(e.id) && Number.isSafeInteger(e.time) &&
        typeof e.level === 'string' && ['info', 'warn', 'error'].includes(e.level) &&
        typeof e.source === 'string' && ['Core', 'WebUI', 'Storage', 'QQ', 'OneBot'].includes(e.source) &&
        typeof e.message === 'string' && (e.chat === undefined || (record(e.chat) &&
          (e.chat.direction === 'received' || e.chat.direction === 'sent') &&
          (e.chat.channel === 'private' || e.chat.channel === 'group') && typeof e.chat.text === 'string')))
  }
  if (path.startsWith('/api/v1/service/')) {
    return data.accepted === true && data.action === path.split('/').pop()
  }
  if (path === '/api/v1/config' || path === '/api/v1/config/save') {
    if (data.editable === false) return path === '/api/v1/config'
    const s = data.settings
    if (data.editable !== true || typeof data.revision !== 'string' || !/^[a-f0-9]{32}$/.test(data.revision) ||
        typeof data.restartRequired !== 'boolean' || typeof data.customToken !== 'boolean' ||
        typeof data.tokenConfigured !== 'boolean' ||
        !record(s) || !record(s.connection) || !record(s.access) || !record(s.storage) || !record(s.limits)) return false
    const ids = (a: unknown) => Array.isArray(a) && a.every(v => typeof v === 'string' && /^[1-9]\d*$/.test(v))
    return typeof s.logQrCode === 'boolean' && typeof s.connection.url === 'string' &&
      typeof s.access.allowAllPrivate === 'boolean' && typeof s.access.allowAllGroups === 'boolean' &&
      ids(s.access.privateUins) && ids(s.access.groupUins) &&
      [s.connection.heartInterval, s.connection.reconnectInterval, s.connection.reconnectMaxInterval,
        s.storage.snapshotRetentionDays, s.storage.mappingRetentionDays, s.limits.maxFrameBytes,
        s.limits.maxImageBytes, s.limits.queueItems, s.limits.queueBytes, s.limits.queryTimeoutMs,
        s.limits.sendTimeoutMs, s.limits.imageTimeoutMs].every(n => Number.isSafeInteger(n) && Number(n) > 0)
  }
  if (path === '/healthz') return typeof data.live === 'boolean'
  if (path.startsWith('/api/v1/auth/')) {
    if (typeof data.initialized !== 'boolean' || typeof data.authenticated !== 'boolean' ||
        typeof data.username !== 'string' || typeof data.csrfToken !== 'string') return false
    if (path.endsWith('/setup') || path.endsWith('/login')) {
      if (!data.authenticated) return false
    } else if (!path.endsWith('/state') && data.authenticated) return false
    return data.authenticated
      ? data.initialized && !!data.username && /^[a-f0-9]{64}$/.test(data.csrfToken)
      : !data.username && !data.csrfToken
  }
  if (path === '/api/v1/qq/unbind') return data.boundUin === '' && data.accountLocked === false
  if (path.endsWith('/refresh') || path.endsWith('/continue')) return data.outcome === 'confirmed'
  if (typeof data.state !== 'string' || typeof data.detail !== 'string' ||
      typeof data.canRefresh !== 'boolean' || typeof data.canContinue !== 'boolean' ||
      typeof data.qrReady !== 'boolean') return false
  if (path.endsWith('/qr')) return !data.qrReady || (typeof data.pngDataUrl === 'string' &&
    data.pngDataUrl.startsWith('data:image/png;base64,'))
  if (!record(data.access) || !record(data.work) || !record(data.messages) || !record(data.capabilities) ||
      typeof data.online !== 'boolean' || typeof data.ready !== 'boolean' ||
      typeof data.identity !== 'string') return false
  if (path.endsWith('/status')) return typeof data.accountLocked === 'boolean' &&
    typeof data.boundUin === 'string' && /^\d*$/.test(data.boundUin)
  const receipts = data.sendReceipts
  if (receipts !== undefined && (!record(receipts) ||
      ![receipts.readback, receipts.clockSkew, receipts.maxSendMs].every(
        value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
      typeof receipts.lastUnknown !== 'string')) return false
  return Array.isArray(data.missingCapabilities) && record(data.recalls) && record(data.images) &&
    record(data.directories) && record(data.directories.runtime) && record(data.directories.state)
}

export async function apiRequest<P extends ApiPath>(
  path: P,
  options: ApiRequestOptions<P>
): Promise<ApiRoutes[P]['response']> {
  const { body, csrf, signal } = options as {
    body?: unknown
    csrf?: string
    signal?: AbortSignal
  }
  const isPost = body !== undefined
  const headers = new Headers()
  if (isPost) {
    headers.set('Content-Type', 'application/json')
  }
  if (csrf !== undefined) {
    headers.set('X-NS-CSRF', csrf)
  }

  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(cancel, 16000)
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  let res: Response
  let payload: unknown = null
  try {
    res = await fetch(path, {
      method: isPost ? 'POST' : 'GET',
      headers,
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      body: isPost ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: controller.signal,
    })
    const type = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (type === 'application/json') payload = await res.json()
  } catch (error: unknown) {
    if (signal?.aborted || (isAbortError(error) && !controller.signal.aborted)) throw error
    if (error instanceof SyntaxError) throw new ApiRequestError(0, 'unexpected_response', null)
    throw new ApiRequestError(0, 'network_error', null)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }

  if (!res.ok || (path.startsWith('/api/v1/service/') && res.status !== 202) ||
      !record(payload) || !validResponse(path, payload)) {
    const rawCode = record(payload) && typeof payload.error === 'string' ? payload.error : null
    const code: ErrorCode | 'unexpected_response' =
      rawCode && KNOWN_ERROR_CODES.has(rawCode) ? (rawCode as ErrorCode) : 'unexpected_response'
    throw new ApiRequestError(res.status, code, parseRetryAfter(res.headers.get('Retry-After')))
  }

  return payload as ApiRoutes[P]['response']
}

export const api = {
  getUpdates(signal?: AbortSignal): Promise<UpdateCheck> {
    return apiRequest('/api/v1/updates', { signal })
  },
  getLogs(signal?: AbortSignal): Promise<RuntimeLogs> {
    return apiRequest('/api/v1/logs', { signal })
  },
  service(action: ServiceAction, password: string, csrf: string): Promise<ServiceAccepted> {
    return apiRequest(`/api/v1/service/${action}`, { body: { password }, csrf })
  },
  getConfig(signal?: AbortSignal): Promise<ConfigView> {
    return apiRequest('/api/v1/config', { signal })
  },
  saveConfig(body: SaveConfigBody, csrf: string): Promise<SavedConfig> {
    return apiRequest('/api/v1/config/save', { body, csrf })
  },
  getHealth(signal?: AbortSignal): Promise<Health> {
    return apiRequest('/healthz', { signal })
  },
  getAuthState(signal?: AbortSignal): Promise<AuthState> {
    return apiRequest('/api/v1/auth/state', { signal })
  },
  setupAdmin(body: SetupBody): Promise<AuthState> {
    return apiRequest('/api/v1/auth/setup', { body })
  },
  loginAdmin(body: LoginBody): Promise<AuthState> {
    return apiRequest('/api/v1/auth/login', { body })
  },
  logoutAdmin(csrf: string): Promise<AuthState> {
    return apiRequest('/api/v1/auth/logout', { body: {}, csrf })
  },
  changeAdminPassword(body: ChangePasswordBody, csrf: string): Promise<AuthState> {
    return apiRequest('/api/v1/auth/password', { body, csrf })
  },
  getStatus(signal?: AbortSignal): Promise<Status> {
    return apiRequest('/api/v1/status', { signal })
  },
  getDoctor(signal?: AbortSignal): Promise<Doctor> {
    return apiRequest('/api/v1/doctor', { signal })
  },
  getLoginPanel(signal?: AbortSignal): Promise<LoginPanel> {
    return apiRequest('/api/v1/qq/login/qr', { signal })
  },
  refreshLoginQr(csrf: string): Promise<LoginAction> {
    return apiRequest('/api/v1/qq/login/refresh', { body: {}, csrf })
  },
  continueLogin(csrf: string): Promise<LoginAction> {
    return apiRequest('/api/v1/qq/login/continue', { body: {}, csrf })
  },
  unbindAccount(body: UnbindBody, csrf: string): Promise<UnbindResult> {
    return apiRequest('/api/v1/qq/unbind', { body, csrf })
  },
}
