<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BrandIcon from './BrandIcon.vue'
import type { Status } from '../api/types'

const props = defineProps<{
  status: Status | null
  qrImage: string | null
  qrLoading: boolean
  qrNotice: string
  actionBusy: boolean
  actionBanner: { tone: 'info' | 'warn' | 'danger' | 'ok'; title: string; detail: string; code?: string } | null
}>()

const emit = defineEmits<{
  refreshQr: []
  confirmContinue: []
  reloadQr: []
  refreshStatus: []
}>()

const confirmQuickStep = ref(false)

watch(
  () => props.status?.canContinue,
  (canContinue) => {
    if (!canContinue) {
      confirmQuickStep.value = false
    }
  }
)

const isOnlineMatched = computed(() =>
  Boolean(props.status && props.status.online && props.status.identity === 'matched')
)

const detailLabelMap: Record<string, string> = {
  qr_ready: '二维码已就绪，请用手机 QQ 扫描',
  waiting_for_qr: '正在等待 Linux QQ 原生登录页生成二维码',
  qr_expired: '当前登录二维码已过期',
  confirm_phone: '二维码已扫描，请在手机 QQ 上确认登录',
  quick_login: '检测到资料卷中存在唯一可用已保存账号',
  main_window: 'QQ 主窗口会话运行中',
  network_down: '检测到客户端网络中断',
  msf_offline: '原生网络通道 (MSF) 离线',
  msf_unavailable: '原生网络通道 (MSF) 暂不可用',
  logged_out: '客户端会话已退出登录',
  kicked: '账号在其他位置下线或被踢出',
  identity_missing: '未能读取客户端当前登录身份',
  session_missing: '原生会话句柄不可用',
}

function formatDetail(detail: string): string {
  if (!detail) return '暂无原生附加说明'
  return detailLabelMap[detail] ?? detail
}

function formatMsf(msfState: number): string {
  if (msfState === 1) return '在线 (1)'
  if (msfState === -1) return '未知 (-1)'
  return `异常 / 非在线 (${msfState})`
}

function formatWsState(wsState: Status['wsState']): string {
  const map: Record<Status['wsState'], string> = {
    waiting_token: '等待配置 OneBot 令牌',
    waiting_qq: '等待 QQ 身份确认',
    connecting: '正在建立反向 WS 连接',
    connected: 'OneBot 反向 WS 已连接',
    backoff: '连接退避重连中',
    auth_failed: 'OneBot 对端拒绝了令牌',
  }
  return map[wsState]
}

function formatReason(reason: string): string {
  const map: Record<string, string> = {
    ready: '全部条件满足，消息链路已就绪',
    no_conversations: '私聊与群白名单均为空且未开启全量，属于安全默认态',
    missing_capability: '部分必需消息收发能力未就绪',
    storage_error: 'SQLite 状态存储异常，已停止副作用操作',
    stopping: '服务正在有序停机',
    waiting_qq: '等待 QQ 在线并完成身份核验',
    waiting_token: '可独立登录 QQ。请在运行配置中填写或生成 OneBot 令牌后重启客户端。',
    connecting: '正在连接 OneBot 对端',
    backoff: 'OneBot 反向 WS 正在退避重连',
    auth_failed: '认证失败，请核对两端的 OneBot 令牌',
    login: '等待完成 QQ 登录',
    disconnected: '桥接尚未连入核心',
    starting: '客户端正在启动与身份校验',
    mismatch: '登录账号与绑定规则冲突',
    offline: 'QQ 客户端当前离线',
    unavailable: '客户端原生能力不可用',
    resetting: '正在执行账号解绑与重置',
  }
  return map[reason] ?? reason
}

function handleContinueSubmit(): void {
  confirmQuickStep.value = false
  emit('confirmContinue')
}
</script>

