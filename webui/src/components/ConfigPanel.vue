<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { api } from '../api/client'
import { isApiRequestError, presentError } from '../api/errors'
import { configProblem, generateOneBotToken, targetList } from '../api/settings'
import type { ClientSettings, ConfigView } from '../api/types'
import { useAuthSession } from '../composables/useAuthSession'
import { useRateLimit } from '../composables/useRateLimit'
import BrandIcon from './BrandIcon.vue'

const props = defineProps<{ boundUin?: string }>()
const { session, handleUnauthorized, syncSessionAfterCsrfError } = useAuthSession()
const { cooldownSeconds, isRateLimited, triggerRateLimitCooldown } = useRateLimit()
const current = ref<ConfigView>()
const draft = ref<ClientSettings>()
const users = ref('')
const groups = ref('')
const password = ref('')
const token = ref('')
const revealToken = ref(false)
const tokenNotice = ref('')
const busy = ref(false)
const resetting = ref(false)
const error = ref('')
const notice = ref('')
const controller = new AbortController()
const connectionFields = [
  ['heartInterval', '心跳间隔'], ['reconnectInterval', '重连间隔'], ['reconnectMaxInterval', '最大重连间隔'],
] as const
const limitFields = [
  ['queryTimeoutMs', '查询超时（毫秒）', 10, 300000],
  ['sendTimeoutMs', '发送超时（毫秒）', 10, 300000],
  ['imageTimeoutMs', '图片超时（毫秒）', 10, 300000],
  ['maxImageBytes', '单图上限（字节）', 1, 67108864],
  ['maxFrameBytes', '单帧上限（字节）', 1024, 67108864],
  ['queueBytes', '队列容量（字节）', 2048, 268435456],
  ['queueItems', '队列条数', 4, 4096],
] as const
const full = computed(() => draft.value?.access.allowAllPrivate || draft.value?.access.allowAllGroups)

function clearSecrets() {
  token.value = ''
  revealToken.value = false
  tokenNotice.value = ''
  password.value = ''
}

function generateToken() {
  try {
    token.value = generateOneBotToken()
    revealToken.value = false
    tokenNotice.value = '已生成随机令牌。请在保存前复制，保存后不会再次显示。'
  } catch {
    tokenNotice.value = '浏览器无法生成安全随机数，请手动填写令牌。'
  }
}

async function copyToken() {
  const value = token.value
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
    if (value === token.value) tokenNotice.value = '已复制，请在 OneBot 对端手动填写相同令牌。'
  } catch {
    if (value === token.value) tokenNotice.value = '无法访问剪贴板，请点击眼睛图标后手动复制。'
  }
}

function populate(data: ConfigView) {
  current.value = data
  draft.value = data.editable ? structuredClone(data.settings) : undefined
  users.value = draft.value?.access.privateUins.join('\n') ?? ''
  groups.value = draft.value?.access.groupUins.join('\n') ?? ''
  resetting.value = false
  clearSecrets()
}

async function report(e: unknown) {
  if (controller.signal.aborted) return
  if (isApiRequestError(e)) {
    if (e.code === 'unauthorized') return handleUnauthorized()
    if (e.code === 'csrf') await syncSessionAfterCsrfError()
    if (e.code === 'rate_limited') triggerRateLimitCooldown(e.retryAfter)
  }
  const info = presentError(e)
  error.value = info.title + ' · ' + info.detail
}

async function load() {
  if (busy.value) return
  busy.value = true
  error.value = notice.value = ''
  clearSecrets()
  try {
    populate(await api.getConfig(controller.signal))
  } catch (e) {
    await report(e)
  } finally {
    busy.value = false
  }
}

async function save() {
  const cfg = current.value
  const s = draft.value
  if (!cfg?.editable || !s || busy.value || isRateLimited.value) return
  error.value = notice.value = ''
  if (!resetting.value) {
    s.access.privateUins = s.access.allowAllPrivate ? [] : targetList(users.value)
    s.access.groupUins = s.access.allowAllGroups ? [] : targetList(groups.value)
    error.value = configProblem(s, cfg.settings.connection.url, token.value, props.boundUin)
    if (error.value) return
  }
  const body = { revision: cfg.revision, settings: resetting.value ? null : s,
    token: resetting.value ? '' : token.value, password: password.value }
  if (new TextEncoder().encode(JSON.stringify(body)).length > 8192) {
    error.value = '请求超过 8 KiB，请缩短名单或使用文件部署。'
    return
  }
  busy.value = true
  clearSecrets()
  try {
    const result = await api.saveConfig(body, session.value.csrfToken)
    if (controller.signal.aborted) return
    populate(result)
    notice.value = result.restartRequired ? '已保存，等待重启。' : '已保存，与运行配置一致。'
  } catch (e) {
    await report(e)
  } finally {
    busy.value = false
  }
}

