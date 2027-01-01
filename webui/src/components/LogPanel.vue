<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { api } from '../api/client'
import { isApiRequestError, isUnconfirmed, presentError } from '../api/errors'
import type { RuntimeLogs, ServiceAction } from '../api/types'
import { beginServiceTransition, useAuthSession } from '../composables/useAuthSession'
import { useRateLimit } from '../composables/useRateLimit'
import BrandIcon from './BrandIcon.vue'

const { session, handleUnauthorized, syncSessionAfterCsrfError } = useAuthSession()
const { cooldownSeconds, isRateLimited, triggerRateLimitCooldown } = useRateLimit()
const logs = shallowRef<RuntimeLogs>()
const filter = ref<'all' | 'chat' | 'alert'>('all')
const showText = ref(true)
const error = ref('')
const loading = ref(false)
const dialog = ref<HTMLDialogElement>()
const action = ref<ServiceAction>('restart')
const password = ref('')
const submitting = ref(false)
const problem = ref('')
const restart = computed(() => action.value === 'restart')
const labels = { info: '信息', warn: '警告', error: '错误' }
const filters = [
  ['all', '全部'], ['chat', '收发消息'], ['alert', '警告与错误'],
] as const
const rows = computed(() => (logs.value?.entries ?? []).filter(e =>
  filter.value === 'all' || (filter.value === 'chat' ? !!e.chat : e.level !== 'info')
).reverse())
const date = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
})

let timer: number
let request: AbortController | undefined
function pause() {
  clearTimeout(timer)
  request?.abort()
  loading.value = false
  logs.value = undefined
}

async function refresh() {
  if (loading.value || document.hidden || submitting.value) return
  clearTimeout(timer)
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const result = await api.getLogs(controller.signal)
    if (controller.signal.aborted) return
    logs.value = result
    error.value = ''
  } catch (e) {
    if (controller.signal.aborted) return
    logs.value = undefined
    if (isApiRequestError(e) && e.code === 'unauthorized') return handleUnauthorized()
    error.value = presentError(e).title
  } finally {
    if (!controller.signal.aborted) {
      loading.value = false
      timer = window.setTimeout(refresh, 3000)
    }
  }
}

function visibility() {
  if (document.hidden) {
    pause()
    password.value = ''
  } else void refresh()
}

function confirm(next: ServiceAction) {
  password.value = problem.value = ''
  action.value = next
  dialog.value?.showModal()
}

async function submit() {
  if (!password.value || submitting.value || isRateLimited.value || !logs.value?.controlEnabled) return
  submitting.value = true
  problem.value = ''
  const next = action.value
  const result = api.service(next, password.value, session.value.csrfToken)
  password.value = ''
  pause()
  try {
    await result
    dialog.value?.close()
    beginServiceTransition(next)
  } catch (e) {
    submitting.value = false
    if (!dialog.value) return
    if (isApiRequestError(e)) {
      if (e.code === 'unauthorized') return handleUnauthorized()
      if (e.code === 'csrf') await syncSessionAfterCsrfError()
      if (e.code === 'rate_limited') triggerRateLimitCooldown(e.retryAfter)
      if (isUnconfirmed(e)) {
        problem.value = '请求结果未知，请先核对容器状态，避免重复提交。'
      }
    }
    if (!problem.value) problem.value = presentError(e).detail
    void refresh()
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', visibility)
  void refresh()
})
onUnmounted(() => {
  document.removeEventListener('visibilitychange', visibility)
  pause()
  password.value = ''
})
</script>

