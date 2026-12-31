<script setup lang="ts">
import { computed, ref } from 'vue'
import BrandIcon from '../components/BrandIcon.vue'
import chibiSticker from '../assets/sakuraneko-chibi.webp'
import { api } from '../api/client'
import { isApiRequestError, isUnconfirmed, presentError } from '../api/errors'
import {
  countCodePoints,
  countUtf8Bytes,
  validatePassword,
  validateSetupCode,
  validateUsername,
} from '../api/validators'
import { applyAuthState, refreshAuthState } from '../composables/useAuthSession'
import { useRateLimit } from '../composables/useRateLimit'
import { pushToast } from '../composables/useToast'

const { cooldownSeconds, isRateLimited, triggerRateLimitCooldown } = useRateLimit()

const setupCode = ref('')
const username = ref('')
const password = ref('')
const confirmPassword = ref('')
const showSetupCode = ref(false)
const showPassword = ref(false)
const submitting = ref(false)
const errorBanner = ref<{ title: string; detail: string; code?: string } | null>(null)

const passwordStats = computed(() => ({
  codePoints: countCodePoints(password.value),
  bytes: countUtf8Bytes(password.value),
}))

async function handleSubmit(): Promise<void> {
  if (submitting.value || isRateLimited.value) return
  errorBanner.value = null

  const codeErr = validateSetupCode(setupCode.value)
  if (codeErr) {
    errorBanner.value = { title: '请核对引导码', detail: codeErr }
    return
  }

  const userErr = validateUsername(username.value)
  if (userErr) {
    errorBanner.value = { title: '用户名格式有误', detail: userErr }
    return
  }

  const passErr = validatePassword(password.value, {
    requireMinCodePoints: true,
    label: '管理员密码',
  })
  if (passErr) {
    errorBanner.value = { title: '密码不符合要求', detail: passErr }
    return
  }

  if (password.value !== confirmPassword.value) {
    errorBanner.value = { title: '两次密码输入不一致', detail: '请重新核对确认密码。' }
    return
  }

  const payload = {
    setupCode: setupCode.value,
    username: username.value,
    password: password.value,
  }

  submitting.value = true
  try {
    const auth = await api.setupAdmin(payload)
    setupCode.value = ''
    password.value = ''
    confirmPassword.value = ''
    pushToast('管理员创建成功，已为您自动建立会话', 'ok')
    applyAuthState(auth)
  } catch (error: unknown) {
    setupCode.value = ''
    showSetupCode.value = false
    showPassword.value = false
    password.value = ''
    confirmPassword.value = ''

    if (isApiRequestError(error)) {
      if (error.code === 'already_initialized') {
        pushToast('管理员已由其他窗口完成初始化，正在前往登录页', 'info')
        await refreshAuthState({ silent: true, notice: '管理员账号已初始化，请直接登录。' })
        return
      }
      if (error.code === 'rate_limited') {
        triggerRateLimitCooldown(error.retryAfter)
      }
      if (isUnconfirmed(error)) {
        // 网络中断后主动复核 auth/state 避免重复初始化报错
        const probed = await refreshAuthState({ silent: true })
        if (probed?.initialized) return
      }
    }

    const info = presentError(error, '初始化引导码核验失败，请对照本次容器启动日志逐字输入。')
    errorBanner.value = { title: info.title, detail: info.detail, code: info.code }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <main class="auth-page page-container">
    <div class="airmail-card setup-card arrive">
      <div class="setup-intro">
        <span class="pill">
          <BrandIcon name="sparkle" :size="14" />
          首次启动引导 · Setup
        </span>
        <h1 class="hero-title">
          欢迎来到 <span>NapSakuraneko</span>
        </h1>
        <p class="hero-desc">
          检测到当前实例尚未创建 WebUI 管理员。请输入容器标准输出日志（或只读预置文件 <code class="mono">/run/secrets/webui_setup_code</code>）中的一次性引导码，完成初始化保护。
        </p>

        <div class="guide-points">
          <div class="point-item">
            <span class="point-dot" />
            <div>
              <strong>独立慢哈希落盘</strong>
              <p>管理员密码通过 OpenSSL scrypt + 32 字节随机盐派生存储于 SQLite，仅用于管理本控制台。</p>
            </div>
          </div>
          <div class="point-item">
            <span class="point-dot is-pink" />
            <div>
              <strong>与 QQ 登录严格隔离</strong>
              <p>此密码不是 QQ 密码；后续 QQ 登录仅通过手机扫码或资料卷快速登录完成。</p>
            </div>
          </div>
        </div>

        <div class="mascot-shelf">
          <img
            :src="chibiSticker"
            width="140"
            height="145"
            alt="樱奈子迎宾贴纸"
            class="chibi-img chibi-float"
          />
          <div class="mascot-bubble">
            初始化成功后会立即销毁引导码，并直接进入控制台喵~
          </div>
        </div>
      </div>

      <form class="setup-form" @submit.prevent="handleSubmit">
        <div class="form-head">
          <h2>创建管理员账号</h2>
          <p>请从服务器 <code class="mono">docker logs</code> 获取本次启动的一次性引导码。</p>
        </div>

        <div v-if="errorBanner" class="banner banner-danger">
          <BrandIcon name="alert" :size="18" />
          <div>
            <div class="banner-title">
              {{ errorBanner.title }}
              <span v-if="errorBanner.code" class="banner-code">{{ errorBanner.code }}</span>
            </div>
            <div>{{ errorBanner.detail }}</div>
          </div>
        </div>

        <div v-if="isRateLimited" class="banner banner-warn">
          <BrandIcon name="alert" :size="18" />
          <div>验证失败次数达到阈值，请等待 <strong>{{ cooldownSeconds }} 秒</strong>冷却后再试。</div>
        </div>

        <div class="field-group">
          <label class="field-label" for="setup-code">一次性初始化引导码</label>
          <div class="input-wrap">
            <input
              id="setup-code"
              v-model="setupCode"
              :type="showSetupCode ? 'text' : 'password'"
              class="text-input has-toggle mono"
              autocomplete="off"
              spellcheck="false"
              placeholder="例如 a1b2c3d4-e5f67890-..."
              :disabled="submitting"
            />
            <button
              type="button"
              class="input-toggle"
              :aria-label="showSetupCode ? '隐藏引导码' : '显示引导码'"
              @click="showSetupCode = !showSetupCode"
            >
              <BrandIcon :name="showSetupCode ? 'eye-off' : 'eye'" :size="17" />
            </button>
          </div>
          <p class="field-hint">逐字保留分隔符；若通过预置 secret 文件指定，请直接输入对应内容。</p>
        </div>

        <div class="field-group">
          <label class="field-label" for="setup-user">管理员用户名</label>
          <input
            id="setup-user"
            v-model="username"
            type="text"
            class="text-input"
            autocomplete="username"
            spellcheck="false"
            placeholder="3–32 位 ASCII 字母、数字、_ 或 -"
            :disabled="submitting"
          />
        </div>

        <div class="field-group">
          <div class="field-label-row">
            <label class="field-label" for="setup-pass">管理员密码</label>
            <span class="field-meta mono">
              {{ passwordStats.codePoints }} 字符 / {{ passwordStats.bytes }} 字节
            </span>
          </div>
          <div class="input-wrap">
            <input
              id="setup-pass"
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              class="text-input has-toggle"
              autocomplete="new-password"
              placeholder="至少 10 个字符（最多 256 UTF-8 字节）"
              :disabled="submitting"
            />
            <button
              type="button"
              class="input-toggle"
              :aria-label="showPassword ? '隐藏密码' : '显示密码'"
              @click="showPassword = !showPassword"
            >
              <BrandIcon :name="showPassword ? 'eye-off' : 'eye'" :size="17" />
            </button>
          </div>
          <p class="field-hint">支持任意 UTF-8 字符并保留空格，不含空字符。</p>
        </div>

        <div class="field-group">
          <label class="field-label" for="setup-confirm">确认管理员密码</label>
          <input
            id="setup-confirm"
            v-model="confirmPassword"
            :type="showPassword ? 'text' : 'password'"
            class="text-input"
            autocomplete="new-password"
            placeholder="再次输入管理员密码（仅本地比对）"
            :disabled="submitting"
          />
        </div>

        <button
          type="submit"
          class="btn btn-primary submit-btn"
          :disabled="submitting || isRateLimited"
        >
          <BrandIcon name="shield" :size="17" />
          <span>
            {{
              submitting
                ? '正在初始化管理员…'
                : isRateLimited
                  ? `冷却中 (${cooldownSeconds}s)`
                  : '完成初始化并进入控制台'
            }}
          </span>
        </button>
      </form>
    </div>
  </main>
</template>

<style scoped>
.auth-page {
  min-height: calc(100vh - 130px);
  display: grid;
  place-items: center;
  padding: 28px 0 42px;
}

.setup-card {
  width: min(980px, 100%);
  display: grid;
  grid-template-columns: 1.05fr 1fr;
  gap: 0;
}

.setup-intro {
  padding: 36px 34px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 16px;
  border-right: 1px solid var(--line);
}

.hero-title {
  font-size: clamp(1.75rem, 2.8vw, 2.25rem);
  font-weight: 900;
  line-height: 1.18;
  letter-spacing: -0.025em;
  color: var(--ink);
}

.hero-title span {
  background: var(--title-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.hero-desc {
  font-size: 0.92rem;
  color: var(--copy);
  line-height: 1.72;
}

.guide-points {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 4px;
}

.point-item {
  display: flex;
  align-items: flex-start;
  gap: 11px;
}

.point-dot {
  width: 10px;
  height: 10px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--aqua);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--aqua) 22%, transparent);
  flex-shrink: 0;
}

.point-dot.is-pink {
  background: var(--accent-sakura);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent-sakura) 22%, transparent);
}

