import { computed, ref } from 'vue'
import { api } from '../api/client'
import { isAbortError, isApiRequestError, isUnconfirmed, presentError } from '../api/errors'
import type { Doctor, LoginPanel, Status } from '../api/types'
import {
  handleUnauthorized,
  onSessionCleared,
  syncSessionAfterCsrfError,
  useAuthSession,
} from './useAuthSession'
import { pushToast } from './useToast'

const POLL_INTERVAL_MS = 3000

const status = ref<Status | null>(null)
const statusLoading = ref(false)
const statusError = ref<{ title: string; detail: string; code: string } | null>(null)
const lastStatusAt = ref<number | null>(null)

const doctor = ref<Doctor | null>(null)
const doctorLoading = ref(false)
const doctorError = ref<{ title: string; detail: string; code: string } | null>(null)
const lastDoctorAt = ref<number | null>(null)

const qrPanel = ref<LoginPanel | null>(null)
const qrImage = ref<string | null>(null)
const qrLoading = ref(false)
const qrNotice = ref<string>('')
const qrUpdatedAt = ref<number | null>(null)

const loginActionBusy = ref(false)
const loginActionBanner = ref<{ tone: 'info' | 'warn' | 'danger' | 'ok'; title: string; detail: string; code?: string } | null>(null)

const loginAreaVisible = ref(true)
let doctorVisible = false
let actionSeq = 0

let pollingActive = false
let pollTimer: number | null = null
let statusController: AbortController | null = null
let statusSeq = 0

let doctorController: AbortController | null = null
let doctorSeq = 0

let qrController: AbortController | null = null
let qrSeq = 0

let visibilityListenerBound = false

export function clearQrImage(notice = ''): void {
  qrSeq += 1
  qrController?.abort()
  qrController = null
  qrLoading.value = false
  qrImage.value = null
  qrPanel.value = null
  qrUpdatedAt.value = null
  qrNotice.value = notice
}

export function resetConsoleData(): void {
  actionSeq++
  stopStatusPolling()
  status.value = null
  statusLoading.value = false
  statusError.value = null
  lastStatusAt.value = null
  doctor.value = null
  doctorLoading.value = false
  doctorError.value = null
  lastDoctorAt.value = null
  loginActionBusy.value = false
  loginActionBanner.value = null
}

onSessionCleared(() => {
  resetConsoleData()
})

function isQqLoggedIn(snapshot: Status | null): boolean {
  return Boolean(snapshot && snapshot.online && snapshot.identity === 'matched')
}

export function setLoginAreaVisible(visible: boolean): void {
  loginAreaVisible.value = visible
  if (!visible) {
    clearQrImage()
  } else if (status.value?.qrReady && !isQqLoggedIn(status.value)) {
    void fetchQrIfNeeded()
  }
}

export function setDoctorVisible(visible: boolean): void {
  doctorVisible = visible
  if (visible && document.visibilityState !== 'hidden') {
    void fetchDoctorNow()
  } else {
    doctorSeq++
    doctorController?.abort()
    doctorLoading.value = false
  }
}

function mayDisplayQr(s: Status | null): boolean {
  return Boolean(s?.state === 'login' && s.qrReady && s.detail === 'qr_ready' &&
    !s.online && !s.canContinue && !s.canRefresh && !statusError.value &&
    !loginActionBusy.value && loginAreaVisible.value && document.visibilityState !== 'hidden')
}

export async function fetchQrIfNeeded(): Promise<void> {
  const current = status.value
  if (!current || !mayDisplayQr(current)) {
    clearQrImage()
    return
  }

  qrController?.abort()
  qrController = new AbortController()
  const seq = ++qrSeq
  qrLoading.value = true
  qrNotice.value = ''

  try {
    const panel = await api.getLoginPanel(qrController.signal)
    if (seq !== qrSeq) return
    const latest = status.value
    if (!mayDisplayQr(latest) || latest?.bridgeGeneration !== current.bridgeGeneration ||
        panel.state !== 'login' || panel.detail !== 'qr_ready' || !panel.qrReady ||
        !panel.pngDataUrl?.startsWith('data:image/png;base64,')) {
      clearQrImage()
      if (panel.detail === 'confirm_phone') {
        qrNotice.value = '已扫码，请在手机 QQ 上确认本次登录。'
      } else if (panel.detail === 'qr_expired') {
        qrNotice.value = '二维码已过期，请手动点击刷新按钮获取新码。'
      }
      return
    }

    qrPanel.value = panel
    qrImage.value = panel.pngDataUrl
    qrUpdatedAt.value = Date.now()
  } catch (error: unknown) {
    if (isAbortError(error) || seq !== qrSeq) return
    clearQrImage()
    if (isApiRequestError(error)) {
      if (error.code === 'unauthorized') {
        await handleUnauthorized()
        return
      }
      if (error.code === 'qr_unavailable') {
        qrNotice.value = '二维码采集暂不可用（页面可能已切换或正在更新），将在下一轮状态刷新时自动重试。'
        return
      }
    }
    const info = presentError(error)
    qrNotice.value = `${info.title}：${info.detail}`
  } finally {
    if (seq === qrSeq) {
      qrLoading.value = false
    }
  }
}