onMounted(load)
onUnmounted(() => { controller.abort(); clearSecrets() })
</script>

<template>
  <section class="surface-card settings">
    <div class="row">
      <h2 class="section-title">运行配置</h2>
      <button class="btn btn-ghost btn-sm" type="button" :disabled="busy" @click="load">
        <BrandIcon name="refresh" :size="15" />重新读取
      </button>
    </div>
    <p v-if="!current && busy">正在读取配置…</p>
    <p v-else-if="current && !current.editable" class="banner banner-info">
      当前使用外部文件或受限联调配置。独立部署默认支持 WebUI 编辑，外部文件部署可由运维开启托管模式。
    </p>
    <form v-if="current?.editable && draft" @submit.prevent="save">
      <p v-if="boundUin && current.settings.access.privateUins.includes(boundUin)" class="banner banner-warn" role="status">
        已保存的私聊名单包含当前绑定账号。此账号不会获得会话权限，请移除后重新保存。
      </p>
      <p v-else-if="current.restartRequired" class="banner banner-warn" role="status">
        已保存的配置尚未生效。确认没有进行中的收发后，在「运行日志」点击「重启」。重启前仍使用原有权限，重启后请重新登录并核对总览。
      </p>
      <fieldset :disabled="busy || resetting">
        <div class="columns">
          <div class="block">
            <h3><BrandIcon name="shield" :size="18" /> 会话权限</h3>
            <p>每行一个号码，也可用逗号分隔。留空关闭这一类会话。</p>
            <label class="row field-label" for="config-users">私聊 QQ 号
              <span class="field-meta">{{ draft.access.allowAllPrivate ? '全部开放' : targetList(users).length + ' 个' }}</span>
            </label>
            <textarea id="config-users" v-model="users" class="text-input mono" rows="3"
              :disabled="draft.access.allowAllPrivate" placeholder="尚未开放私聊" spellcheck="false" />
            <label class="check"><input v-model="draft.access.allowAllPrivate" type="checkbox" />开放全部私聊</label>
            <label class="row field-label" for="config-groups">群号
              <span class="field-meta">{{ draft.access.allowAllGroups ? '全部开放' : targetList(groups).length + ' 个' }}</span>
            </label>
            <textarea id="config-groups" v-model="groups" class="text-input mono" rows="3"
              :disabled="draft.access.allowAllGroups" placeholder="尚未开放群聊" spellcheck="false" />
            <label class="check"><input v-model="draft.access.allowAllGroups" type="checkbox" />开放全部群聊</label>
            <p v-if="full" class="banner banner-warn">开启全量会清空对应名单。该类消息将存入本地，并允许 OneBot 对端收发。</p>
          </div>
          <div class="block">
            <h3><BrandIcon name="link" :size="18" /> OneBot 连接</h3>
            <p>独立运行时可暂不连接。接入 AstrBot 等应用时，请手动配置两端。跨主机请使用 WSS。</p>
            <label class="field-group"><span class="field-label">反向 WebSocket 地址</span>
              <input id="config-url" v-model.trim="draft.connection.url" class="text-input mono" required spellcheck="false" />
            </label>
            <div class="row">
              <label for="config-token" class="field-label">OneBot 令牌</label>
              <span class="field-meta">{{ current.tokenConfigured ? '已配置 · 留空保留' : '未配置 · 暂不连接' }}</span>
            </div>
            <div class="token-row">
              <div class="input-wrap">
                <input id="config-token" v-model="token" :type="revealToken ? 'text' : 'password'"
                  autocomplete="off" class="text-input has-toggle mono" maxlength="4096"
                  spellcheck="false" autocapitalize="off" @input="tokenNotice = ''" />
                <button v-if="token" type="button" class="input-toggle" :aria-label="revealToken ? '隐藏令牌' : '显示令牌'"
                  @click="revealToken = !revealToken">
                  <BrandIcon :name="revealToken ? 'eye-off' : 'eye'" :size="17" />
                </button>
              </div>
              <button type="button" class="btn btn-soft btn-sm" @click="generateToken">生成随机令牌</button>
            </div>
            <div v-if="token || tokenNotice" class="row">
              <button v-if="token" type="button" class="btn btn-ghost btn-sm" @click="copyToken">复制令牌</button>
              <span role="status" class="token-tip">{{ tokenNotice }}</span>
            </div>
            <p>未设置令牌时反向 WS 保持等待。更换地址需填写新令牌。</p>
            <div class="fields">
              <label v-for="[key, name] in connectionFields" :key="key" class="field-group">
                <span class="field-label">{{ name }}（毫秒）</span>
                <input v-model.number="draft.connection[key]" type="number" required min="10" max="3600000" class="text-input" />
              </label>
            </div>
          </div>
        </div>
        <details @invalid.capture="($event.currentTarget as HTMLDetailsElement).open = true">
          <summary>存储、资源限制与二维码日志</summary>
          <div class="fields">
            <label class="field-group"><span class="field-label">快照保留（天）</span>
              <input v-model.number="draft.storage.snapshotRetentionDays" type="number" min="1" max="36500" required class="text-input" />
            </label>
            <label class="field-group"><span class="field-label">映射保留（天）</span>
              <input v-model.number="draft.storage.mappingRetentionDays" type="number" min="1" max="36500" required class="text-input" />
            </label>
            <label v-for="[key, name, min, max] in limitFields" :key="key" class="field-group">
              <span class="field-label">{{ name }}</span>
              <input v-model.number="draft.limits[key]" type="number" :min="min" :max="max" required class="text-input" />
            </label>
          </div>
          <label class="check"><input v-model="draft.logQrCode" type="checkbox" />在容器日志显示 QQ 登录二维码</label>
          <p>仅允许可信运维人员读取日志。关闭后仍可在总览中扫码。</p>
        </details>
      </fieldset>
      <p v-if="resetting" class="banner banner-warn">确认恢复部署时的初始配置？独立部署将清除自定义令牌，重启后暂停反向 WS。保留管理员和 QQ 绑定。</p>
      <p v-if="isRateLimited" class="banner banner-warn">
        凭据核验处于服务端限流冷却期，请在 <strong>{{ cooldownSeconds }} 秒</strong>后再试。
      </p>
      <div class="row actions">
        <label class="field-group"><span class="field-label">管理员密码</span>
          <input id="config-password" v-model="password" type="password" required autocomplete="current-password"
            class="text-input" placeholder="仅用于本次确认" :disabled="busy" />
        </label>
        <button class="btn btn-ghost" type="button" :disabled="busy" @click="resetting = !resetting; clearSecrets()">
          {{ resetting ? '取消恢复' : '恢复默认' }}
        </button>
        <button class="btn btn-primary" type="submit" :disabled="busy || isRateLimited">
          {{ busy ? '处理中…' : isRateLimited ? `冷却中 (${cooldownSeconds}s)` : resetting ? '确认恢复默认' : '保存配置' }}
        </button>
      </div>
      <p>保存后重启 NapSakuraneko 生效。重新读取会丢弃未保存的编辑。</p>
    </form>
    <p v-if="error" class="banner banner-danger" role="alert">{{ error }}</p>
    <p v-if="notice" class="banner banner-info" role="status">{{ notice }}</p>
  </section>
