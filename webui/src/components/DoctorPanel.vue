<script setup lang="ts">
import { computed } from 'vue'
import BrandIcon from './BrandIcon.vue'
import UpgradeCommand from './UpgradeCommand.vue'
import { useUpdateCheck } from '../composables/useUpdateCheck'
import type { DirectoryCheck, Doctor, SendReceipts } from '../api/types'

const { result, pending, check, label, visible, command } = useUpdateCheck()
const receiptLabels: Record<SendReceipts['lastUnknown'], string> = {
  '': '无',
  native_pending: '原生调用未返回',
  native_error: '原生调用异常',
  echo_missing: '未见匹配回流',
  echo_pending: '未见发送完成',
  echo_mismatch: '回流内容不符',
  echo_invalid_time: '回流时间异常',
  unclassified: '未能分类',
}

const props = defineProps<{
  doctor: Doctor | null
  loading: boolean
  error: { title: string; detail: string; code: string } | null
  lastUpdatedAt: number | null
}>()

const emit = defineEmits<{
  refresh: []
}>()

const directoryEntries = computed(() => {
  const dirs = props.doctor?.directories
  if (!dirs) return []
  const list: { key: string; title: string; desc: string; check: DirectoryCheck }[] = [
    { key: 'runtime', title: '运行临时目录 (runtime)', desc: '存放套接字与临时媒体（tmpfs 0700）', check: dirs.runtime },
    { key: 'state', title: '状态存储目录 (state)', desc: '存放 SQLite 状态库与管理员哈希', check: dirs.state },
  ]
  if (dirs.profile) {
    list.push({
      key: 'profile',
      title: 'QQ 资料卷目录 (profile)',
      desc: 'Linux QQ 客户端独立持久化目录',
      check: dirs.profile,
    })
  }
  return list
})

const capabilityGroups = computed(() => {
  const caps = props.doctor?.capabilities ?? {}
  const missingSet = new Set(props.doctor?.missingCapabilities ?? [])
  const keys = Object.keys(caps).sort()
  return keys.map((name) => ({
    name,
    available: Boolean(caps[name]),
    isMissing: missingSet.has(name),
    isExcluded: name === 'session.info' || name === 'user.get',
  }))
})

const formattedTime = computed(() => {
  if (!props.lastUpdatedAt) return '尚未加载'
  return new Date(props.lastUpdatedAt).toLocaleTimeString('zh-CN', { hour12: false })
})
</script>