<template>
  <section class="surface-card login-panel arrive arrive-delay-1">
    <div class="panel-head">
      <div>
        <div class="section-heading-main">
          <h2 class="section-title">QQ 登录与身份核验</h2>
          <span class="section-sub">QR &amp; QUICK LOGIN</span>
        </div>
        <p class="panel-lead">
          仅支持手机 QQ 扫码与资料卷唯一账号快速登录；不采集 QQ 密码或短信验证码。
        </p>
      </div>
      <div class="panel-head-right">
        <span
          v-if="status"
          class="pill"
          :class="
            isOnlineMatched
              ? 'pill-ok'
              : status.state === 'mismatch' || status.state === 'unavailable'
                ? 'pill-danger'
                : 'pill-warn'
          "
        >
          <span class="status-dot" :class="{ 'is-pulsing': isOnlineMatched || status.state === 'login' }" />
          {{ status.state }}
        </span>
      </div>
    </div>

    <div v-if="actionBanner" class="banner" :class="'banner-' + actionBanner.tone">
      <BrandIcon :name="actionBanner.tone === 'ok' ? 'check' : 'alert'" :size="18" />
      <div>
        <div class="banner-title">
          {{ actionBanner.title }}
          <span v-if="actionBanner.code" class="banner-code">{{ actionBanner.code }}</span>
        </div>
        <div>{{ actionBanner.detail }}</div>
      </div>
    </div>

    <div v-if="!status" class="empty-stage">
      <BrandIcon name="refresh" :size="24" class="spin" />
      <p>正在读取运行状态快照…</p>
    </div>

    <!-- 场景 1：QQ 已在线且身份匹配（不再显示扫码或快速登录） -->
    <div v-else-if="isOnlineMatched" class="online-stage">
      <div class="online-hero">
        <div class="online-badge">
          <BrandIcon name="check" :size="28" />
        </div>
        <div class="online-copy">
          <h3>QQ 已在线并完成身份核验</h3>
          <p>
            当前绑定账号
            <strong class="mono uin-chip">{{ status.boundUin || '已匹配' }}</strong>
            <span class="pill pill-muted lock-tag">
              <BrandIcon :name="status.accountLocked ? 'lock' : 'unlock'" :size="12" />
              {{ status.accountLocked ? '配置锁定' : '动态绑定' }}
            </span>
          </p>
        </div>
      </div>

      <div class="link-split">
        <div class="link-box">
          <span class="link-k">OneBot 反向 WS</span>
          <strong class="link-v" :class="status.wsState === 'connected' ? 'txt-ok' : 'txt-warn'">
            {{ formatWsState(status.wsState) }}
          </strong>
          <span class="link-s mono">wsState={{ status.wsState }} · gen #{{ status.wsGeneration }}</span>
        </div>
        <div class="link-box">
          <span class="link-k">消息业务就绪态</span>
          <strong class="link-v" :class="status.ready ? 'txt-ok' : 'txt-info'">
            {{ status.ready ? 'ready=true（可正常收发）' : 'ready=false（尚未开放业务收发）' }}
          </strong>
          <span class="link-s">{{ formatReason(status.reason) }}</span>
        </div>
      </div>
    </div>

    <!-- 场景 2：身份冲突 -->
    <div v-else-if="status.state === 'mismatch' || status.identity === 'mismatch'" class="state-stage is-danger">
      <div class="stage-icon">
        <BrandIcon name="alert" :size="28" />
      </div>
      <h3>检测到 QQ 身份冲突，已自动阻断收发与 OneBot 连接</h3>
      <p v-if="status.boundUin">
        当前客户端登录的账号与已绑定 UIN（<code class="mono">{{ status.boundUin }}</code>）不一致。请确认专用资料卷归属，或前往「账号与安全」核对解绑策略。
      </p>
      <p v-else>
        当前账号尚未完成新绑定，但检测到旧的在线会话或网络状态不满足绑定条件（MSF: {{ formatMsf(status.msfState) }}）。若刚执行过解绑，请等待桌面 QQ 回到全新登录页后重新扫码或手动快速登录。
      </p>
      <div class="stage-meta">
        <span>detail: <code class="mono">{{ status.detail || '-' }}</code></span>
        <span>MSF: <code class="mono">{{ formatMsf(status.msfState) }}</code></span>
      </div>
    </div>

    <!-- 场景 3：正在解绑重置 -->
    <div v-else-if="status.state === 'resetting'" class="state-stage is-info">
      <div class="stage-icon">
        <BrandIcon name="refresh" :size="26" class="spin" />
      </div>
      <h3>正在执行账号解绑与会话重置</h3>
      <p>核心正在断开旧连接、清理消息映射并通知桌面客户端重置，请暂勿提交新的登录操作。</p>
    </div>

    <!-- 场景 4：等待桥接或客户端启动 -->
    <div v-else-if="status.state === 'disconnected' || status.state === 'starting'" class="state-stage is-info">
      <div class="stage-icon">
        <BrandIcon name="server" :size="26" />
      </div>
      <h3>
        {{ status.state === 'disconnected' ? '等待 Linux QQ 桥接连入' : '客户端启动与身份校验中' }}
      </h3>
      <p>
        {{
          status.state === 'disconnected'
            ? 'C++ 管理服务与 6960 WebUI 已独立就绪，正在等待容器内 Linux QQ 与 bridge.sock 建立握手。'
            : '桥接已建立连接，正在初始化原生界面并等待状态报告。'
        }}
      </p>
      <div class="stage-meta">
        <span>bridge: <code class="mono">{{ status.bridge ? 'connected' : 'waiting' }}</code></span>
        <span>detail: <code class="mono">{{ status.detail || '-' }}</code></span>
        <span v-if="status.boundUin">预期绑定 UIN: <code class="mono">{{ status.boundUin }}</code></span>
      </div>
    </div>

    <!-- 场景 5：离线或原生能力不可用 -->
    <div v-else-if="status.state === 'offline' || status.state === 'unavailable'" class="state-stage is-warn">
      <div class="stage-icon">
        <BrandIcon name="alert" :size="26" />
      </div>
      <h3>{{ status.state === 'offline' ? 'QQ 会话当前离线' : '客户端原生能力不可用' }}</h3>
      <p>{{ formatDetail(status.detail) }}。请结合下方原生状态与 Doctor 诊断面板排查网络或客户端进程。</p>
      <div class="stage-meta">
        <span>MSF: <code class="mono">{{ formatMsf(status.msfState) }}</code></span>
        <span>最近掉线: <code class="mono">{{ status.lastOfflineReason || '无' }}</code></span>
        <span>上报间隔: <code class="mono">{{ status.lastReportAgeMs >= 0 ? status.lastReportAgeMs + ' ms' : '未知' }}</code></span>
      </div>
    </div>

    <!-- 场景 6：state === 'login' 下的各子阶段（扫码 / 手机确认 / 过期刷新 / 快速登录 / 等待出码） -->
    <div v-else class="login-workspace">
      <!-- 6A: 已扫码等待手机确认 -->
      <div v-if="status.detail === 'confirm_phone'" class="state-stage is-info">
        <div class="stage-icon">
          <BrandIcon name="phone" :size="28" />
        </div>
        <h3>请在手机 QQ 上确认登录</h3>
        <p>
          请在手机 QQ 上核对本次登录请求。若平台要求额外验证，请在手机端自行处理。
        </p>
      </div>

      <!-- 6B: 唯一已保存账号快速登录（高亮卡片，严禁展示 boundUin 作为待登录账号） -->
      <div v-else-if="status.canContinue" class="quick-login-card">
        <div class="quick-badge">
          <BrandIcon name="bolt" :size="24" />
        </div>
        <div class="quick-body">
          <span class="pill">资料卷已保存唯一账号</span>
          <h3>可使用快速登录恢复 QQ 会话</h3>
          <p>
            Linux QQ 资料卷中检测到唯一可用的已保存登录项。为遵循最小暴露原则，接口不返回该历史账号头像或 UIN（请勿将下方已绑定配置值等同于待登录账号）。触发后仍可能需要在手机 QQ 上确认。
          </p>

          <div v-if="!confirmQuickStep" class="quick-actions">
            <button
              type="button"
              class="btn btn-primary"
              :disabled="actionBusy"
              @click="confirmQuickStep = true"
            >
              <BrandIcon name="bolt" :size="16" />
              <span>使用已保存账号快速登录</span>
            </button>
          </div>

          <div v-else class="quick-confirm-box">
            <p class="confirm-prompt">
              确认向 Linux QQ 发送一次快速登录点击吗？系统不会自动重试，发送后请留意手机确认提示。
            </p>
            <div class="quick-actions">
              <button
                type="button"
                class="btn btn-primary"
                :disabled="actionBusy"
                @click="handleContinueSubmit"
              >
                <BrandIcon name="check" :size="16" />
                <span>{{ actionBusy ? '正在提交客户端…' : '确认执行一次快速登录' }}</span>
              </button>
              <button
                type="button"
                class="btn btn-soft"
                :disabled="actionBusy"
                @click="confirmQuickStep = false"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- 6C: 扫码区（qrReady / qr_expired / waiting_for_qr） -->
      <div v-else class="qr-grid">
        <div class="qr-frame-col">
          <div class="qr-box" :class="{ 'is-expired': status.canRefresh }">
            <span class="corner tl" />
            <span class="corner tr" />
            <span class="corner bl" />
            <span class="corner br" />

            <img
              v-if="status.qrReady && qrImage"
              :src="qrImage"
              width="196"
              height="196"
              alt="QQ 扫码登录二维码"
              class="qr-img"
              draggable="false"
            />
            <div v-else-if="status.canRefresh" class="qr-placeholder">
              <BrandIcon name="refresh" :size="28" />
              <span>二维码已过期</span>
            </div>
            <div v-else class="qr-placeholder">
              <BrandIcon name="qr" :size="28" :class="{ spin: qrLoading }" />
              <span>{{ qrLoading ? '正在采集二维码…' : '等待原生出码…' }}</span>
            </div>
          </div>
          <p class="qr-caption">196 × 196 · 请勿截图或转发</p>
        </div>

        <div class="qr-info-col">
          <span class="pill" :class="status.qrReady ? 'pill-ok' : status.canRefresh ? 'pill-warn' : 'pill-muted'">
            {{ status.qrReady ? '可扫码登录' : status.canRefresh ? '二维码已过期' : '准备登录页' }}
          </span>
          <h3>{{ formatDetail(status.detail) }}</h3>
          <ul class="qr-tips">
            <li>打开手机 QQ 扫一扫，扫描左侧二维码并按提示确认。</li>
            <li>若管理员启用了日志二维码，也可以扫描容器日志中对应的新码。</li>
            <li>
              <template v-if="status.boundUin">
                当前期望账号为 <code class="mono">{{ status.boundUin }}</code>，请使用该账号扫码。
              </template>
              <template v-else>
                当前处于开箱未绑定状态，首次扫码登录成功后将自动持久化绑定该 QQ 账号。
              </template>
            </li>
          </ul>

          <p v-if="qrNotice" class="qr-notice">{{ qrNotice }}</p>

          <div class="qr-actions">
            <button
              v-if="status.canRefresh"
              type="button"
              class="btn btn-primary"
              :disabled="actionBusy"
              @click="emit('refreshQr')"
            >
              <BrandIcon name="refresh" :size="16" :class="{ spin: actionBusy }" />
              <span>{{ actionBusy ? '正在请求刷新…' : '刷新过期二维码' }}</span>
            </button>

            <button
              v-if="status.qrReady"
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="qrLoading || actionBusy"
              @click="emit('reloadQr')"
            >
              <BrandIcon name="refresh" :size="15" />
              <span>重新拉取当前画面</span>
            </button>

            <button
              type="button"
              class="btn btn-soft btn-sm"
              :disabled="actionBusy"
              @click="emit('refreshStatus')"
            >
              立即同步状态
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.login-panel {
  padding: 24px 26px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.panel-lead {
  margin-top: 6px;
  font-size: 0.88rem;
  color: var(--muted);
}

.empty-stage {
  min-height: 170px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--muted);
}

