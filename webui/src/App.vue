<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import AmbientBackdrop from './components/AmbientBackdrop.vue'
import AppHeader, { type ConsoleTab } from './components/AppHeader.vue'
import BrandIcon from './components/BrandIcon.vue'
import ServiceOfflineCard from './components/ServiceOfflineCard.vue'
import ServiceTransition from './components/ServiceTransition.vue'
import SetupView from './views/SetupView.vue'
import LoginView from './views/LoginView.vue'
import ConsoleView from './views/ConsoleView.vue'
import { api } from './api/client'
import { isApiRequestError, presentError } from './api/errors'
import {
  applyAuthState,
  checkServiceHealth,
  handleUnauthorized,
  refreshAuthState,
  syncSessionAfterCsrfError,
  useAuthSession,
} from './composables/useAuthSession'
import { useConsoleState } from './composables/useConsoleState'
import { useToast } from './composables/useToast'
import UpdateDialog from './components/UpdateDialog.vue'
import { useUpdateCheck } from './composables/useUpdateCheck'

const { phase, session, offlineMessage, offlineCode, healthLive, isAuthenticated } = useAuthSession()
const { status } = useConsoleState()
const { visible, check, clear } = useUpdateCheck()
const { toasts, dismissToast, pushToast } = useToast()

function tabFromPathname(pathname: string): ConsoleTab {
  if (pathname === '/logs') return 'logs'
  if (pathname === '/config') return 'config'
  if (pathname === '/doctor') return 'doctor'
  if (pathname === '/security') return 'security'
  return 'overview'
}

const activeTab = ref<ConsoleTab>(tabFromPathname(window.location.pathname))
const loggingOut = ref(false)

watch(activeTab, (tab) => {
  if (!isAuthenticated.value) return
  const target = tab === 'overview' ? '/console' : '/' + tab
  if (window.location.pathname !== target) {
    window.history.replaceState(null, '', target)
  }
})

watch(isAuthenticated, (authed) => {
  if (authed) {
    activeTab.value = tabFromPathname(window.location.pathname)
    void check()
  } else clear()
})

onMounted(() => {
  void refreshAuthState()
})

async function handleLogout(): Promise<void> {
  if (loggingOut.value || !session.value.csrfToken) return
  loggingOut.value = true
  try {
    const nextAuth = await api.logoutAdmin(session.value.csrfToken)
    pushToast('已安全退出当前管理员会话（QQ 在线态不受影响）', 'info')
    applyAuthState(nextAuth, '您已退出当前管理员会话。')
  } catch (error: unknown) {
    if (isApiRequestError(error)) {
      if (error.code === 'unauthorized') {
        await handleUnauthorized('当前会话已过期，已返回登录页。')
        return
      }
      if (error.code === 'csrf') {
        const alive = await syncSessionAfterCsrfError()
        if (alive) {
          pushToast('安全令牌已更新，请再次点击退出以确认。', 'warn')
        }
        return
      }
    }
    const info = presentError(error)
    pushToast(`${info.title}：${info.detail}`, 'danger')
    await refreshAuthState({ silent: true })
  } finally {
    loggingOut.value = false
  }
}
</script>

<template>
  <AmbientBackdrop />
  <UpdateDialog v-if="isAuthenticated && visible" />

  <div class="app-shell">
    <AppHeader
      :authenticated="isAuthenticated"
      :username="session.username"
      :active-tab="activeTab"
      :status="status"
      :logging-out="loggingOut"
      @update:active-tab="activeTab = $event"
      @logout="handleLogout"
    />

    <div class="app-content">
      <div v-if="phase === 'loading'" class="boot-loader">
        <div class="boot-card surface-card">
          <BrandIcon name="refresh" :size="26" class="spin" />
          <p>正在检查 NapSakuraneko 管理服务与会话状态…</p>
        </div>
      </div>

      <ServiceOfflineCard
        v-else-if="phase === 'offline'"
        :message="offlineMessage"
        :code="offlineCode"
        :health-live="healthLive"
        @retry="refreshAuthState()"
        @probe-health="checkServiceHealth()"
      />

      <ServiceTransition v-else-if="phase === 'restart' || phase === 'shutdown'" :action="phase" />
      <SetupView v-else-if="phase === 'setup'" />
      <LoginView v-else-if="phase === 'login'" />
      <ConsoleView
        v-else
        :active-tab="activeTab"
        :username="session.username"
      />
    </div>

    <footer class="site-footer">
      <div class="page-container footer-inner">
        <span>NapSakuraneko WebUI · 同源零外链静态托管</span>
        <span class="footer-sep">·</span>
        <span>管理员鉴权、QQ 登录、运行配置与脱敏诊断</span>
      </div>
    </footer>
  </div>

  <!-- 全局轻提示 -->
  <div class="toast-stack" aria-live="polite" aria-atomic="true">
    <div
      v-for="item in toasts"
      :key="item.id"
      class="toast-item"
      :class="'toast-' + item.tone"
      @click="dismissToast(item.id)"
    >
      <BrandIcon :name="item.tone === 'ok' ? 'check' : item.tone === 'info' ? 'sparkle' : 'alert'" :size="16" />
      <span>{{ item.message }}</span>
    </div>
  </div>
</template>

<style scoped>
.app-shell {
  position: relative;
  z-index: 1;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.app-content {
  flex: 1;
}

.boot-loader {
  min-height: calc(100vh - 140px);
  display: grid;
  place-items: center;
  padding: 24px;
}

.boot-card {
  padding: 28px 34px;
  display: flex;
  align-items: center;
  gap: 14px;
  color: var(--blue);
  font-weight: 750;
}

.boot-card p {
  color: var(--copy);
  font-size: 0.94rem;
}

.site-footer {
  margin-top: auto;
  border-top: 1px solid var(--line);
  background: color-mix(in srgb, var(--panel) 72%, var(--paper));
  padding: 16px 0;
}

.footer-inner {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 0.8rem;
  color: var(--muted);
}

.footer-sep {
  color: var(--aqua);
  font-weight: 900;
}

.toast-stack {
  position: fixed;
  right: 22px;
  bottom: 22px;
  z-index: 95;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  max-width: min(440px, calc(100% - 28px));
  pointer-events: none;
}

.toast-item {
  pointer-events: auto;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 10px 18px;
  border-radius: 999px;
  background: var(--panel);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shade-hover);
  font-size: 0.86rem;
  font-weight: 750;
  color: var(--ink);
}

.toast-ok {
  border-color: color-mix(in srgb, var(--ok) 44%, var(--line));
  color: var(--ok);
}

.toast-warn {
  border-color: color-mix(in srgb, var(--warn) 48%, var(--line));
  color: var(--warn);
}

.toast-danger {
  border-color: color-mix(in srgb, var(--danger) 48%, var(--line));
  color: var(--danger);
}

.toast-info {
  border-color: color-mix(in srgb, var(--bright) 44%, var(--line));
  color: var(--blue);
}
</style>