.point-item strong {
  display: block;
  font-size: 0.9rem;
  color: var(--ink);
}

.point-item p {
  font-size: 0.82rem;
  color: var(--muted);
}

.mascot-shelf {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 14px;
  padding-top: 8px;
}

.chibi-img {
  width: 116px;
  height: auto;
  filter: drop-shadow(0 10px 14px rgb(41 112 196 / 18%));
  flex-shrink: 0;
}

.mascot-bubble {
  padding: 10px 14px;
  border-radius: 16px 16px 16px 4px;
  background: var(--panel);
  border: 1px solid var(--line);
  font-size: 0.82rem;
  font-weight: 650;
  color: var(--copy);
  box-shadow: var(--shade);
}

.setup-form {
  padding: 36px 34px;
  background: color-mix(in srgb, var(--panel) 94%, transparent);
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.form-head h2 {
  font-size: 1.24rem;
  font-weight: 850;
  color: var(--ink);
  margin-bottom: 4px;
}

.form-head p {
  font-size: 0.84rem;
  color: var(--muted);
}

.submit-btn {
  width: 100%;
  min-height: 46px;
  margin-top: 6px;
}

@media (max-width: 860px) {
  .setup-card {
    grid-template-columns: 1fr;
  }
  .setup-intro {
    border-right: none;
    border-bottom: 1px solid var(--line);
    padding: 26px 22px;
  }
  .setup-form {
    padding: 26px 22px;
  }
}
</style>
