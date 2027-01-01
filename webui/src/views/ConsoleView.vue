<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import BrandIcon from '../components/BrandIcon.vue'
import QqLoginPanel from '../components/QqLoginPanel.vue'
import StatusCards from '../components/StatusCards.vue'
import DoctorPanel from '../components/DoctorPanel.vue'
import ConfigPanel from '../components/ConfigPanel.vue'
import LogPanel from '../components/LogPanel.vue'
import SecurityActions from '../components/SecurityActions.vue'
import chibiSticker from '../assets/sakuraneko-chibi.webp'
import type { ConsoleTab } from '../components/AppHeader.vue'
import { useConsoleState } from '../composables/useConsoleState'

const props = defineProps<{
  activeTab: ConsoleTab
  username: string
}>()

const {
  status,
  statusLoading,
  statusError,
  lastStatusAt,
  doctor,
  doctorLoading,
  doctorError,
  lastDoctorAt,
  qrImage,
  qrLoading,
  qrNotice,
  loginActionBusy,
  loginActionBanner,
  isQqOnlineMatched,
  startStatusPolling,
  stopStatusPolling,
  fetchStatusNow,
  fetchDoctorNow,
  fetchQrIfNeeded,
  setLoginAreaVisible,
  setDoctorVisible,
  executeLoginAction,
} = useConsoleState()

onMounted(() => {
  setLoginAreaVisible(props.activeTab === 'overview')
  startStatusPolling()
  setDoctorVisible(props.activeTab === 'doctor')
})

onUnmounted(() => {
  stopStatusPolling()
})

watch(
  () => props.activeTab,
  (tab) => {
    setLoginAreaVisible(tab === 'overview')
    setDoctorVisible(tab === 'doctor')
  }
)

const lastSyncLabel = computed(() => {
  if (!lastStatusAt.value) return '等待首次同步…'
  return new Date(lastStatusAt.value).toLocaleTimeString('zh-CN', { hour12: false })
})

const pipelineSteps = computed(() => {
  const s = status.value
  return [
    {
      label: 'C++ 核心服务',
      state: s?.live ? 'ok' : 'idle',
      text: s ? (s.storageHealthy ? '存活 · 存储正常' : '存储异常') : '检测中',
    },
    {
      label: 'QQ 原生桥接',
      state: isQqOnlineMatched.value ? 'ok' : s?.state === 'mismatch' ? 'danger' : s?.bridge ? 'warn' : 'idle',
      text: !s
        ? '检测中'
        : isQqOnlineMatched.value
          ? `在线 · ${s.boundUin}`
          : s.bridge
            ? `桥接已连 (${s.state})`
            : '等待桥接',
    },
    {
      label: 'OneBot WS',
      state:
        s?.ready
          ? 'ok'
          : s?.wsState === 'auth_failed'
            ? 'danger'
            : s?.wsState === 'connected'
              ? 'info'
              : 'idle',
      text: !s
        ? '检测中'
        : s.ready
          ? '已连通 · 业务就绪'
          : s.wsState === 'connected'
            ? `已连通 (${s.reason})`
            : s.wsState === 'waiting_token' ? '等待配置令牌' : s.wsState,
    },
  ]
})
</script>

