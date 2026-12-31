<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import BrandIcon from './BrandIcon.vue'
import { api } from '../api/client'
import { isApiRequestError, isUnconfirmed, presentError } from '../api/errors'
import { countCodePoints, countUtf8Bytes, validatePassword } from '../api/validators'
import type { Status } from '../api/types'
import {
  applyAuthState,
  handleUnauthorized,
  refreshAuthState,
  syncSessionAfterCsrfError,
  useAuthSession,
} from '../composables/useAuthSession'
import { clearQrImage, fetchStatusNow, preflightUnbindCheck } from '../composables/useConsoleState'
import { useRateLimit } from '../composables/useRateLimit'
import { pushToast } from '../composables/useToast'

const props = defineProps<{
  status: Status | null
  username: string
}>()

const { session } = useAuthSession()
const { cooldownSeconds, isRateLimited, triggerRateLimitCooldown } = useRateLimit()

// 修改管理员密码弹窗状态
const showPasswordModal = ref(false)
const currentPassword = ref('')
const newPassword = ref('')
const confirmNewPassword = ref('')
const showCurrentPw = ref(false)
const showNewPw = ref(false)
const passwordBusy = ref(false)
const passwordError = ref<{ title: string; detail: string; code?: string } | null>(null)

// 解绑 QQ 账号二次确认弹窗状态
const showUnbindModal = ref(false)
const capturedUin = ref('')
const unbindPassword = ref('')
const showUnbindPw = ref(false)
const unbindBusy = ref(false)
const unbindError = ref<{ title: string; detail: string; code?: string } | null>(null)

onUnmounted(() => {
  clearPasswordForm()
  clearUnbindForm()
  capturedUin.value = ''
  showUnbindModal.value = false
})

const canUnbind = computed(() =>
  Boolean(props.status && !props.status.accountLocked && props.status.boundUin)
)

const newPasswordStats = computed(() => ({
  codePoints: countCodePoints(newPassword.value),
  bytes: countUtf8Bytes(newPassword.value),
}))

function clearPasswordForm(): void {
  currentPassword.value = ''
  newPassword.value = ''
  confirmNewPassword.value = ''
  showCurrentPw.value = false
  showNewPw.value = false
  passwordError.value = null
}

function openPasswordModal(): void {
  clearPasswordForm()
  showPasswordModal.value = true
}

function closePasswordModal(): void {
  if (passwordBusy.value) return
  clearPasswordForm()
  showPasswordModal.value = false
}

async function submitPasswordChange(): Promise<void> {
  if (passwordBusy.value || isRateLimited.value) return
  passwordError.value = null

  const currentErr = validatePassword(currentPassword.value, {
    requireMinCodePoints: false,
    label: '当前管理员密码',
  })
  if (currentErr) {
    passwordError.value = { title: '请检查表单', detail: currentErr }
    return
  }

  const nextErr = validatePassword(newPassword.value, {
    requireMinCodePoints: true,
    label: '新管理员密码',
  })
  if (nextErr) {
    passwordError.value = { title: '新密码不符合要求', detail: nextErr }
    return
  }

  if (newPassword.value !== confirmNewPassword.value) {
    passwordError.value = { title: '两次输入不一致', detail: '确认新密码与新管理员密码不匹配。' }
    return
  }

  const body = {
    currentPassword: currentPassword.value,
    newPassword: newPassword.value,
  }
  const csrf = session.value.csrfToken

  passwordBusy.value = true
  try {
    const nextAuth = await api.changeAdminPassword(body, csrf)
    if (csrf !== session.value.csrfToken) return
    clearPasswordForm()
    showPasswordModal.value = false
    pushToast('管理员密码已更新，所有会话已失效，请使用新密码重新登录', 'ok', 4500)
    applyAuthState(nextAuth, '管理员密码已修改成功，所有历史会话均已失效，请使用新密码重新登录。')
  } catch (error: unknown) {
    // 擦除密码字段防止滞留
    clearPasswordForm()
    if (csrf !== session.value.csrfToken) return
    if (isApiRequestError(error)) {
      if (isUnconfirmed(error)) {
        showPasswordModal.value = false
        const notice = '未收到改密确认，请先核对登录状态。系统不会自动重试。'
        pushToast(notice, 'warn')
        await refreshAuthState({ silent: true, notice })
        return
      }
      if (error.code === 'unauthorized') {
        showPasswordModal.value = false
        await handleUnauthorized()
        return
      }
      if (error.code === 'rate_limited') {
        triggerRateLimitCooldown(error.retryAfter)
      }
      if (error.code === 'csrf') {
        const alive = await syncSessionAfterCsrfError()
        if (alive) {
          passwordError.value = {
            title: '安全令牌已更新',
            detail: '未能执行密码修改，已同步最新 CSRF 令牌，请重新输入当前密码并手动提交。',
            code: error.code,
          }
        }
        return
      }
    }
    const info = presentError(error, '当前管理员密码复核未通过，请重新确认。')
    passwordError.value = { title: info.title, detail: info.detail, code: info.code }
  } finally {
    passwordBusy.value = false
  }
}

