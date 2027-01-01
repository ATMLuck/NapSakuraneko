<script setup lang="ts">
import { computed } from 'vue'
import BrandIcon from './BrandIcon.vue'
import type { Status } from '../api/types'

const props = defineProps<{
  status: Status | null
}>()

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function formatUnixSeconds(sec: number): string {
  if (!sec || sec <= 0) return '暂无记录'
  const date = new Date(sec * 1000)
  return date.toLocaleString('zh-CN', { hour12: false })
}

function formatAgeMs(age: number): string {
  if (age < 0) return '未知'
  if (age < 1000) return `${age} ms`
  return `${(age / 1000).toFixed(1)} s`
}

const identityLabel = computed(() => {
  const id = props.status?.identity
  if (id === 'matched') return '已匹配 (matched)'
  if (id === 'unbound') return '未绑定 (unbound)'
  if (id === 'unverified') return '待核对 (unverified)'
  if (id === 'mismatch') return '冲突阻断 (mismatch)'
  return '-'
})

const wsLabel = computed(() => {
  const ws = props.status?.wsState
  if (ws === 'connected') return '已连通'
  if (ws === 'connecting') return '建连中'
  if (ws === 'backoff') return '退避重连'
  if (ws === 'auth_failed') return '鉴权拒绝'
  if (ws === 'waiting_qq') return '等待 QQ'
  if (ws === 'waiting_token') return '等待令牌'
  return '-'
})

const accessFlags = computed(() => {
  const a = props.status?.access
  if (!a) return []
  return [
    { key: 'validation', label: '验证模式', on: a.validation },
    { key: 'loginOnly', label: '仅登录模式', on: a.loginOnly },
    { key: 'features', label: '功能联调', on: a.features },
    { key: 'mentionOnly', label: '仅提及联调', on: a.mentionOnly },
    { key: 'images', label: '图片联调', on: a.images },
  ].filter((item) => item.on)
})

const heartbeatRate = computed(() => {
  const s = props.status
  if (!s || s.heartbeatsQueued === 0) return 0
  return Math.min(100, Math.round((s.heartbeatsWritten / s.heartbeatsQueued) * 100))
})
</script>

