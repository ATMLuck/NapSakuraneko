import { describe, expect, it, vi, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import QqLoginPanel from '../components/QqLoginPanel.vue'
import DoctorPanel from '../components/DoctorPanel.vue'
import ConfigPanel from '../components/ConfigPanel.vue'
import LogPanel from '../components/LogPanel.vue'
import ServiceTransition from '../components/ServiceTransition.vue'
import type { Doctor, Status } from '../api/types'
import { applyAuthState, handleUnauthorized, refreshAuthState, useAuthSession } from '../composables/useAuthSession'
import { api } from '../api/client'
import { ApiRequestError } from '../api/errors'
import { resetRateLimitCooldown } from '../composables/useRateLimit'
import {
  clearQrImage,
  fetchQrIfNeeded,
  preflightUnbindCheck,
  resetConsoleData,
  useConsoleState,
} from '../composables/useConsoleState'

function makeStatus(overrides: Partial<Status> = {}): Status {
  return {
    mode: 'client',
    webuiEnabled: true,
    live: true,
    bridge: true,
    state: 'login',
    detail: 'qr_ready',
    canContinue: false,
    canRefresh: false,
    qrReady: true,
    online: false,
    identity: 'unbound',
    ready: false,
    reason: 'login',
    storageHealthy: true,
    clientVersion: '3.2.36-000',
    msfState: -1,
    lastReportAgeMs: 12,
    qqEpoch: 0,
    bridgeGeneration: 1,
    qqDisconnects: 0,
    qqRecoveries: 0,
    lastOfflineReason: '',
    wsState: 'waiting_qq',
    wsGeneration: 0,
    wsFailures: 0,
    heartbeatsQueued: 0,
    heartbeatsWritten: 0,
    lastHeartbeatAt: 0,
    memberQueries: 0,
    memberFailures: 0,
    capabilities: { 'session.qr': true, 'session.status': true },
    work: { items: 0, bytes: 0, droppedEvents: 0, wsItems: 0, wsBytes: 0 },
    access: {
      allowAllPrivate: false,
      allowAllGroups: false,
      privateCount: 0,
      groupCount: 0,
      validation: false,
      loginOnly: false,
      features: false,
      mentionOnly: false,
      images: false,
    },
    messages: { reported: 0, duplicates: 0, confirmed: 0, unknown: 0, rejected: 0 },
    boundUin: '',
    accountLocked: false,
    ...overrides,
  }
}

function makeDoctor(overrides: Partial<Doctor> = {}): Doctor {
  const base = makeStatus({ online: true, identity: 'matched', state: 'online', qrReady: false })
  const { boundUin: _u, accountLocked: _l, ...snap } = base
  return {
    ...snap,
    version: '1.0.0',
    directories: {
      runtime: { owned: true, private: true, accessible: true },
      state: { owned: true, private: true, accessible: true },
    },
    missingCapabilities: ['image.send', 'message.recall'],
    recalls: { confirmed: 1, failed: 0, unknown: 0, notices: 2 },
    incomingReplies: 3,
    unresolvedReplies: 0,
    snapshotHits: 5,
    images: { reported: 2, confirmed: 1, failed: 0, pending: 0 },
    ...overrides,
  }
}

describe('QqLoginPanel and DoctorPanel', () => {
  afterEach(() => {
    resetConsoleData()
    resetRateLimitCooldown()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('hides QR image on confirm_phone and hides login actions once online+matched', () => {
    const confirmWrap = mount(QqLoginPanel, {
      props: {
        status: makeStatus({ detail: 'confirm_phone', qrReady: false }),
        qrImage: 'data:image/png;base64,AAAA',
        qrLoading: false,
        qrNotice: '',
        actionBusy: false,
        actionBanner: null,
      },
    })
    expect(confirmWrap.find('img.qr-img').exists()).toBe(false)
    expect(confirmWrap.text()).toContain('请在手机 QQ 上确认登录')

    const onlineWrap = mount(QqLoginPanel, {
      props: {
        status: makeStatus({
          state: 'online',
          online: true,
          identity: 'matched',
          qrReady: false,
          canContinue: true,
          boundUin: '91002',
          wsState: 'connected',
          wsGeneration: 1,
          ready: false,
          reason: 'no_conversations',
        }),
        qrImage: null,
        qrLoading: false,
        qrNotice: '',
        actionBusy: false,
        actionBanner: null,
      },
    })
    expect(onlineWrap.text()).toContain('QQ 已在线并完成身份核验')
    expect(onlineWrap.text()).toContain('91002')
    expect(onlineWrap.text()).toContain('ready=false')
    expect(onlineWrap.text()).not.toContain('使用已保存账号快速登录')
  })

  it('requires explicit confirmation before emitting quick login and does not display boundUin as candidate', async () => {
    const wrap = mount(QqLoginPanel, {
      props: {
        status: makeStatus({
          detail: 'quick_login',
          qrReady: false,
          canContinue: true,
          boundUin: '91002',
        }),
        qrImage: null,
        qrLoading: false,
        qrNotice: '',
        actionBusy: false,
        actionBanner: null,
      },
    })
    expect(wrap.text()).toContain('使用已保存账号快速登录')
    expect(wrap.text()).not.toContain('91002')
    await wrap.find('button.btn-primary').trigger('click')
    expect(wrap.emitted('confirmContinue')).toBeUndefined()
    await wrap.find('button.btn-primary').trigger('click')
    expect(wrap.emitted('confirmContinue')).toHaveLength(1)
  })

  it('hides profile directory card when omitted and renders missingCapabilities in DoctorPanel', () => {
    const wrap = mount(DoctorPanel, {
      props: {
        doctor: makeDoctor(),
        loading: false,
        error: null,
        lastUpdatedAt: Date.now(),
      },
    })
    expect(wrap.text()).toContain('运行临时目录 (runtime)')
    expect(wrap.text()).toContain('状态存储目录 (state)')
    expect(wrap.text()).not.toContain('QQ 资料卷目录 (profile)')
    expect(wrap.text()).toContain('image.send')
    expect(wrap.text()).toContain('message.recall')
    expect(wrap.text()).toContain('入站失败')
    expect(wrap.text()).not.toContain('发送失败')
    expect(wrap.text()).not.toContain('发送回执')
  })

  it('shows receipt diagnostics and only displays known labels for unknown sends', async () => {
    const sendReceipts = { readback: 1, clockSkew: 2, maxSendMs: 13200, lastUnknown: 'echo_pending' } as const
    const wrap = mount(DoctorPanel, {
      props: { doctor: makeDoctor({ sendReceipts }), loading: false, error: null, lastUpdatedAt: null },
    })
    expect(wrap.text()).toContain('13200 ms')
    expect(wrap.text()).toContain('未见发送完成')
    await wrap.setProps({ doctor: makeDoctor({ sendReceipts: { ...sendReceipts, lastUnknown: 'arbitrary' as never } }) })
    expect(wrap.text()).toContain('未能分类')
    expect(wrap.text()).not.toContain('arbitrary')
  })

  it('discards stale QR response after clearQrImage and aborts unbind when boundUin changes', async () => {
    applyAuthState({
      initialized: true,
      authenticated: true,
      username: 'test_admin',
      csrfToken: '0'.repeat(64),
    })

    const { status, qrImage } = useConsoleState()
    status.value = makeStatus({ qrReady: true })

    let resolveQr!: (value: Response) => void
    const fetchMock = vi.fn<typeof fetch>().mockImplementationOnce(
      () => new Promise<Response>((resolve) => { resolveQr = resolve })
    )
    vi.stubGlobal('fetch', fetchMock)

    const pendingQr = fetchQrIfNeeded()
    // 模拟在途采集未返回前页面已切换 / 清图
    clearQrImage()
    resolveQr(
      new Response(
        JSON.stringify({
          state: 'login',
          detail: 'qr_ready',
          canContinue: false,
          canRefresh: false,
          qrReady: true,
          pngDataUrl: 'data:image/png;base64,STALE',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )
    await pendingQr
    expect(qrImage.value).toBeNull()

    // 模拟防误解绑二次校验检测到号码已变更
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(makeStatus({ boundUin: '99999', accountLocked: false })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    const check = await preflightUnbindCheck('91002')
    expect(check.ok).toBe(false)
    expect(check.reason).toContain('99999')
  })

  const session = { initialized: true, authenticated: true, username: 'test_admin', csrfToken: 'a'.repeat(64) }

  it('discards even a first in-flight QR after status advances to phone confirmation', async () => {
    applyAuthState(session)
    const state = useConsoleState()
    state.status.value = makeStatus()
    let finish!: () => void
    vi.spyOn(api, 'getLoginPanel').mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ...makeStatus(), pngDataUrl: 'data:image/png;base64,AAAA' })
    }))
    const pending = fetchQrIfNeeded()
    vi.spyOn(api, 'getStatus').mockResolvedValue(makeStatus({ detail: 'confirm_phone', qrReady: false }))
    await state.fetchStatusNow()
    finish()
    await pending
    expect(state.qrImage.value).toBeNull()
    expect(state.qrPanel.value).toBeNull()
    expect(state.qrLoading.value).toBe(false)
  })

  it('drops stale status and QR on an outage, then leaves the console on a failed 401 probe', async () => {
    applyAuthState(session)
    const state = useConsoleState()
    state.status.value = makeStatus()
    state.qrImage.value = 'data:image/png;base64,AAAA'
    const offline = new ApiRequestError(0, 'network_error')
    vi.spyOn(api, 'getStatus').mockRejectedValue(offline)
    await state.fetchStatusNow()
    expect(state.status.value).toBeNull()
    expect(state.qrImage.value).toBeNull()
    vi.spyOn(api, 'getAuthState').mockRejectedValue(offline)
    await handleUnauthorized()
    expect(useAuthSession().phase.value).toBe('offline')
    expect(useAuthSession().session.value.csrfToken).toBe('')
  })

  it('ignores late authorization after logout and never retries a timed out login action', async () => {
    applyAuthState(session)
    const state = useConsoleState()
    state.status.value = makeStatus({ detail: 'quick_login', canContinue: true, qrReady: false })
    const submit = vi.spyOn(api, 'continueLogin').mockRejectedValue(new ApiRequestError(504, 'outcome_unknown'))
    const probe = vi.spyOn(api, 'getStatus').mockResolvedValue(state.status.value)
    await Promise.all([state.executeLoginAction('continue'), state.executeLoginAction('continue')])
    expect(submit).toHaveBeenCalledTimes(1)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(state.loginActionBanner.value?.code).toBe('outcome_unknown')
    vi.spyOn(api, 'getAuthState').mockResolvedValue(session)
    const pending = refreshAuthState()
    applyAuthState({ initialized: true, authenticated: false, csrfToken: '', username: '' })
    await pending
    expect(useAuthSession().phase.value).toBe('login')
    expect(state.status.value).toBeNull()
    expect(state.loginActionBanner.value).toBeNull()
  })

  it('shows updated shutdown recovery command in ServiceTransition and wires rate limits in ConfigPanel and LogPanel', async () => {
    const shutdownWrap = mount(ServiceTransition, { props: { action: 'shutdown' } })
    expect(shutdownWrap.text()).toContain('docker compose -f deploy/compose.quick.yaml start napsakuraneko')
    expect(shutdownWrap.text()).toContain('docker start napsakuraneko')
    shutdownWrap.unmount()

    applyAuthState(session)
    vi.spyOn(api, 'getConfig').mockResolvedValue({
      editable: true,
      revision: '0'.repeat(32),
      restartRequired: false,
      customToken: false,
      tokenConfigured: false,
      settings: {
        access: { allowAllPrivate: false, allowAllGroups: false, privateUins: [], groupUins: [] },
        connection: { url: 'ws://astrbot:6199/ws', heartInterval: 30000, reconnectInterval: 3000, reconnectMaxInterval: 60000 },
        storage: { snapshotRetentionDays: 7, mappingRetentionDays: 30 },
        limits: {
          maxFrameBytes: 16777216, maxImageBytes: 8388608, queueItems: 256, queueBytes: 33554432,
          queryTimeoutMs: 5000, sendTimeoutMs: 15000, imageTimeoutMs: 60000,
        },
        logQrCode: true,
      },
    })
    vi.spyOn(api, 'saveConfig').mockRejectedValue(new ApiRequestError(429, 'rate_limited', 45))
    const cfgWrap = mount(ConfigPanel)
    await flushPromises()
    await cfgWrap.find('#config-password').setValue('wrong-password-1')
    await cfgWrap.find('form').trigger('submit')
    await flushPromises()
    expect(cfgWrap.text()).toContain('冷却中 (45s)')
    expect(cfgWrap.find('button[type="submit"]').attributes('disabled')).toBeDefined()
    cfgWrap.unmount()

    resetRateLimitCooldown()
    vi.spyOn(api, 'getLogs').mockResolvedValue({ controlEnabled: true, entries: [] })
    vi.spyOn(api, 'service').mockRejectedValue(new ApiRequestError(429, 'rate_limited', 30))
    const logWrap = mount(LogPanel)
    await flushPromises()
    const dialogEl = logWrap.find('dialog').element as HTMLDialogElement
    if (!dialogEl.showModal) dialogEl.showModal = () => { dialogEl.open = true }
    if (!dialogEl.close) dialogEl.close = () => { dialogEl.open = false }
    await logWrap.findAll('button').find(b => b.text().includes('关机'))!.trigger('click')
    expect(logWrap.text()).toContain('docker compose -f deploy/compose.quick.yaml start napsakuraneko')
    await logWrap.find('#control-password').setValue('wrong-password-1')
    await logWrap.find('dialog form').trigger('submit')
    await flushPromises()
    expect(logWrap.text()).toContain('冷却中 (30s)')
    expect(logWrap.find('dialog button[type="submit"]').attributes('disabled')).toBeDefined()
    logWrap.unmount()
  })
})