function clearUnbindForm(): void {
  unbindPassword.value = ''
  showUnbindPw.value = false
  unbindError.value = null
}

function openUnbindModal(): void {
  if (!canUnbind.value || !props.status) return
  capturedUin.value = props.status.boundUin
  clearUnbindForm()
  showUnbindModal.value = true
}

function closeUnbindModal(): void {
  if (unbindBusy.value) return
  clearUnbindForm()
  capturedUin.value = ''
  showUnbindModal.value = false
}

async function submitUnbind(): Promise<void> {
  if (unbindBusy.value || isRateLimited.value) return
  unbindError.value = null

  const pwErr = validatePassword(unbindPassword.value, {
    requireMinCodePoints: false,
    label: 'WebUI 管理员密码',
  })
  if (pwErr) {
    unbindError.value = { title: '请先完成密码复核', detail: pwErr }
    return
  }

  unbindBusy.value = true
  const csrf = session.value.csrfToken
  try {
    // 遵循文档 5.1：提交解绑前先重新拉取 status，核对账号是否与打开确认框时一致
    const precheck = await preflightUnbindCheck(capturedUin.value)
    if (!showUnbindModal.value || csrf !== session.value.csrfToken) {
      clearUnbindForm()
      showUnbindModal.value = false
      return
    }
    if (!precheck.ok) {
      clearUnbindForm()
      unbindError.value = {
        title: '绑定状态已变化，已中止解绑',
        detail: precheck.reason ?? '请关闭弹窗重新核对当前账号。',
      }
      return
    }

    const password = unbindPassword.value
    clearQrImage()

    await api.unbindAccount({ password }, csrf)
    if (csrf !== session.value.csrfToken) return
    clearUnbindForm()
    capturedUin.value = ''
    showUnbindModal.value = false
    pushToast('已完成 QQ 账号解绑并清理历史消息记录', 'ok', 4500)
    await fetchStatusNow()
  } catch (error: unknown) {
    clearUnbindForm()
    if (csrf !== session.value.csrfToken) return
    if (isApiRequestError(error)) {
      if (isUnconfirmed(error)) {
        showUnbindModal.value = false
        capturedUin.value = ''
        pushToast('解绑结果尚未确认，请核对绑定状态和存储健康状态。系统不会自动重试。', 'warn', 6000)
        await fetchStatusNow()
        return
      }
      if (error.code === 'unauthorized') {
        showUnbindModal.value = false
        await handleUnauthorized()
        return
      }
      if (error.code === 'rate_limited') {
        triggerRateLimitCooldown(error.retryAfter)
      }
      if (error.code === 'csrf') {
        const alive = await syncSessionAfterCsrfError()
        if (alive) {
          unbindError.value = {
            title: '安全令牌已刷新',
            detail: '未能执行解绑。已重新获取会话 CSRF，请重新输入管理员密码并手动确认。',
            code: error.code,
          }
        }
        return
      }
      if (
        error.code === 'account_locked' ||
        error.code === 'not_bound' ||
        error.code === 'binding_changed'
      ) {
        const info = presentError(error)
        clearUnbindForm()
        showUnbindModal.value = false
        pushToast(`${info.title}：${info.detail}`, 'warn', 4500)
        await fetchStatusNow()
        return
      }
    }
    const info = presentError(error, '管理员密码复核未通过（当前 WebUI 登录态不受影响）。')
    unbindError.value = { title: info.title, detail: info.detail, code: info.code }
  } finally {
    unbindBusy.value = false
  }
}
</script>

