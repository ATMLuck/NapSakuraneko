<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { api } from '../api/client'
import type { ServiceAction } from '../api/types'
import { applyAuthState, refreshAuthState } from '../composables/useAuthSession'
import BrandIcon from './BrandIcon.vue'

const props = defineProps<{ action: ServiceAction }>()
const checking = ref(props.action === 'restart')
const controller = new AbortController()
let timer: number
let deadline: number

async function probe() {
  try {
    const state = await api.getAuthState(controller.signal)
    if (!controller.signal.aborted && !state.authenticated && state.initialized) {
      applyAuthState(state, '服务已重启，请重新登录并核对 QQ 状态。')
      return
    }
  } catch {
    // Only probe the session endpoint. Never repeat a service action.
  }
  if (!controller.signal.aborted) timer = window.setTimeout(probe, 1500)
}

onMounted(() => {
  if (!checking.value) return
  timer = window.setTimeout(probe, 1200)
  deadline = window.setTimeout(() => {
    controller.abort()
    clearTimeout(timer)
    checking.value = false
  }, 45000)
})
onUnmounted(() => {
  controller.abort()
  clearTimeout(timer)
  clearTimeout(deadline)
})
</script>

<template>
  <section class="surface-card transition-card" role="status">
    <BrandIcon :name="action === 'restart' ? 'refresh' : 'power'" :class="{ spin: checking }" :size="32" />
    <h1>{{ action === 'restart' ? '已接受重启请求' : '已接受关机请求' }}</h1>
    <p v-if="action === 'shutdown'">
      NapSakuraneko 将停止，数据卷保留。需要再次使用时，请在仓库目录执行
      <code>docker compose -f deploy/compose.quick.yaml start napsakuraneko</code>（升级后配合
      <code>deployment.env</code>，或直接执行 <code>docker start napsakuraneko</code>）后重新连接。
    </p>
    <p v-else-if="checking">正在等待管理服务恢复，随后会自动返回登录页。</p>
    <p v-else>暂未确认管理服务恢复。请检查客户端容器的状态和日志。</p>
    <button v-if="!checking" type="button" class="btn btn-primary" @click="refreshAuthState()">重新连接</button>
  </section>
</template>

<style scoped>
.transition-card {
  width: min(480px, 92%);
  margin: 12vh auto;
  padding: 32px;
  display: grid;
  gap: 18px;
  justify-items: center;
  color: var(--blue);
  text-align: center;
}
h1 { font-size: 1.35rem; color: var(--ink); }
p { color: var(--copy); line-height: 1.8; }
code { overflow-wrap: anywhere; }
</style>