<template>
  <main class="console-main page-container">
    <!-- 顶部航空信封运行总览横幅 -->
    <section class="airmail-card hero-banner arrive">
      <div class="hero-left">
        <div class="hero-badges">
          <span class="pill">
            <span class="status-dot is-pulsing" />
            每 3 秒自动串行同步
          </span>
          <span class="hero-sync">上次更新：{{ lastSyncLabel }}</span>
        </div>
        <h1 class="hero-heading">
          NapSakuraneko <span>运行控制台</span>
        </h1>
        <p class="hero-subtitle">
          单容器独立 OneBot 11 网关 · 管理 QQ 登录、账号绑定、反向 WS 与运行配置。
        </p>

        <div class="pipeline-strip" aria-label="核心运行链路">
          <template v-for="(step, idx) in pipelineSteps" :key="step.label">
            <div class="pipe-node" :class="'is-' + step.state">
              <span class="pipe-dot" />
              <div>
                <span class="pipe-k">{{ step.label }}</span>
                <strong class="pipe-v">{{ step.text }}</strong>
              </div>
            </div>
            <span v-if="idx < pipelineSteps.length - 1" class="pipe-arrow" aria-hidden="true">→</span>
          </template>
        </div>
      </div>

      <div class="hero-right">
        <img
          :src="chibiSticker"
          width="136"
          height="140"
          alt="樱奈子控制台吉祥物"
          class="banner-chibi chibi-float"
        />
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="statusLoading"
          @click="fetchStatusNow"
        >
          <BrandIcon name="refresh" :size="15" :class="{ spin: statusLoading }" />
          <span>立即刷新状态</span>
        </button>
      </div>
    </section>

    <div v-if="statusError" class="banner banner-danger">
      <BrandIcon name="alert" :size="18" />
      <div>
        <div class="banner-title">
          {{ statusError.title }}
          <span class="banner-code">{{ statusError.code }}</span>
        </div>
        <div>{{ statusError.detail }}</div>
      </div>
    </div>

    <!-- Tab 1：总览与 QQ 登录 -->
    <template v-if="activeTab === 'overview'">
      <QqLoginPanel
        :status="status"
        :qr-image="qrImage"
        :qr-loading="qrLoading"
        :qr-notice="qrNotice"
        :action-busy="loginActionBusy"
        :action-banner="loginActionBanner"
        @refresh-qr="executeLoginAction('refresh')"
        @confirm-continue="executeLoginAction('continue')"
        @reload-qr="fetchQrIfNeeded"
        @refresh-status="fetchStatusNow"
      />
      <StatusCards :status="status" />
    </template>

    <!-- Tab 2：Doctor 深度诊断（按需加载） -->
    <DoctorPanel
      v-else-if="activeTab === 'doctor'"
      :doctor="doctor"
      :loading="doctorLoading"
      :error="doctorError"
      :last-updated-at="lastDoctorAt"
      @refresh="fetchDoctorNow"
    />

    <ConfigPanel v-else-if="activeTab === 'config'" :bound-uin="status?.boundUin" />
    <LogPanel v-else-if="activeTab === 'logs'" />

    <SecurityActions
      v-else
      :status="status"
      :username="username"
    />
  </main>
</template>

<style scoped>
.console-main {
  padding: 24px 0 48px;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.hero-banner {
  padding: 26px 28px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}

.hero-left {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.hero-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.hero-sync {
  font-size: 0.8rem;
  color: var(--muted);
}

.hero-heading {
  font-size: clamp(1.45rem, 2.3vw, 1.9rem);
  font-weight: 900;
  color: var(--ink);
  line-height: 1.2;
}

.hero-heading span {
  background: var(--title-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.hero-subtitle {
  font-size: 0.9rem;
  color: var(--copy);
}

.pipeline-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}

.pipe-node {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 8px 13px;
  border-radius: 13px;
  background: var(--panel);
  border: 1px solid var(--line);
}

.pipe-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--muted);
  flex-shrink: 0;
}

.pipe-node.is-ok .pipe-dot {
  background: var(--ok);
}

.pipe-node.is-warn .pipe-dot {
  background: var(--warn);
}

.pipe-node.is-info .pipe-dot {
  background: var(--bright);
}

.pipe-node.is-danger .pipe-dot {
  background: var(--danger);
}

.pipe-k {
  display: block;
  font-size: 0.72rem;
  color: var(--muted);
  line-height: 1.2;
}

.pipe-v {
  display: block;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--ink);
  line-height: 1.25;
}

.pipe-arrow {
  color: var(--blue);
  font-weight: 800;
  opacity: 0.7;
}

.hero-right {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.banner-chibi {
  width: 118px;
  height: auto;
  filter: drop-shadow(0 12px 14px rgb(41 112 196 / 18%));
}

@media (max-width: 820px) {
  .hero-banner {
    flex-direction: column;
    align-items: flex-start;
    padding: 22px 20px;
  }
  .hero-right {
    width: 100%;
    flex-direction: row;
    justify-content: space-between;
  }
  .banner-chibi {
    width: 82px;
  }
  .pipe-arrow {
    display: none;
  }
}
</style>