<template>
  <section class="security-wrap">
    <div class="section-heading">
      <div class="section-heading-main">
        <h2 class="section-title">账号绑定与管理员安全</h2>
        <span class="section-sub">BINDING &amp; ACCESS CONTROL</span>
      </div>
    </div>

    <div class="sec-grid">
      <!-- QQ 账号绑定管理卡片 -->
      <article class="surface-card sec-card">
        <div class="sec-card-head">
          <div class="sec-icon is-blue">
            <BrandIcon :name="status?.accountLocked ? 'lock' : 'unlock'" :size="20" />
          </div>
          <div>
            <h3>QQ 账号绑定策略</h3>
            <p>单容器单账号持久化绑定，防止切换资料卷或误扫码串号</p>
          </div>
        </div>

        <div v-if="!status" class="banner banner-info">等待服务核对绑定状态。</div>
        <div v-else class="info-list">
          <div class="info-row">
            <span>当前绑定 UIN</span>
            <strong class="mono">{{ status?.boundUin || '尚未绑定（开箱待首次登录）' }}</strong>
          </div>
          <div class="info-row">
            <span>绑定模式</span>
            <span class="pill" :class="status?.accountLocked ? 'pill-warn' : 'pill-ok'">
              {{ status?.accountLocked ? '配置硬锁定 (expectedUin)' : '动态开箱绑定' }}
            </span>
          </div>
          <div class="info-row">
            <span>当前身份状态</span>
            <strong class="mono">{{ status?.identity ?? '-' }}</strong>
          </div>
        </div>

        <div v-if="status?.accountLocked" class="banner banner-info">
          <BrandIcon name="lock" :size="17" />
          <div>
            配置文件已显式指定 <code class="mono">account.expectedUin</code>，WebUI 已隐藏解绑入口。如需更换账号，请修改服务端配置后重启。
          </div>
        </div>

        <div v-else-if="status && !status.boundUin" class="banner banner-info">
          <BrandIcon name="cat" :size="17" />
          <div>
            当前尚未绑定任何 QQ 账号。在「总览与登录」完成首次手机扫码后，核心将自动原子持久化该 UIN。
          </div>
        </div>

        <div v-else-if="canUnbind" class="danger-zone">
          <div>
            <strong>解绑并重置当前 QQ 账号</strong>
            <p>
              将断开 AstrBot 反向 WS，清除消息映射、快照、序列索引与操作记录，并尝试退出桌面 QQ；保留管理员密码、配置与 QQ 资料卷。
            </p>
          </div>
          <button
            type="button"
            class="btn btn-danger-ghost"
            :disabled="isRateLimited || status?.state === 'resetting'"
            @click="openUnbindModal"
          >
            <BrandIcon name="unlock" :size="16" />
            <span>{{ isRateLimited ? `冷却中 (${cooldownSeconds}s)` : '解绑当前 QQ 账号' }}</span>
          </button>
        </div>
      </article>

      <!-- WebUI 管理员安全卡片 -->
      <article class="surface-card sec-card">
        <div class="sec-card-head">
          <div class="sec-icon is-sakura">
            <BrandIcon name="key" :size="20" />
          </div>
          <div>
            <h3>WebUI 管理员凭据</h3>
            <p>采用 OpenSSL scrypt + 32 字节随机盐落盘，零明文存储</p>
          </div>
        </div>

        <div class="info-list">
          <div class="info-row">
            <span>管理员账号</span>
            <strong class="mono">{{ username }}</strong>
          </div>
          <div class="info-row">
            <span>会话隔离机制</span>
            <strong>HttpOnly + SameSite=Strict + 内存 CSRF</strong>
          </div>
          <div class="info-row">
            <span>凭据隔离边界</span>
            <strong>仅用于管理后台，与 QQ 登录完全隔离</strong>
          </div>
        </div>

        <div class="banner banner-info">
          <BrandIcon name="shield" :size="17" />
          <div>
            修改管理员密码后，全部浏览器会话将立即失效并要求使用新密码重新登录；此操作不会退出已在线的 QQ 或中断 AstrBot 业务转发。
          </div>
        </div>

        <div class="sec-actions">
          <button
            type="button"
            class="btn btn-primary"
            :disabled="isRateLimited"
            @click="openPasswordModal"
          >
            <BrandIcon name="key" :size="16" />
            <span>{{ isRateLimited ? `冷却中 (${cooldownSeconds}s)` : '修改管理员密码' }}</span>
          </button>
        </div>
      </article>
    </div>

    <!-- 弹窗 1：修改管理员密码 -->
    <div v-if="showPasswordModal" class="modal-backdrop" @click.self="closePasswordModal">
      <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="pw-modal-title">
        <div class="modal-header">
          <div>
            <h3 id="pw-modal-title" class="modal-title">修改 WebUI 管理员密码</h3>
            <p class="field-hint">成功后所有活跃会话会立即失效，不影响 QQ 在线状态。</p>
          </div>
          <button type="button" class="btn-icon" aria-label="关闭弹窗" @click="closePasswordModal">
            <BrandIcon name="close" :size="16" />
          </button>
        </div>

        <form class="modal-form" @submit.prevent="submitPasswordChange">
          <div v-if="passwordError" class="banner banner-danger">
            <BrandIcon name="alert" :size="17" />
            <div>
              <div class="banner-title">
                {{ passwordError.title }}
                <span v-if="passwordError.code" class="banner-code">{{ passwordError.code }}</span>
              </div>
              <div>{{ passwordError.detail }}</div>
            </div>
          </div>

          <div v-if="isRateLimited" class="banner banner-warn">
            <BrandIcon name="alert" :size="17" />
            <div>凭据核验处于服务端限流冷却期，请在 <strong>{{ cooldownSeconds }} 秒</strong>后再试。</div>
          </div>

          <div class="field-group">
            <label class="field-label" for="cur-pw">当前管理员密码</label>
            <div class="input-wrap">
              <input
                id="cur-pw"
                v-model="currentPassword"
                :type="showCurrentPw ? 'text' : 'password'"
                class="text-input has-toggle"
                autocomplete="current-password"
                placeholder="输入当前 WebUI 管理员密码"
                :disabled="passwordBusy"
              />
              <button
                type="button"
                class="input-toggle"
                :aria-label="showCurrentPw ? '隐藏密码' : '显示密码'"
                @click="showCurrentPw = !showCurrentPw"
              >
                <BrandIcon :name="showCurrentPw ? 'eye-off' : 'eye'" :size="17" />
              </button>
            </div>
          </div>

          <div class="field-group">
            <div class="field-label-row">
              <label class="field-label" for="new-pw">新管理员密码</label>
              <span class="field-meta mono">
                {{ newPasswordStats.codePoints }} 字符 / {{ newPasswordStats.bytes }} 字节
              </span>
            </div>
            <div class="input-wrap">
              <input
                id="new-pw"
                v-model="newPassword"
                :type="showNewPw ? 'text' : 'password'"
                class="text-input has-toggle"
                autocomplete="new-password"
                placeholder="至少 10 个字符，上限 256 UTF-8 字节"
                :disabled="passwordBusy"
              />
              <button
                type="button"
                class="input-toggle"
                :aria-label="showNewPw ? '隐藏密码' : '显示密码'"
                @click="showNewPw = !showNewPw"
              >
                <BrandIcon :name="showNewPw ? 'eye-off' : 'eye'" :size="17" />
              </button>
            </div>
            <p class="field-hint">保留空格且不自动规范化，禁止 NUL 字符。</p>
          </div>

          <div class="field-group">
            <label class="field-label" for="confirm-new-pw">确认新管理员密码</label>
            <input
              id="confirm-new-pw"
              v-model="confirmNewPassword"
              :type="showNewPw ? 'text' : 'password'"
              class="text-input"
              autocomplete="new-password"
              placeholder="再次输入新密码（仅本地校验）"
              :disabled="passwordBusy"
            />
          </div>

          <div class="modal-actions">
            <button type="button" class="btn btn-soft" :disabled="passwordBusy" @click="closePasswordModal">
              取消
            </button>
            <button
              type="submit"
              class="btn btn-primary"
              :disabled="passwordBusy || isRateLimited"
            >
              {{
                passwordBusy
                  ? '正在加密保存…'
                  : isRateLimited
                    ? `冷却中 (${cooldownSeconds}s)`
                    : '确认修改密码'
              }}
            </button>
          </div>
        </form>
      </div>
    </div>

    <!-- 弹窗 2：解绑 QQ 账号二次确认 -->
    <div v-if="showUnbindModal" class="modal-backdrop" @click.self="closeUnbindModal">
      <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="unbind-modal-title">
        <div class="modal-header">
          <div>
            <h3 id="unbind-modal-title" class="modal-title">确认解绑 QQ 账号</h3>
            <p class="field-hint">提交前系统将再次向服务端核对当前绑定号码，防止多标签页误解绑。</p>
          </div>
          <button type="button" class="btn-icon" aria-label="关闭弹窗" @click="closeUnbindModal">
            <BrandIcon name="close" :size="16" />
          </button>
        </div>

        <form class="modal-form" @submit.prevent="submitUnbind">
          <div class="unbind-target">
            <span>待解绑账号 (UIN)</span>
            <strong class="mono">{{ capturedUin }}</strong>
          </div>

          <div class="unbind-scope">
            <div class="scope-col">
              <strong class="txt-danger">将会清除</strong>
              <ul>
                <li>AstrBot 反向 WS 连接立即断开</li>
                <li>消息短 ID 映射、消息快照</li>
                <li>原生序列索引与操作记录</li>
                <li>尝试通知容器内桌面 QQ 退出</li>
              </ul>
            </div>
            <div class="scope-col">
              <strong class="txt-ok">将会保留</strong>
              <ul>
                <li>WebUI 管理员账号与当前会话</li>
                <li>消息短 ID 递增计数器</li>
                <li>访问白名单与服务配置文件</li>
                <li>QQ 资料卷（换号前请自行核查）</li>
              </ul>
            </div>
          </div>

          <div v-if="unbindError" class="banner banner-danger">
            <BrandIcon name="alert" :size="17" />
            <div>
              <div class="banner-title">
                {{ unbindError.title }}
                <span v-if="unbindError.code" class="banner-code">{{ unbindError.code }}</span>
              </div>
              <div>{{ unbindError.detail }}</div>
            </div>
          </div>

          <div v-if="isRateLimited" class="banner banner-warn">
            <BrandIcon name="alert" :size="17" />
            <div>凭据核验处于服务端限流冷却期，请在 <strong>{{ cooldownSeconds }} 秒</strong>后再试。</div>
          </div>

          <div class="field-group">
            <label class="field-label" for="unbind-pw">复核 WebUI 管理员密码</label>
            <div class="input-wrap">
              <input
                id="unbind-pw"
                v-model="unbindPassword"
                :type="showUnbindPw ? 'text' : 'password'"
                class="text-input has-toggle"
                autocomplete="current-password"
                placeholder="输入管理员密码以确认解绑"
                :disabled="unbindBusy"
              />
              <button
                type="button"
                class="input-toggle"
                :aria-label="showUnbindPw ? '隐藏密码' : '显示密码'"
                @click="showUnbindPw = !showUnbindPw"
              >
                <BrandIcon :name="showUnbindPw ? 'eye-off' : 'eye'" :size="17" />
              </button>
            </div>
          </div>

          <div class="modal-actions">
            <button type="button" class="btn btn-soft" :disabled="unbindBusy" @click="closeUnbindModal">
              取消
            </button>
            <button
              type="submit"
              class="btn btn-danger"
              :disabled="unbindBusy || isRateLimited"
            >
              {{
                unbindBusy
                  ? '正在核验并解绑…'
                  : isRateLimited
                    ? `冷却中 (${cooldownSeconds}s)`
                    : '确认解绑并重置'
              }}
            </button>
          </div>
        </form>
      </div>
    </div>
  </section>
