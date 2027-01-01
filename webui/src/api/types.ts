// NapSakuraneko WebUI HTTP v1 · E4
// 与 arch-docs/webui-api.d.ts 保持完全同步，仅描述传输格式，不执行运行时存储。

export type Health = {
  live: boolean
}

export type SetupBody = {
  setupCode: string
  username: string
  password: string
}

export type LoginBody = {
  username: string
  password: string
}

export type ChangePasswordBody = {
  currentPassword: string
  newPassword: string
}

export type UnbindBody = {
  password: string
}

export type EmptyBody = Record<string, never>

export type AuthState = {
  initialized: boolean
  authenticated: boolean
  username: string
  csrfToken: string
}

export type QqState =
  | 'disconnected'
  | 'starting'
  | 'login'
  | 'online'
  | 'offline'
  | 'unavailable'
  | 'mismatch'
  | 'resetting'

export type Identity = 'unbound' | 'unverified' | 'matched' | 'mismatch'

export type WsState = 'waiting_token' | 'waiting_qq' | 'connecting' | 'connected' | 'backoff' | 'auth_failed'

export type LoginPanel = {
  state: QqState
  detail: string
  canContinue: boolean
  canRefresh: boolean
  qrReady: boolean
  pngDataUrl?: string
}

export type LoginAction = {
  outcome: 'confirmed'
}

export type UnbindResult = {
  boundUin: ''
  accountLocked: false
}

export type Access = {
  allowAllPrivate: boolean
  allowAllGroups: boolean
  privateCount: number
  groupCount: number
  validation: boolean
  loginOnly: boolean
  features: boolean
  mentionOnly: boolean
  images: boolean
}

export type Work = {
  items: number
  bytes: number
  droppedEvents: number
  wsItems: number
  wsBytes: number
}

export type Messages = {
  reported: number
  duplicates: number
  confirmed: number
  unknown: number
  rejected: number
}

export type Capabilities = Record<string, boolean>

export type Snapshot = {
  mode: 'client'
  webuiEnabled: boolean
  live: boolean
  bridge: boolean
  state: QqState
  detail: string
  canContinue: boolean
  canRefresh: boolean
  qrReady: boolean
  online: boolean
  identity: Identity
  ready: boolean
  reason: string
  storageHealthy: boolean
  clientVersion: string
  msfState: number
  lastReportAgeMs: number
  qqEpoch: number
  bridgeGeneration: number
  qqDisconnects: number
  qqRecoveries: number
  lastOfflineReason: string
  wsState: WsState
  wsGeneration: number
  wsFailures: number
  heartbeatsQueued: number
  heartbeatsWritten: number
  lastHeartbeatAt: number
  memberQueries: number
  memberFailures: number
  capabilities: Capabilities
  work: Work
  access: Access
  messages: Messages
}

export type Status = Snapshot & {
  boundUin: string
  accountLocked: boolean
}

export type DirectoryCheck = {
  owned: boolean
  private: boolean
  accessible: boolean
}

export type Directories = {
  runtime: DirectoryCheck
  state: DirectoryCheck
  profile?: DirectoryCheck
}

export type Recalls = {
  confirmed: number
  failed: number
  unknown: number
  notices: number
}

export type Images = {
  reported: number
  confirmed: number
  failed: number
  pending: number
}

export type SendReceipts = {
  readback: number
  clockSkew: number
  maxSendMs: number
  lastUnknown: '' | 'native_pending' | 'native_error' | 'echo_missing' | 'echo_pending'
    | 'echo_mismatch' | 'echo_invalid_time' | 'unclassified'
}

export type Doctor = Snapshot & {
  sendReceipts?: SendReceipts
  version: string
  directories: Directories
  missingCapabilities: string[]
  recalls: Recalls
  incomingReplies: number
  unresolvedReplies: number
  snapshotHits: number
  images: Images
}

export type ClientSettings = {
  access: {
    allowAllPrivate: boolean
    allowAllGroups: boolean
    privateUins: string[]
    groupUins: string[]
  }
  connection: {
    url: string
    heartInterval: number
    reconnectInterval: number
    reconnectMaxInterval: number
  }
  storage: {
    snapshotRetentionDays: number
    mappingRetentionDays: number
  }
  limits: {
    maxFrameBytes: number
    maxImageBytes: number
    queueItems: number
    queueBytes: number
    queryTimeoutMs: number
    sendTimeoutMs: number
    imageTimeoutMs: number
  }
  logQrCode: boolean
}