.online-stage {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.online-hero {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 18px 20px;
  border-radius: 18px;
  background: linear-gradient(125deg, var(--ok-soft), color-mix(in srgb, var(--sky) 55%, var(--panel)));
  border: 1px solid color-mix(in srgb, var(--ok) 28%, var(--line));
}

.online-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border-radius: 16px;
  background: var(--panel);
  color: var(--ok);
  box-shadow: 0 6px 18px rgb(14 159 132 / 14%);
  flex-shrink: 0;
}

.online-copy h3 {
  font-size: 1.12rem;
  font-weight: 850;
  color: var(--ink);
  margin-bottom: 4px;
}

.online-copy p {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 0.9rem;
  color: var(--copy);
}

.uin-chip {
  padding: 2px 10px;
  border-radius: 8px;
  background: var(--panel);
  border: 1px solid var(--line);
  color: var(--ink);
  font-size: 0.95rem;
}

.lock-tag {
  font-size: 0.74rem;
}

.link-split {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.link-box {
  padding: 14px 16px;
  border-radius: 16px;
  background: color-mix(in srgb, var(--paper) 75%, var(--panel));
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.link-k {
  font-size: 0.78rem;
  font-weight: 750;
  color: var(--muted);
}

.link-v {
  font-size: 0.96rem;
  font-weight: 800;
}

.link-s {
  font-size: 0.8rem;
  color: var(--muted);
}

.txt-ok {
  color: var(--ok);
}

.txt-warn {
  color: var(--warn);
}

.txt-info {
  color: var(--blue);
}

.state-stage {
  padding: 24px 22px;
  border-radius: 18px;
  border: 1px solid var(--line);
  background: color-mix(in srgb, var(--paper) 75%, var(--panel));
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.state-stage.is-danger {
  background: var(--danger-soft);
  border-color: color-mix(in srgb, var(--danger) 30%, transparent);
}

.state-stage.is-warn {
  background: var(--warn-soft);
  border-color: color-mix(in srgb, var(--warn) 30%, transparent);
}

.state-stage.is-info {
  background: color-mix(in srgb, var(--sky) 64%, var(--panel));
  border-color: color-mix(in srgb, var(--bright) 24%, var(--line));
}

.stage-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 15px;
  background: var(--panel);
  color: var(--blue);
  box-shadow: var(--shade);
}

.state-stage.is-danger .stage-icon {
  color: var(--danger);
}

.state-stage.is-warn .stage-icon {
  color: var(--warn);
}

.state-stage h3 {
  font-size: 1.08rem;
  font-weight: 850;
  color: var(--ink);
}

.state-stage p {
  font-size: 0.9rem;
  color: var(--copy);
  line-height: 1.65;
}

.stage-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 0.8rem;
  color: var(--muted);
}

.stage-meta code {
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--panel);
  color: var(--ink);
}