<template>
  <section v-if="status" class="status-section arrive arrive-delay-2">
    <div class="section-heading">
      <div class="section-heading-main">
        <h2 class="section-title">运行状态仪表盘</h2>
        <span class="section-sub">LIVE RUNTIME SNAPSHOT</span>
      </div>
      <span class="pill pill-muted mono">mode: {{ status.mode }}</span>
    </div>

    <!-- 四色微光核心指标卡（复刻参考站 4 色卡系） -->
    <div class="quad-grid">
      <article class="tinted-card metric-card" style="--card-accent: var(--accent-sky)">
        <div class="card-top">
          <span class="card-icon"><BrandIcon name="server" :size="18" /></span>
          <span class="pill" :class="status.live && status.storageHealthy ? 'pill-ok' : 'pill-danger'">
            {{ status.live ? '进程存活' : '正在停止' }}
          </span>
        </div>
        <h3>核心与存储</h3>
        <div class="metric-kv">
          <div>
            <span>桥接握手</span>
            <strong :class="status.bridge ? 'ok-val' : 'warn-val'">
              {{ status.bridge ? `已连 #${status.bridgeGeneration}` : '未连接' }}
            </strong>
          </div>
          <div>
            <span>SQLite 存储</span>
            <strong :class="status.storageHealthy ? 'ok-val' : 'danger-val'">
              {{ status.storageHealthy ? '健康' : '异常' }}
            </strong>
          </div>
          <div>
            <span>上次上报</span>
            <strong class="mono">{{ formatAgeMs(status.lastReportAgeMs) }}</strong>
          </div>
        </div>
      </article>

      <article class="tinted-card metric-card" style="--card-accent: var(--accent-amber)">
        <div class="card-top">
          <span class="card-icon"><BrandIcon name="cat" :size="18" /></span>
          <span
            class="pill"
            :class="
              status.online && status.identity === 'matched'
                ? 'pill-ok'
                : status.identity === 'mismatch'
                  ? 'pill-danger'
                  : 'pill-warn'
            "
          >
            {{ status.online ? 'QQ 在线' : status.state }}
          </span>
        </div>
        <h3>QQ 身份与会话</h3>
        <div class="metric-kv">
          <div>
            <span>绑定 UIN</span>
            <strong class="mono">{{ status.boundUin || '未绑定' }}</strong>
          </div>
          <div>
            <span>身份校验</span>
            <strong>{{ identityLabel }}</strong>
          </div>
          <div>
            <span>代次 / 断连</span>
            <strong class="mono">E{{ status.qqEpoch }} · 断{{ status.qqDisconnects }}/复{{ status.qqRecoveries }}</strong>
          </div>
        </div>
      </article>

      <article class="tinted-card metric-card" style="--card-accent: var(--accent-purple)">
        <div class="card-top">
          <span class="card-icon"><BrandIcon name="link" :size="18" /></span>
          <span
            class="pill"
            :class="
              status.wsState === 'connected'
                ? 'pill-ok'
                : status.wsState === 'auth_failed'
                  ? 'pill-danger'
                  : 'pill-warn'
            "
          >
            {{ wsLabel }}
          </span>
        </div>
        <h3>OneBot 反向 WS</h3>
        <div class="metric-kv">
          <div>
            <span>连接代次</span>
            <strong class="mono">#{{ status.wsGeneration }} · 失败 {{ status.wsFailures }}</strong>
          </div>
          <div>
            <span>心跳写入</span>
            <strong class="mono">{{ status.heartbeatsWritten }} / {{ status.heartbeatsQueued }}</strong>
          </div>
          <div>
            <span>最近心跳</span>
            <strong class="mono small-ts">{{ formatUnixSeconds(status.lastHeartbeatAt) }}</strong>
          </div>
        </div>
        <div class="meter-track" :title="`心跳写入完成率 ${heartbeatRate}%`">
          <div class="meter-fill" :style="{ width: heartbeatRate + '%', '--meter-color': 'var(--accent-purple)' }" />
        </div>
      </article>

      <article class="tinted-card metric-card" style="--card-accent: var(--accent-sakura)">
        <div class="card-top">
          <span class="card-icon"><BrandIcon name="pulse" :size="18" /></span>
          <span class="pill" :class="status.ready ? 'pill-ok' : 'pill-muted'">
            {{ status.ready ? '业务就绪' : '未就绪' }}
          </span>
        </div>
        <h3>收发就绪与网络</h3>
        <div class="metric-kv">
          <div>
            <span>就绪原因</span>
            <strong class="mono">{{ status.reason }}</strong>
          </div>
          <div>
            <span>原生 MSF</span>
            <strong class="mono">{{ status.msfState === 1 ? '在线 (1)' : status.msfState }}</strong>
          </div>
          <div>
            <span>QQ 客户端</span>
            <strong class="mono">{{ status.clientVersion || '未知' }}</strong>
          </div>
        </div>
      </article>
    </div>

    <!-- 第二排：访问范围策略 + 队列与消息收发统计 -->
    <div class="detail-grid">
      <article class="surface-card detail-card">
        <div class="detail-card-head">
          <h3>会话访问范围策略</h3>
          <span class="pill pill-muted">默认白名单隔离</span>
        </div>
        <div class="scope-row">
          <div class="scope-box">
            <span class="scope-label">私聊范围</span>
            <strong class="scope-value">
              {{ status.access.allowAllPrivate ? '已显式全量开放' : `白名单 ${status.access.privateCount} 个` }}
            </strong>
            <span class="pill" :class="status.access.allowAllPrivate ? 'pill-warn' : 'pill-ok'">
              {{ status.access.allowAllPrivate ? 'allowAllPrivate=true' : '仅白名单' }}
            </span>
          </div>
          <div class="scope-box">
            <span class="scope-label">群聊范围</span>
            <strong class="scope-value">
              {{ status.access.allowAllGroups ? '已显式全量开放' : `白名单 ${status.access.groupCount} 个` }}
            </strong>
            <span class="pill" :class="status.access.allowAllGroups ? 'pill-warn' : 'pill-ok'">
              {{ status.access.allowAllGroups ? 'allowAllGroups=true' : '仅白名单' }}
            </span>
          </div>
        </div>

        <div class="flags-wrap">
          <span class="flags-label">联调标志：</span>
          <template v-if="accessFlags.length > 0">
            <span v-for="flag in accessFlags" :key="flag.key" class="pill pill-warn">
              {{ flag.label }} ({{ flag.key }})
            </span>
          </template>
          <span v-else class="flags-none">标准运行模式（无定向联调覆盖）</span>
        </div>
      </article>

      <article class="surface-card detail-card">
        <div class="detail-card-head">
          <h3>队列水位与消息收发统计</h3>
          <span class="pill pill-muted">按进程累计</span>
        </div>
        <div class="stats-grid">
          <div class="stat-tile">
            <span>排队上报</span>
            <strong class="mono">{{ status.messages.reported }}</strong>
          </div>
          <div class="stat-tile">
            <span>确认发件</span>
            <strong class="mono ok-val">{{ status.messages.confirmed }}</strong>
          </div>
          <div class="stat-tile" :class="{ 'is-warn': status.messages.unknown > 0 }">
            <span>结果未知</span>
            <strong class="mono">{{ status.messages.unknown }}</strong>
          </div>
          <div class="stat-tile">
            <span>重复 / 拒绝</span>
            <strong class="mono">{{ status.messages.duplicates }} / {{ status.messages.rejected }}</strong>
          </div>
          <div class="stat-tile">
            <span>核心队列</span>
            <strong class="mono">{{ status.work.items }} 项 · {{ formatBytes(status.work.bytes) }}</strong>
          </div>
          <div class="stat-tile">
            <span>WS 待写 / 丢弃</span>
            <strong class="mono">
              {{ status.work.wsItems }} ({{ formatBytes(status.work.wsBytes) }}) · 丢 {{ status.work.droppedEvents }}
            </strong>
          </div>
        </div>
        <p v-if="status.messages.unknown > 0" class="unknown-tip">
          存在 {{ status.messages.unknown }} 条发件结果未知，已交付客户端但未获可靠回执，请人工核对，切勿自动补发。
        </p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.status-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.quad-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}