<template>
  <section class="surface-card log-panel">
    <div class="row">
      <div>
        <h2 class="section-title">运行日志</h2>
        <p class="section-sub">本次启动最近 200 条 · 每 3 秒刷新 · 最新在前</p>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-soft btn-sm" :disabled="!logs?.controlEnabled" @click="confirm('restart')">
          <BrandIcon name="refresh" :size="16" />重启
        </button>
        <button type="button" class="btn btn-danger-ghost btn-sm" :disabled="!logs?.controlEnabled" @click="confirm('shutdown')">
          <BrandIcon name="power" :size="16" />关机
        </button>
      </div>
    </div>
    <p v-if="logs && !logs.controlEnabled" class="banner banner-info">当前实例禁用服务控制和消息预览。</p>
    <div class="row toolbar">
      <div class="actions" role="group" aria-label="日志筛选">
        <button v-for="[key, title] in filters" :key="key" type="button"
          class="btn btn-sm" :class="filter === key ? 'btn-primary' : 'btn-ghost'"
          :aria-pressed="filter === key" @click="filter = key">{{ title }}</button>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-ghost btn-sm" @click="showText = !showText">
          <BrandIcon :name="showText ? 'eye-off' : 'eye'" :size="16" />{{ showText ? '隐藏正文' : '显示正文' }}
        </button>
        <button type="button" class="btn-icon" aria-label="刷新日志" :disabled="loading" @click="refresh">
          <BrandIcon name="refresh" :class="{ spin: loading }" :size="16" />
        </button>
      </div>
    </div>
    <p v-if="error" class="banner banner-danger" role="alert">{{ error }}，稍后自动重试。</p>
    <p v-else-if="!rows.length" class="empty">{{ logs ? '暂无符合条件的日志' : '正在读取日志…' }}</p>
    <ol v-else class="entries" aria-label="运行事件">
      <li v-for="item in rows" :key="item.id">
        <time>{{ date.format(item.time) }}</time>
        <span class="level" :class="item.chat?.direction ?? item.level">
          {{ item.chat ? (item.chat.direction === 'sent' ? '发送' : '接收') : labels[item.level] }}
        </span>
        <strong>{{ item.chat ? (item.chat.channel === 'private' ? '私聊' : '群聊') : item.source }}</strong>
        <bdi dir="auto">{{ item.chat ? (showText ? item.chat.text : '[正文已隐藏]') : item.message }}</bdi>
      </li>
    </ol>
    <p class="hint">消息预览仅供管理员查看，最长保留 30 分钟。过长文本会截断，图片显示为 [图片]。容器日志不含聊天正文。</p>
    <dialog ref="dialog" aria-labelledby="control-title" @close="password = ''" @cancel="submitting && $event.preventDefault()">
      <form @submit.prevent="submit">
        <h2 id="control-title">{{ restart ? '重启' : '关闭' }} NapSakuraneko？</h2>
        <p>QQ 将断开，所有管理员需要重新登录。保留配置、绑定和数据卷，AstrBot 继续运行。</p>
        <p class="banner" :class="restart ? 'banner-info' : 'banner-warn'">
          {{ restart ? '重启后会加载已保存的配置，可能需要重新确认 QQ 登录。' :
            '关机后 WebUI 将不可用。需要恢复时，请在仓库目录执行 docker compose -f deploy/compose.quick.yaml start napsakuraneko（升级后配合 deployment.env，或直接执行 docker start napsakuraneko）。' }}
        </p>
        <p v-if="isRateLimited" class="banner banner-warn">
          凭据核验处于服务端限流冷却期，请在 <strong>{{ cooldownSeconds }} 秒</strong>后再试。
        </p>
        <label class="field-label" for="control-password">管理员密码</label>
        <input id="control-password" v-model="password" type="password" autofocus required
          class="text-input" autocomplete="current-password" :disabled="submitting" />
        <p v-if="problem || error" class="field-error" role="alert">{{ problem || error }}</p>
        <div class="actions">
          <button type="button" class="btn btn-ghost" :disabled="submitting" @click="dialog?.close()">取消</button>
          <button type="submit" class="btn" :class="restart ? 'btn-primary' : 'btn-danger'"
            :disabled="submitting || !password || isRateLimited || !logs?.controlEnabled">
            {{ submitting ? '提交中…' : isRateLimited ? `冷却中 (${cooldownSeconds}s)` : restart ? '确认重启' : '确认关机' }}
          </button>
        </div>
      </form>
    </dialog>
  </section>
</template>

<style scoped>
.log-panel { display: grid; gap: 18px; padding: 24px; grid-template-columns: minmax(0, 1fr); }
.row, .actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.row { justify-content: space-between; }
.toolbar { border-top: 1px solid var(--line); padding-top: 16px; }
.entries {
  padding: 0; margin: 0; list-style: none; max-height: 62vh; overflow: auto;
  border: 1px solid var(--line); background: var(--paper); border-radius: var(--radius-md);
}
li {
  display: grid; grid-template-columns: 132px 46px 62px minmax(0, 1fr);
  gap: 10px; align-items: baseline; padding: 11px 16px;
  font-size: .88rem; color: var(--copy); line-height: 1.6;
}
li + li { border-top: 1px solid var(--line); }
time { color: var(--muted); font: .8rem var(--font-mono); }
bdi { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ink); }
.level { font-size: .76rem; text-align: center; font-weight: 750; border-radius: 7px; color: var(--blue); background: var(--sky); }
.warn { color: var(--warn); background: var(--warn-soft); }
.error { color: var(--danger); background: var(--danger-soft); }
.received { color: var(--ok); background: var(--ok-soft); }
.sent { color: var(--accent-purple); background: color-mix(in srgb, var(--accent-purple) 12%, transparent); }
.empty, .hint { font-size: .84rem; color: var(--muted); }
.empty { padding-block: 32px; text-align: center; }
dialog {
  margin: auto; padding: 0; width: min(440px, 92vw); border: 1px solid var(--line);
  border-radius: var(--radius-lg); box-shadow: var(--shade-hover); background: var(--panel); color: var(--ink);
}
dialog::backdrop { background: rgb(8 25 54 / 52%); }
form { display: grid; gap: 12px; padding: 24px; font-size: .92rem; }
form h2 { font-size: 1.18rem; }
form p { color: var(--copy); line-height: 1.7; overflow-wrap: anywhere; }
form .actions { justify-content: flex-end; margin-top: 6px; }
@media (max-width: 720px) {
  .log-panel { padding: 16px; }
  li { grid-template-columns: 1fr 42px auto; padding: 10px 12px; gap: 6px; }
  bdi { grid-column: 1 / -1; }
  .actions { gap: 6px; }
  .btn-sm { padding-inline: 10px; }
}
</style>