.quick-login-card {
  display: flex;
  align-items: flex-start;
  gap: 18px;
  padding: 22px;
  border-radius: 20px;
  border: 1.5px solid color-mix(in srgb, var(--bright) 34%, var(--line));
  background: linear-gradient(135deg, color-mix(in srgb, var(--sky) 80%, var(--panel)), var(--panel));
}

.quick-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border-radius: 16px;
  color: #ffffff;
  background: var(--btn-grad);
  box-shadow: var(--btn-shadow);
  flex-shrink: 0;
}

.quick-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.quick-body h3 {
  font-size: 1.12rem;
  font-weight: 850;
  color: var(--ink);
}

.quick-body p {
  font-size: 0.9rem;
  color: var(--copy);
}

.quick-confirm-box {
  width: 100%;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--panel);
  border: 1px solid var(--line-strong);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.confirm-prompt {
  font-size: 0.86rem;
  font-weight: 700;
  color: var(--ink);
}

.quick-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.qr-grid {
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr);
  gap: 24px;
  align-items: center;
}

.qr-frame-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.qr-box {
  position: relative;
  width: 224px;
  height: 224px;
  padding: 14px;
  border-radius: 22px;
  background: #ffffff;
  border: 1.5px solid var(--line-strong);
  box-shadow: 0 12px 28px rgb(22 135 250 / 12%);
  display: flex;
  align-items: center;
  justify-content: center;
}