.metric-card {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.card-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--card-accent) 16%, var(--panel));
  color: var(--card-accent);
}

.metric-card h3 {
  font-size: 1.02rem;
  font-weight: 850;
  color: var(--ink);
}

.metric-kv {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 0.84rem;
}

.metric-kv > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.metric-kv span {
  color: var(--muted);
  flex-shrink: 0;
}

.metric-kv strong {
  color: var(--ink);
  font-weight: 750;
  text-align: right;
  word-break: break-all;
}

.small-ts {
  font-size: 0.76rem;
}

.ok-val {
  color: var(--ok) !important;
}

.warn-val {
  color: var(--warn) !important;
}

.danger-val {
  color: var(--danger) !important;
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.detail-card {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.detail-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.detail-card-head h3 {
  font-size: 1rem;
  font-weight: 850;
  color: var(--ink);
}

.scope-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.scope-box {
  padding: 14px;
  border-radius: 15px;
  background: color-mix(in srgb, var(--paper) 78%, var(--panel));
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.scope-label {
  font-size: 0.78rem;
  color: var(--muted);
  font-weight: 700;
}

.scope-value {
  font-size: 0.96rem;
  font-weight: 850;
  color: var(--ink);
}

.flags-wrap {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 0.82rem;
}

.flags-label {
  color: var(--muted);
  font-weight: 700;
}

.flags-none {
  color: var(--copy);
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.stat-tile {
  padding: 11px 13px;
  border-radius: 13px;
  background: color-mix(in srgb, var(--paper) 78%, var(--panel));
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.stat-tile.is-warn {
  background: var(--warn-soft);
  border-color: color-mix(in srgb, var(--warn) 36%, transparent);
}

.stat-tile span {
  font-size: 0.76rem;
  color: var(--muted);
}

.stat-tile strong {
  font-size: 0.9rem;
  font-weight: 800;
  color: var(--ink);
}

.unknown-tip {
  font-size: 0.82rem;
  color: var(--warn);
  font-weight: 700;
}

@media (max-width: 1120px) {
  .quad-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 780px) {
  .detail-grid,
  .scope-row,
  .quad-grid {
    grid-template-columns: 1fr;
  }
}
</style>