<template>
  <section class="doctor-wrap arrive">
    <div class="section-heading">
      <div class="section-heading-main">
        <h2 class="section-title">Doctor 脱敏诊断</h2>
        <span class="section-sub">SANITIZED DIAGNOSTICS</span>
      </div>
      <div class="doctor-head-actions">
        <span class="meta-time">最近采样：{{ formattedTime }}</span>
        <button type="button" class="btn btn-primary btn-sm" :disabled="loading" @click="emit('refresh')">
          <BrandIcon name="refresh" :size="15" :class="{ spin: loading }" />
          <span>{{ loading ? '诊断采集中…' : '刷新诊断' }}</span>
        </button>
      </div>
    </div>

    <div class="banner banner-info">
      <BrandIcon name="shield" :size="18" />
      <div>
        <div class="banner-title">脱敏边界说明</div>
        <div>
          Doctor 接口按需采样且严格脱敏，不包含绑定 QQ 号码、二维码图像或聊天内容；返回结果不会覆盖主控台的账号绑定和登录按钮状态。
        </div>
      </div>
    </div>

    <article class="surface-card block-card versions">
      <div class="block-head">
        <div class="block-title-row">
          <BrandIcon name="refresh" :size="18" :class="{ spin: pending }" />
          <h3>版本与更新</h3>
        </div>
        <button class="btn btn-soft btn-sm" :disabled="pending" @click="check(true)">检查更新</button>
      </div>
      <div class="version-info">
        <strong>{{ label }}</strong>
        <span>当前版本 {{ result?.currentVersion ?? doctor?.version ?? '—' }}</span>
        <span>最新版本 {{ result?.latestVersion ?? '—' }}</span>
        <span v-if="result">上次检查 {{ new Date(result.checkedAt).toLocaleString('zh-CN') }} · {{ result.cached ? '缓存' : '实时' }}</span>
        <button v-if="result?.release" class="btn btn-ghost btn-sm" @click="visible = true">查看更新内容</button>
      </div>
      <UpgradeCommand v-if="command" :key="command" />
    </article>

    <div v-if="error" class="banner banner-danger">
      <BrandIcon name="alert" :size="18" />
      <div>
        <div class="banner-title">
          {{ error.title }}
          <span class="banner-code">{{ error.code }}</span>
        </div>
        <div>{{ error.detail }}</div>
      </div>
    </div>

    <div v-if="loading && !doctor" class="surface-card loading-box">
      <BrandIcon name="refresh" :size="24" class="spin" />
      <p>正在拉取 Doctor 深度诊断快照…</p>
    </div>

    <template v-else-if="doctor">
      <!-- 顶部摘要条 -->
      <div class="summary-grid">
        <div class="tinted-card summary-tile" style="--card-accent: var(--accent-sky)">
          <span>核心版本</span>
          <strong class="mono">{{ doctor.version }}</strong>
        </div>
        <div class="tinted-card summary-tile" style="--card-accent: var(--accent-purple)">
          <span>QQ 客户端版本</span>
          <strong class="mono">{{ doctor.clientVersion || '未上报' }}</strong>
        </div>
        <div class="tinted-card summary-tile" style="--card-accent: var(--accent-mint)">
          <span>存储健康态</span>
          <strong :class="doctor.storageHealthy ? 'txt-ok' : 'txt-danger'">
            {{ doctor.storageHealthy ? '正常可写' : '存储异常' }}
          </strong>
        </div>
        <div class="tinted-card summary-tile" style="--card-accent: var(--accent-amber)">
          <span>当前能力缺口</span>
          <strong class="mono" :class="doctor.missingCapabilities.length > 0 ? 'txt-warn' : 'txt-ok'">
            {{ doctor.missingCapabilities.length }} 项
          </strong>
        </div>
      </div>

      <!-- 目录权限安全体检 -->
      <article class="surface-card block-card">
        <div class="block-head">
          <div class="block-title-row">
            <BrandIcon name="folder" :size="18" />
            <h3>目录所有权与权限体检</h3>
          </div>
          <span class="pill pill-muted">UID 隔离 · 0700 基线</span>
        </div>
        <div class="dir-grid">
          <div v-for="dir in directoryEntries" :key="dir.key" class="dir-card">
            <div class="dir-head">
              <strong>{{ dir.title }}</strong>
              <span
                class="pill"
                :class="dir.check.owned && dir.check.private && dir.check.accessible ? 'pill-ok' : 'pill-warn'"
              >
                {{ dir.check.owned && dir.check.private && dir.check.accessible ? '全部通过' : '需核查' }}
              </span>
            </div>
            <p class="dir-desc">{{ dir.desc }}</p>
            <div class="dir-checks">
              <span class="pill" :class="dir.check.owned ? 'pill-ok' : 'pill-danger'">
                归属进程用户 (owned): {{ dir.check.owned ? '是' : '否' }}
              </span>
              <span class="pill" :class="dir.check.private ? 'pill-ok' : 'pill-danger'">
                仅私有权限 (private): {{ dir.check.private ? '是' : '否' }}
              </span>
              <span class="pill" :class="dir.check.accessible ? 'pill-ok' : 'pill-danger'">
                可读写进入 (accessible): {{ dir.check.accessible ? '是' : '否' }}
              </span>
            </div>
          </div>
        </div>
      </article>

      <!-- 能力矩阵与缺口分析 -->
      <article class="surface-card block-card">
        <div class="block-head">
          <div class="block-title-row">
            <BrandIcon name="pulse" :size="18" />
            <h3>桥接能力矩阵 ({{ capabilityGroups.length }})</h3>
          </div>
          <span class="pill" :class="doctor.online ? 'pill-ok' : 'pill-muted'">
            {{ doctor.online ? '在线态完整检测' : '离线态仅校验 session.*' }}
          </span>
        </div>

        <p class="cap-note">
          离线期间业务消息能力会自动关闭，不应将离线态下的 <code class="mono">false</code> 视为故障；<code class="mono">session.info</code> 与 <code class="mono">user.get</code> 始终不计入能力缺口。
        </p>

        <div v-if="doctor.missingCapabilities.length > 0" class="missing-strip">
          <strong>检出缺口：</strong>
          <span v-for="item in doctor.missingCapabilities" :key="item" class="pill pill-warn mono">
            {{ item }}
          </span>
        </div>

        <div class="cap-grid">
          <div
            v-for="cap in capabilityGroups"
            :key="cap.name"
            class="cap-item"
            :class="{
              'is-ok': cap.available,
              'is-missing': !cap.available && cap.isMissing,
              'is-muted': !cap.available && !cap.isMissing,
            }"
          >
            <span class="cap-name mono">{{ cap.name }}</span>
            <span
              class="cap-badge"
              :title="cap.isExcluded ? '该项不计入缺口统计' : undefined"
            >
              {{ cap.available ? '可用' : cap.isMissing ? '缺口' : cap.isExcluded ? '可选' : '关闭' }}
            </span>
          </div>
        </div>
      </article>

      <div class="biz-grid">
        <article v-if="doctor.sendReceipts" class="surface-card biz-card">
          <h3>发送回执</h3>
          <div class="biz-kv">
            <div><span>非图片最长确认</span><strong class="mono">{{ doctor.sendReceipts.maxSendMs }} ms</strong></div>
            <div><span>回查确认</span><strong class="mono">{{ doctor.sendReceipts.readback }}</strong></div>
            <div><span>时间偏差确认</span><strong class="mono">{{ doctor.sendReceipts.clockSkew }}</strong></div>
            <div><span>最近一次未知</span><strong>{{ Object.hasOwn(receiptLabels, doctor.sendReceipts.lastUnknown)
              ? receiptLabels[doctor.sendReceipts.lastUnknown] : '未能分类' }}</strong></div>
          </div>
        </article>
        <article class="surface-card biz-card">
          <h3>撤回统计 (recalls)</h3>
          <div class="biz-kv">
            <div><span>确认撤回</span><strong class="mono">{{ doctor.recalls.confirmed }}</strong></div>
            <div><span>撤回失败</span><strong class="mono">{{ doctor.recalls.failed }}</strong></div>
            <div><span>回执未知</span><strong class="mono">{{ doctor.recalls.unknown }}</strong></div>
            <div><span>撤回通知</span><strong class="mono">{{ doctor.recalls.notices }}</strong></div>
          </div>
        </article>

        <article class="surface-card biz-card">
          <h3>引用与快照 (replies)</h3>
          <div class="biz-kv">
            <div><span>入站引用</span><strong class="mono">{{ doctor.incomingReplies }}</strong></div>
            <div><span>未解析引用</span><strong class="mono">{{ doctor.unresolvedReplies }}</strong></div>
            <div><span>快照命中</span><strong class="mono">{{ doctor.snapshotHits }}</strong></div>
            <div><span>成员查询 / 失败</span><strong class="mono">{{ doctor.memberQueries }} / {{ doctor.memberFailures }}</strong></div>
          </div>
        </article>

        <article class="surface-card biz-card">
          <h3>图片媒体统计 (images)</h3>
          <div class="biz-kv">
            <div><span>入站上报</span><strong class="mono">{{ doctor.images.reported }}</strong></div>
            <div><span>发送确认</span><strong class="mono">{{ doctor.images.confirmed }}</strong></div>
            <div><span>入站失败</span><strong class="mono">{{ doctor.images.failed }}</strong></div>
            <div><span>处理中</span><strong class="mono">{{ doctor.images.pending }}</strong></div>
          </div>
        </article>
      </div>
    </template>
  </section>