.qr-box.is-expired {
  border-color: color-mix(in srgb, var(--warn) 50%, var(--line));
}

.corner {
  position: absolute;
  width: 18px;
  height: 18px;
  border: 3px solid var(--bright);
  pointer-events: none;
}

.corner.tl {
  top: 8px;
  left: 8px;
  border-right: none;
  border-bottom: none;
  border-top-left-radius: 8px;
}

.corner.tr {
  top: 8px;
  right: 8px;
  border-left: none;
  border-bottom: none;
  border-top-right-radius: 8px;
}

.corner.bl {
  bottom: 8px;
  left: 8px;
  border-right: none;
  border-top: none;
  border-bottom-left-radius: 8px;
}

.corner.br {
  bottom: 8px;
  right: 8px;
  border-left: none;
  border-top: none;
  border-bottom-right-radius: 8px;
}

.qr-img {
  display: block;
  flex: none;
  width: 196px;
  height: 196px;
  image-rendering: pixelated;
  border-radius: 6px;
}

.qr-placeholder {
  width: 196px;
  height: 196px;
  border-radius: 12px;
  background: #f3f9ff;
  color: #354e71;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 0.85rem;
  font-weight: 700;
}

.qr-caption {
  font-size: 0.76rem;
  color: var(--muted);
}

.qr-info-col {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.qr-info-col h3 {
  font-size: 1.12rem;
  font-weight: 850;
  color: var(--ink);
}

.qr-tips {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.88rem;
  color: var(--copy);
}

.qr-notice {
  padding: 9px 12px;
  border-radius: 11px;
  background: var(--warn-soft);
  color: var(--ink);
  font-size: 0.84rem;
}

.qr-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
}

@media (max-width: 720px) {
  .login-panel {
    padding: 18px;
  }
  .qr-grid,
  .link-split {
    grid-template-columns: 1fr;
  }
  .quick-login-card {
    flex-direction: column;
  }
}
</style>