</template>

<style scoped>
.settings, form, fieldset, .block { display: grid; gap: 16px; min-width: 0; }
.settings { padding: clamp(16px, 3vw, 28px); }
fieldset { padding: 0; border: 0; margin: 0; }
fieldset:disabled { opacity: .65; }
.row, h3, .check { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.row { justify-content: space-between; }
.token-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.token-tip { flex: 1 1 180px; color: var(--blue); font-size: .82rem; }
h3 { color: var(--ink); font-size: 1rem; }
p, .check { font-size: .86rem; color: var(--copy); line-height: 1.6; }
.check, summary { cursor: pointer; }
.check input { width: 16px; height: 16px; accent-color: var(--blue); }
.columns, .fields { display: grid; gap: 16px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.block, details { padding: 18px; border: 1px solid var(--line); border-radius: 18px; background: var(--paper); }
.block { gap: 10px; align-content: start; }
textarea { resize: vertical; }
textarea:disabled { opacity: .55; }
summary { font-weight: 750; color: var(--ink); }
details .fields { margin: 18px 0; grid-template-columns: repeat(auto-fit, minmax(min(100%, 195px), 1fr)); }
.actions { align-items: flex-end; justify-content: flex-end; }
.actions label { flex: 1 1 240px; max-width: 370px; margin-right: auto; }
@media (max-width: 800px) {
  .columns { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 540px) {
  .actions label { max-width: none; flex-basis: 100%; }
  .fields { grid-template-columns: minmax(0, 1fr); }
}
</style>