</template>

<style scoped>
.versions { display: grid; gap: 12px; min-width: 0; }
.version-info { display: flex; gap: 10px 18px; flex-wrap: wrap; align-items: center; color: var(--muted); font-size: .88rem; }
.version-info strong { color: var(--blue); }
.doctor-wrap {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.doctor-head-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.meta-time {
  font-size: 0.82rem;
  color: var(--muted);
}

.loading-box {
  min-height: 180px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--muted);
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

.summary-tile {
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.summary-tile span {
  font-size: 0.8rem;
  color: var(--muted);
  font-weight: 700;
}

.summary-tile strong {
  font-size: 1.18rem;
  font-weight: 850;
  color: var(--ink);
}

.txt-ok {
  color: var(--ok) !important;
}

.txt-warn {
  color: var(--warn) !important;
}

.txt-danger {
  color: var(--danger) !important;
}

.block-card {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.block-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--blue);
}

.block-title-row h3 {
  font-size: 1.04rem;
  font-weight: 850;
  color: var(--ink);
}

.dir-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
}

.dir-card {
  padding: 15px 16px;
  border-radius: 16px;
  background: color-mix(in srgb, var(--paper) 75%, var(--panel));
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dir-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dir-head strong {
  font-size: 0.92rem;
  color: var(--ink);
}

.dir-desc {
  font-size: 0.8rem;
  color: var(--muted);
}

.dir-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.cap-note {
  font-size: 0.84rem;
  color: var(--muted);
}

.missing-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 13px;
  background: var(--warn-soft);
  border: 1px solid color-mix(in srgb, var(--warn) 32%, transparent);
  font-size: 0.84rem;
  color: var(--ink);
}

.cap-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
  gap: 9px;
}

.cap-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 11px;
  border: 1px solid var(--line);
  font-size: 0.82rem;
}

.cap-item.is-ok {
  background: var(--ok-soft);
  border-color: color-mix(in srgb, var(--ok) 25%, transparent);
}

.cap-item.is-missing {
  background: var(--warn-soft);
  border-color: color-mix(in srgb, var(--warn) 32%, transparent);
}

.cap-item.is-muted {
  background: color-mix(in srgb, var(--paper) 72%, var(--panel));
}

.cap-name {
  color: var(--ink);
  font-weight: 650;
}

.cap-badge {
  font-size: 0.74rem;
  font-weight: 800;
  color: var(--muted);
}

.cap-item.is-ok .cap-badge {
  color: var(--ok);
}

.cap-item.is-missing .cap-badge {
  color: var(--warn);
}

.biz-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr));
  gap: 14px;
}

.biz-card {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.biz-card h3 {
  font-size: 0.96rem;
  font-weight: 850;
  color: var(--ink);
}

.biz-kv {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 0.85rem;
}

.biz-kv > div {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}

.biz-kv span {
  color: var(--muted);
}

.biz-kv strong {
  color: var(--ink);
}

@media (max-width: 960px) {
  .summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .biz-grid {
    grid-template-columns: 1fr;
  }
}
</style>