export async function fetchStatusNow(): Promise<Status | null> {
  const { isAuthenticated } = useAuthSession()
  if (!isAuthenticated.value) return null

  statusController?.abort()
  statusController = new AbortController()
  const seq = ++statusSeq
  if (!status.value) {
    statusLoading.value = true
  }

  try {
    const next = await api.getStatus(statusController.signal)
    if (seq !== statusSeq) return null

    const prevDetail = status.value?.detail
    if (status.value?.bridgeGeneration !== next.bridgeGeneration) clearQrImage()
    status.value = next
    statusError.value = null
    lastStatusAt.value = Date.now()

    // 若已登录、非 qrReady、进入手机确认或重置中，立即清除旧二维码
    if (!mayDisplayQr(next)) {
      clearQrImage()
    } else if (!qrLoading.value) {
      // qrReady 且扫码区域可见：按需获取并随轮询保持最新
      void fetchQrIfNeeded()
    }

    if (prevDetail && prevDetail !== next.detail && isQqLoggedIn(next)) {
      loginActionBanner.value = null
    }
    return next
  } catch (error: unknown) {
    if (isAbortError(error) || seq !== statusSeq) return null
    clearQrImage()
    status.value = null
    if (isApiRequestError(error) && error.code === 'unauthorized') {
      await handleUnauthorized()
      return null
    }
    const info = presentError(error)
    statusError.value = { title: info.title, detail: info.detail, code: info.code }
    return null
  } finally {
    if (seq === statusSeq) {
      statusLoading.value = false
    }
  }
}

function scheduleNextPoll(): void {
  if (!pollingActive || document.visibilityState === 'hidden') return
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer)
  }
  pollTimer = window.setTimeout(async () => {
    if (!pollingActive || document.visibilityState === 'hidden') return
    if (doctorVisible && !doctorLoading.value) void fetchDoctorNow()
    await fetchStatusNow()
    scheduleNextPoll()
  }, POLL_INTERVAL_MS)
}

async function handleVisibilityChange(): Promise<void> {
  if (!pollingActive) return
  if (document.visibilityState === 'hidden') {
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer)
      pollTimer = null
    }
    statusSeq++
    statusController?.abort()
    setDoctorVisible(doctorVisible)
    clearQrImage()
    return
  }

  // 页面恢复可见：先核对会话，再恢复状态轮询
  const { refreshAuthState } = useAuthSession()
  const auth = await refreshAuthState({ silent: true })
  if (auth?.authenticated && pollingActive) {
    setDoctorVisible(doctorVisible)
    await fetchStatusNow()
    scheduleNextPoll()
  }
}

export function startStatusPolling(): void {
  if (pollingActive) return
  pollingActive = true
  if (!visibilityListenerBound) {
    document.addEventListener('visibilitychange', handleVisibilityChange)
    visibilityListenerBound = true
  }
  if (document.visibilityState === 'hidden') return
  void (async () => {
    await fetchStatusNow()
    scheduleNextPoll()
  })()
}

export function stopStatusPolling(): void {
  pollingActive = false
  statusSeq++
  clearQrImage()
  setDoctorVisible(false)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  visibilityListenerBound = false
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer)
    pollTimer = null
  }
  statusController?.abort()
}

export async function fetchDoctorNow(): Promise<Doctor | null> {
  const { isAuthenticated } = useAuthSession()
  if (!isAuthenticated.value) return null

  doctorController?.abort()
  doctorController = new AbortController()
  const seq = ++doctorSeq
  doctorLoading.value = true

  try {
    const data = await api.getDoctor(doctorController.signal)
    if (seq !== doctorSeq) return null
    doctor.value = data
    doctorError.value = null
    lastDoctorAt.value = Date.now()
    return data
  } catch (error: unknown) {
    if (isAbortError(error) || seq !== doctorSeq) return null
    if (isApiRequestError(error) && error.code === 'unauthorized') {
      await handleUnauthorized()
      return null
    }
    const info = presentError(error)
    doctorError.value = { title: info.title, detail: info.detail, code: info.code }
    return null
  } finally {
    if (seq === doctorSeq) {
      doctorLoading.value = false
    }
  }
}

