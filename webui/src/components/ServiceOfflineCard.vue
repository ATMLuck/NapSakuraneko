<script setup lang="ts">
import { ref } from 'vue'
import BrandIcon from './BrandIcon.vue'

const props = defineProps<{
  message: string
  code: string
  healthLive: boolean | null
}>()

const emit = defineEmits<{
  retry: []
  probeHealth: []
}>()

const probing = ref(false)

async function onProbe(): Promise<void> {
  probing.value = true
  try {
    emit('probeHealth')
  } finally {
    window.setTimeout(() => {
      probing.value = false
    }, 350)
  }
}
</script>

<template>
  <section class="offline-wrap page-container arrive">
    <div class="airmail-card offline-card">
      <div class="offline-icon">
        <BrandIcon name="server" :size="28" />
      </div>
      <span class="pill pill-danger">管理服务离线或不可达</span>
      <h1 class="offline-title">暂时无法连接到 NapSakuraneko 管理服务</h1>
      <p class="offline-desc">
        {{ props.message || '未能与同源 /api/v1/auth/state 接口完成握手。为避免误入首次初始化向导，页面已暂停加载。' }}
      </p>
      <div v-if="props.code" class="offline-meta">
        <span>诊断代码：</span>
        <code class="mono">{{ props.code }}</code>
      </div>

      <div class="offline-checklist">
        <div class="check-item">1. 确认 Linux 容器已启动且 6960 端口映射或反向代理已放行。</div>
        <div class="check-item">2. 本地 Vite 开发时请确认后端监听 <code class="mono">127.0.0.1:6960</code> 且不要混用 <code class="mono">localhost</code> 与 <code class="mono">127.0.0.1</code>。</div>
        <div class="check-item">3. 若通过反向代理访问，请核对 <code class="mono">Host</code>、<code class="mono">X-Forwarded-Proto</code> 与 <code class="mono">webui.publicUrl</code> 一致。</div>
      </div>

      <div v-if="props.healthLive !== null" class="banner" :class="props.healthLive ? 'banner-ok' : 'banner-danger'">
        <BrandIcon :name="props.healthLive ? 'check' : 'alert'" :size="18" />
        <div>
          <div class="banner-title">
            {{ props.healthLive ? '/healthz 存活探测返回 live=true' : '/healthz 存活探测未响应' }}
          </div>
          <div>
            {{
              props.healthLive
                ? '进程正在运行，请检查反向代理来源校验 (Origin / publicUrl) 或稍后重试会话查询。'
                : '未能读取到进程存活响应，请通过 docker logs 检查容器是否正在启动或已退出。'
            }}
          </div>
        </div>
      </div>

      <div class="offline-actions">
        <button type="button" class="btn btn-primary" @click="emit('retry')">
          <BrandIcon name="refresh" :size="16" />
          <span>重试连接管理服务</span>
        </button>
        <button type="button" class="btn btn-ghost" :disabled="probing" @click="onProbe">
          <BrandIcon name="pulse" :size="16" />
          <span>探测 /healthz</span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.offline-wrap {
  min-height: calc(100vh - 140px);
  display: grid;
  place-items: center;
  padding: 32px 0;
}

.offline-card {
  width: min(620px, 100%);
  padding: 36px 34px 32px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
}

.offline-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  border-radius: 18px;
  color: var(--danger);
  background: var(--danger-soft);
  border: 1px solid color-mix(in srgb, var(--danger) 28%, transparent);
}

.offline-title {
  font-size: 1.48rem;
  font-weight: 850;
  color: var(--ink);
  line-height: 1.3;
}

.offline-desc {
  font-size: 0.94rem;
  color: var(--copy);
}

.offline-meta {
  font-size: 0.82rem;
  color: var(--muted);
}

.offline-meta code {
  padding: 2px 8px;
  border-radius: 7px;
  background: var(--sky);
  color: var(--blue);
}

.offline-checklist {
  width: 100%;
  padding: 14px 16px;
  border-radius: 15px;
  background: color-mix(in srgb, var(--paper) 80%, var(--panel));
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 0.85rem;
  color: var(--copy);
}

.offline-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 6px;
}
</style>