</template>

<style scoped>
.security-wrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.sec-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}

.sec-card {
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.sec-card-head {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.sec-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 14px;
  flex-shrink: 0;
}

.sec-icon.is-blue {
  background: var(--info-soft);
  color: var(--blue);
}

.sec-icon.is-sakura {
  background: var(--danger-soft);
  color: var(--accent-sakura);
}

.sec-card-head h3 {
  font-size: 1.08rem;
  font-weight: 850;
  color: var(--ink);
  margin-bottom: 3px;
}

.sec-card-head p {
  font-size: 0.84rem;
  color: var(--muted);
}

.info-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 15px;
  background: color-mix(in srgb, var(--paper) 75%, var(--panel));
  border: 1px solid var(--line);
}

.info-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 0.86rem;
}

.info-row span:first-child {
  color: var(--muted);
}

.info-row strong {
  color: var(--ink);
  text-align: right;
}

.danger-zone {
  margin-top: auto;
  padding: 16px;
  border-radius: 16px;
  border: 1px dashed color-mix(in srgb, var(--danger) 42%, var(--line));
  background: color-mix(in srgb, var(--danger-soft) 55%, var(--panel));
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}

.danger-zone strong {
  display: block;
  color: var(--ink);
  font-size: 0.92rem;
  margin-bottom: 4px;
}

.danger-zone p {
  font-size: 0.82rem;
  color: var(--copy);
  line-height: 1.55;
}

.sec-actions {
  margin-top: auto;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.modal-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.unbind-target {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 15px;
  border-radius: 13px;
  background: var(--danger-soft);
  border: 1px solid color-mix(in srgb, var(--danger) 30%, transparent);
  font-size: 0.88rem;
}

.unbind-target strong {
  font-size: 1.06rem;
  color: var(--danger);
}

.unbind-scope {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.scope-col {
  padding: 12px;
  border-radius: 13px;
  background: color-mix(in srgb, var(--paper) 80%, var(--panel));
  border: 1px solid var(--line);
  font-size: 0.8rem;
}

.scope-col strong {
  display: block;
  margin-bottom: 6px;
}

.scope-col ul {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--copy);
}

.txt-danger {
  color: var(--danger);
}

.txt-ok {
  color: var(--ok);
}

@media (max-width: 820px) {
  .sec-grid,
  .unbind-scope {
    grid-template-columns: 1fr;
  }
}
</style>
