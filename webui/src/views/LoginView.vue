<script setup lang="ts">
import { ref } from 'vue'
import BrandIcon from '../components/BrandIcon.vue'
import avatarImg from '../assets/sakuraneko-avatar.webp'
import chibiSticker from '../assets/sakuraneko-chibi.webp'
import { api } from '../api/client'
import { isApiRequestError, isUnconfirmed, presentError } from '../api/errors'
import { validatePassword, validateUsername } from '../api/validators'
import {
  applyAuthState,
  clearAuthNotice,
  refreshAuthState,
  useAuthSession,
} from '../composables/useAuthSession'
import { useRateLimit } from '../composables/useRateLimit'
import { pushToast } from '../composables/useToast'

const { noticeMessage } = useAuthSession()
const { cooldownSeconds, isRateLimited, triggerRateLimitCooldown } = useRateLimit()

const username = ref('')
const password = ref('')
const showPassword = ref(false)
const submitting = ref(false)
const errorBanner = ref<{ title: string; detail: string; code?: string } | null>(null)

async function handleLogin(): Promise<void> {
  if (submitting.value || isRateLimited.value) return
  errorBanner.value = null
  clearAuthNotice()

  const userErr = validateUsername(username.value)
  if (userErr) {
    errorBanner.value = { title: '请核对用户名', detail: userErr }
    return
  }

  const passErr = validatePassword(password.value, {
    requireMinCodePoints: false,
    label: '管理员密码',
  })
  if (passErr) {
    errorBanner.value = { title: '请核对密码', detail: passErr }
    return
  }

  const payload = {
    username: username.value,
    password: password.value,
  }

  submitting.value = true
  try {
    const auth = await api.loginAdmin(payload)
    password.value = ''
    pushToast(`欢迎回来，${auth.username}`, 'ok')
    applyAuthState(auth)
  } catch (error: unknown) {
    // 登录失败保留用户名、清空口令（遵循文档 5.1）
    password.value = ''
    showPassword.value = false

    if (isApiRequestError(error)) {
      if (error.code === 'setup_required') {
        await refreshAuthState({ silent: true })
        return
      }
      if (error.code === 'rate_limited') {
        triggerRateLimitCooldown(error.retryAfter)
      }
      if (isUnconfirmed(error)) {
        const probed = await refreshAuthState({ silent: true })
        if (probed?.authenticated) return
      }
    }

    const info = presentError(error, '管理员账号或密码不正确，请核对后重试。')
    errorBanner.value = { title: info.title, detail: info.detail, code: info.code }
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <main class="login-page page-container">
    <div class="airmail-card login-card arrive">
      <div class="login-header">
        <div class="avatar-ring">
          <img :src="avatarImg" width="68" height="68" alt="樱奈子头像" />
        </div>
        <div>
          <span class="pill">WebUI 管理员鉴权</span>
          <h1>登录 <span>NapSakuraneko</span></h1>
          <p>进入 6960 控制台查看运行状态、QQ 扫码/快速登录与 Doctor 诊断。</p>
        </div>
      </div>

      <div v-if="noticeMessage" class="banner banner-info">
        <BrandIcon name="shield" :size="18" />
        <div>{{ noticeMessage }}</div>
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
        <div>多次登录失败已触发服务端限流，请在 <strong>{{ cooldownSeconds }} 秒</strong>后重新提交。</div>
      </div>

      <form class="login-form" @submit.prevent="handleLogin">
        <div class="field-group">
          <label class="field-label" for="login-user">管理员用户名</label>
          <input
            id="login-user"
            v-model="username"
            type="text"
            class="text-input"
            autocomplete="username"
            spellcheck="false"
            placeholder="输入管理员用户名（区分大小写）"
            :disabled="submitting"
          />
        </div>

        <div class="field-group">
          <label class="field-label" for="login-pass">管理员密码</label>
          <div class="input-wrap">
            <input
              id="login-pass"
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              class="text-input has-toggle"
              autocomplete="current-password"
              placeholder="输入 WebUI 管理员密码（非 QQ 密码）"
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
        </div>

        <button
          type="submit"
          class="btn btn-primary submit-btn"
          :disabled="submitting || isRateLimited"
        >
          <BrandIcon name="lock" :size="16" />
          <span>
            {{
              submitting
                ? '正在核验身份…'
                : isRateLimited
                  ? `限流冷却中 (${cooldownSeconds}s)`
                  : '安全登录控制台'
            }}
          </span>
        </button>
      </form>

      <div class="login-foot">
        <p>采用 HttpOnly 会话与独立 CSRF 校验；本页面不接收 QQ 密码或短信验证码。</p>
        <img
          :src="chibiSticker"
          width="82"
          height="85"
          alt=""
          aria-hidden="true"
          class="corner-chibi chibi-float"
        />
      </div>
    </div>
  </main>
</template>

<style scoped>
.login-page {
  min-height: calc(100vh - 130px);
  display: grid;
  place-items: center;
  padding: 28px 0 42px;
}

.login-card {
  width: min(500px, 100%);
  padding: 32px 32px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.login-header {
  display: flex;
  align-items: center;
  gap: 16px;
}

.avatar-ring {
  width: 72px;
  height: 72px;
  border-radius: 22px;
  padding: 3px;
  background: linear-gradient(135deg, var(--aqua), var(--bright), var(--accent-sakura));
  box-shadow: 0 10px 24px rgb(22 135 250 / 22%);
  flex-shrink: 0;
}

.avatar-ring img {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 19px;
  object-fit: cover;
}

.login-header h1 {
  margin-top: 6px;
  font-size: 1.48rem;
  font-weight: 900;
  color: var(--ink);
  line-height: 1.2;
}

.login-header h1 span {
  background: var(--title-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.login-header p {
  margin-top: 4px;
  font-size: 0.84rem;
  color: var(--muted);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 4px;
}

.submit-btn {
  width: 100%;
  min-height: 46px;
  margin-top: 4px;
}

.login-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.login-foot p {
  font-size: 0.78rem;
  color: var(--muted);
  line-height: 1.5;
}

.corner-chibi {
  width: 72px;
  height: auto;
  flex-shrink: 0;
  filter: drop-shadow(0 8px 12px rgb(41 112 196 / 16%));
}

@media (max-width: 520px) {
  .login-card {
    padding: 24px 20px 20px;
  }
  .login-header {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