export async function executeLoginAction(action: 'refresh' | 'continue'): Promise<void> {
  const { session } = useAuthSession()
  if (loginActionBusy.value || !session.value.csrfToken || status.value?.state !== 'login') return
  if (action === 'refresh' && !status.value?.canRefresh) return
  if (action === 'continue' && !status.value?.canContinue) return

  const seq = ++actionSeq
  const csrf = session.value.csrfToken
  loginActionBusy.value = true
  loginActionBanner.value = null
  clearQrImage()

  try {
    if (action === 'refresh') {
      await api.refreshLoginQr(csrf)
      if (seq !== actionSeq || csrf !== session.value.csrfToken) return
      loginActionBanner.value = {
        tone: 'ok',
        title: '已请求刷新二维码',
        detail: '客户端已确认刷新操作，正在同步新二维码图像。',
      }
      pushToast('二维码刷新请求已确认', 'ok')
    } else {
      await api.continueLogin(csrf)
      if (seq !== actionSeq || csrf !== session.value.csrfToken) return
      loginActionBanner.value = {
        tone: 'info',
        title: '已触发快速登录',
        detail: '按钮已交付客户端执行，请留意手机 QQ 确认提示并观察下方在线状态。',
      }
      pushToast('快速登录已触发，请查看手机提示', 'info')
    }
  } catch (error: unknown) {
    if (seq !== actionSeq || csrf !== session.value.csrfToken) return
    if (isApiRequestError(error)) {
      if (error.code === 'unauthorized') {
        await handleUnauthorized()
        return
      }
      if (error.code === 'csrf') {
        const stillSignedIn = await syncSessionAfterCsrfError()
        if (stillSignedIn) {
          loginActionBanner.value = {
            tone: 'warn',
            title: '安全令牌已刷新',
            detail: '未能执行本次操作（CSRF 校验未通过）。请手动再次确认后重试，系统不会自动重发。',
            code: error.code,
          }
        }
        return
      }
      if (isUnconfirmed(error)) {
        loginActionBanner.value = {
          tone: 'warn',
          title: '登录操作结果尚未确认',
          detail: '请先检查手机 QQ 提示并查看最新状态，切勿盲目重复点击。',
          code: error.code,
        }
        return
      }
    }
    const info = presentError(error)
    loginActionBanner.value = {
      tone: info.tone === 'danger' ? 'danger' : 'warn',
      title: info.title,
      detail: info.detail,
      code: info.code,
    }
  } finally {
    if (seq === actionSeq) {
      loginActionBusy.value = false
      await fetchStatusNow()
    }
  }
}

export async function preflightUnbindCheck(expectedBoundUin: string): Promise<{
  ok: boolean
  reason?: string
  latest?: Status | null
}> {
  const latest = await fetchStatusNow()
  if (!latest) {
    return { ok: false, reason: '无法重新核对当前绑定状态，请稍后再试。', latest: null }
  }
  if (latest.accountLocked) {
    return { ok: false, reason: '当前账号已被配置文件锁定，无法解绑。', latest }
  }
  if (!latest.boundUin) {
    return { ok: false, reason: '当前已无绑定的 QQ 账号，无需重复解绑。', latest }
  }
  if (latest.boundUin !== expectedBoundUin) {
    return {
      ok: false,
      reason: `检测到绑定账号已变更为 ${latest.boundUin}，已中止本次提交以防误操作。`,
      latest,
    }
  }
  return { ok: true, latest }
}

export function useConsoleState() {
  return {
    status,
    statusLoading,
    statusError,
    lastStatusAt,
    doctor,
    doctorLoading,
    doctorError,
    lastDoctorAt,
    qrPanel,
    qrImage,
    qrLoading,
    qrNotice,
    qrUpdatedAt,
    loginActionBusy,
    loginActionBanner,
    isQqOnlineMatched: computed(() => isQqLoggedIn(status.value)),
    startStatusPolling,
    stopStatusPolling,
    fetchStatusNow,
    fetchDoctorNow,
    fetchQrIfNeeded,
    clearQrImage,
    setLoginAreaVisible,
    setDoctorVisible,
    executeLoginAction,
    preflightUnbindCheck,
    resetConsoleData,
  }
}