export type SavedConfig = {
  editable: true
  revision: string
  restartRequired: boolean
  customToken: boolean
  tokenConfigured: boolean
  settings: ClientSettings
}

export type ConfigView = { editable: false } | SavedConfig

export type SaveConfigBody = {
  revision: string
  settings: ClientSettings | null
  token: string
  password: string
}

export type LogEntry = {
  id: number
  time: number
  level: 'info' | 'warn' | 'error'
  source: 'Core' | 'WebUI' | 'Storage' | 'QQ' | 'OneBot'
  message: string
  chat?: { direction: 'received' | 'sent'; channel: 'private' | 'group'; text: string }
}

export type RuntimeLogs = { controlEnabled: boolean; entries: LogEntry[] }
export type ServiceAction = 'restart' | 'shutdown'
export type ServiceBody = { password: string }
export type ServiceAccepted = { accepted: true; action: ServiceAction }

export type ErrorCode =
  | 'control_disabled'
  | 'invalid_config'
  | 'config_changed'
  | 'config_readonly'
  | 'invalid_request'
  | 'invalid_path'
  | 'invalid_credentials_format'
  | 'unauthorized'
  | 'forbidden_origin'
  | 'csrf'
  | 'invalid_credentials'
  | 'already_initialized'
  | 'account_locked'
  | 'not_found'
  | 'method_not_allowed'
  | 'setup_required'
  | 'busy'
  | 'qr_unavailable'
  | 'login_unavailable'
  | 'not_bound'
  | 'binding_changed'
  | 'too_large'
  | 'json_required'
  | 'rate_limited'
  | 'unavailable'
  | 'outcome_unknown'

export type LocalErrorCode = 'network_error' | 'unexpected_response'

export type ClientErrorCode = ErrorCode | LocalErrorCode

export type ApiError = {
  error: ErrorCode
}

export type UpdateStatus = 'available' | 'current' | 'ahead' | 'no_release' | 'unavailable' | 'rate_limited'
export interface UpdateCheck {
  status: UpdateStatus
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  release: { tag: string; name: string; publishedAt: string; notes: string; url: string } | null
  checkedAt: string
  cached: boolean
}

export interface ApiRoutes {
  '/api/v1/updates': { method: 'GET'; csrf: false; response: UpdateCheck }
  '/api/v1/logs': { method: 'GET'; csrf: false; response: RuntimeLogs }
  '/api/v1/service/restart': { method: 'POST'; body: ServiceBody; csrf: true; response: ServiceAccepted }
  '/api/v1/service/shutdown': { method: 'POST'; body: ServiceBody; csrf: true; response: ServiceAccepted }
  '/api/v1/config': { method: 'GET'; csrf: false; response: ConfigView }
  '/api/v1/config/save': { method: 'POST'; body: SaveConfigBody; csrf: true; response: SavedConfig }
  '/healthz': { method: 'GET'; csrf: false; response: Health }
  '/api/v1/auth/state': { method: 'GET'; csrf: false; response: AuthState }
  '/api/v1/auth/setup': { method: 'POST'; body: SetupBody; csrf: false; response: AuthState }
  '/api/v1/auth/login': { method: 'POST'; body: LoginBody; csrf: false; response: AuthState }
  '/api/v1/auth/logout': { method: 'POST'; body: EmptyBody; csrf: true; response: AuthState }
  '/api/v1/auth/password': { method: 'POST'; body: ChangePasswordBody; csrf: true; response: AuthState }
  '/api/v1/status': { method: 'GET'; csrf: false; response: Status }
  '/api/v1/doctor': { method: 'GET'; csrf: false; response: Doctor }
  '/api/v1/qq/login/qr': { method: 'GET'; csrf: false; response: LoginPanel }
  '/api/v1/qq/login/refresh': { method: 'POST'; body: EmptyBody; csrf: true; response: LoginAction }
  '/api/v1/qq/login/continue': { method: 'POST'; body: EmptyBody; csrf: true; response: LoginAction }
  '/api/v1/qq/unbind': { method: 'POST'; body: UnbindBody; csrf: true; response: UnbindResult }
}
