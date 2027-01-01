<script setup lang="ts">
import { computed } from 'vue'
import BrandIcon from './BrandIcon.vue'
import { useTheme } from '../composables/useTheme'
import type { Status } from '../api/types'

export type ConsoleTab = 'overview' | 'doctor' | 'security' | 'config' | 'logs'

const props = defineProps<{
  authenticated: boolean
  username: string
  activeTab: ConsoleTab
  status: Status | null
  loggingOut: boolean
}>()

const emit = defineEmits<{
  'update:activeTab': [tab: ConsoleTab]
  logout: []
}>()

const { theme, motionEnabled, toggleTheme, toggleMotion } = useTheme()

const navItems: { id: ConsoleTab; label: string; icon: 'home' | 'pulse' | 'shield' | 'server' | 'folder' }[] = [
  { id: 'overview', label: '总览与登录', icon: 'home' },
  { id: 'config', label: '运行配置', icon: 'server' },
  { id: 'logs', label: '运行日志', icon: 'folder' },
  { id: 'doctor', label: 'Doctor 诊断', icon: 'pulse' },
  { id: 'security', label: '账号与安全', icon: 'shield' },
]

const liveBadge = computed(() => {
  const s = props.status
  if (!s) return null
  if (s.ready) return { label: '业务就绪', tone: 'pill-ok', pulse: true }
  if (s.online && s.identity === 'matched') return { label: 'QQ 在线', tone: 'pill-ok', pulse: true }
  if (s.state === 'mismatch') return { label: '身份冲突', tone: 'pill-danger', pulse: false }
  if (s.state === 'login') return { label: '等待登录', tone: 'pill-warn', pulse: true }
  if (s.state === 'resetting') return { label: '正在解绑', tone: 'pill-warn', pulse: true }
  return { label: s.bridge ? '桥接已连' : '等待桥接', tone: 'pill-muted', pulse: false }
})
</script>

<template>
  <header class="site-header">
    <div class="header-inner">
      <div class="brand-area">
        <span class="brand-mark" aria-hidden="true">
          <BrandIcon name="cat" :size="20" />
        </span>
        <div class="brand-text">
          <span class="brand-name">NapSakuraneko</span>
          <span class="brand-sub">WebUI · 6960</span>
        </div>
      </div>

      <nav v-if="authenticated" class="header-nav" aria-label="控制台导航">
        <button
          v-for="item in navItems"
          :key="item.id"
          type="button"
          class="nav-btn"
          :class="{ 'is-active': activeTab === item.id }"
          @click="emit('update:activeTab', item.id)"
        >
          <BrandIcon :name="item.icon" :size="16" />
          <span>{{ item.label }}</span>
        </button>
      </nav>

      <div class="header-tools">
        <span v-if="authenticated && liveBadge" class="pill header-pill" :class="liveBadge.tone">
          <span class="status-dot" :class="{ 'is-pulsing': liveBadge.pulse }" />
          {{ liveBadge.label }}
        </span>

        <button
          type="button"
          class="btn-icon"
          :title="motionEnabled ? '关闭页面微动效' : '开启页面微动效'"
          :aria-label="motionEnabled ? '关闭页面微动效' : '开启页面微动效'"
          :class="{ 'is-highlighted': motionEnabled }"
          @click="toggleMotion"
        >
          <BrandIcon name="sparkle" :size="17" />
        </button>

        <button
          type="button"
          class="btn-icon"
          :title="theme === 'day' ? '切换至星夜主题' : '切换至晴空主题'"
          :aria-label="theme === 'day' ? '切换至星夜主题' : '切换至晴空主题'"
          @click="toggleTheme($event)"
        >
          <BrandIcon :name="theme === 'day' ? 'moon' : 'sun'" :size="17" />
        </button>

        <template v-if="authenticated">
          <span class="admin-chip" :title="'当前管理员：' + username">
            <BrandIcon name="shield" :size="14" />
            <span class="mono">{{ username }}</span>
          </span>
          <button
            type="button"
            class="btn btn-soft btn-sm logout-btn"
            :disabled="loggingOut"
            @click="emit('logout')"
          >
            <BrandIcon name="logout" :size="15" />
            <span>{{ loggingOut ? '退出中…' : '退出' }}</span>
          </button>
        </template>
      </div>
    </div>

    <nav v-if="authenticated" class="mobile-nav" aria-label="移动端控制台导航">
      <button
        v-for="item in navItems"
        :key="'m-' + item.id"
        type="button"
        class="mobile-nav-btn"
        :class="{ 'is-active': activeTab === item.id }"
        @click="emit('update:activeTab', item.id)"
      >
        <BrandIcon :name="item.icon" :size="15" />
        <span>{{ item.label }}</span>
      </button>
    </nav>
  </header>
</template>

<style scoped>
.site-header {
  position: sticky;
  top: 0;
  z-index: 40;
  background-color: var(--bar);
  backdrop-filter: blur(16px);
  box-shadow: 0 1px 0 var(--line), 0 3px 22px rgb(30 72 134 / 5%);
}

.header-inner {
  width: min(1320px, calc(100% - 32px));
  min-height: var(--header-height);
  margin-inline: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.brand-area {
  display: flex;
  align-items: center;
  gap: 11px;
  flex-shrink: 0;
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 13px;
  color: #ffffff;
  background: var(--btn-grad);
  box-shadow: 0 6px 16px rgb(22 135 250 / 26%);
}

.brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
}

.brand-name {
  font-size: 1.12rem;
  font-weight: 900;
  letter-spacing: -0.025em;
  color: var(--ink);
}

.brand-sub {
  font-size: 0.7rem;
  font-weight: 750;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--blue);
}

.header-nav {
  display: flex;
  align-items: center;
  gap: 6px;
}

.nav-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 10px 10px;
  border: none;
  border-radius: 12px;
  background: transparent;
  color: var(--copy);
  font-size: 0.94rem;
  font-weight: 750;
  transition: color 0.18s ease, background-color 0.18s ease;
}

.nav-btn:hover {
  color: var(--blue);
  background: color-mix(in srgb, var(--sky) 65%, transparent);
}

.nav-btn.is-active {
  color: var(--blue);
}

/* 复刻参考站标志性的手绘斜角青蓝笔刷下划线 */
.nav-btn.is-active::after {
  content: '';
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: 2px;
  height: 4px;
  border-radius: 80% 30% 65% 30%;
  background: linear-gradient(100deg, var(--bright), var(--aqua));
  transform: rotate(-1.8deg);
}

.header-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

.is-highlighted {
  color: var(--blue);
  border-color: color-mix(in srgb, var(--bright) 36%, var(--line));
}

.admin-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  background: var(--sky);
  border: 1px solid var(--line);
  color: var(--ink);
  font-size: 0.82rem;
  font-weight: 750;
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-nav {
  display: none;
  border-top: 1px solid var(--line);
  padding: 8px 12px;
  gap: 6px;
  justify-content: center;
}

.mobile-nav-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--copy);
  font-size: 0.84rem;
  font-weight: 750;
}

.mobile-nav-btn.is-active {
  background: var(--sky);
  color: var(--blue);
  border-color: color-mix(in srgb, var(--bright) 30%, var(--line));
}

@media (max-width: 1220px) {
  .header-nav,
  .header-pill {
    display: none;
  }
  .mobile-nav {
    display: flex;
  }
}

@media (max-width: 560px) {
  .header-inner {
    width: calc(100% - 20px);
    min-height: 62px;
    gap: 6px;
  }
  .brand-area, .header-tools {
    gap: 5px;
  }
  .brand-name {
    font-size: 1rem;
  }
  .header-tools .logout-btn {
    padding-inline: 10px;
  }
  .mobile-nav-btn {
    padding-inline: 4px;
    font-size: 0.78rem;
    flex-direction: column;
    gap: 2px;
  }
  .admin-chip {
    display: none;
  }
  .brand-sub {
    display: none;
  }
}

@media (max-width: 359px) {
  .mobile-nav {
    gap: 1px;
    padding-inline: 4px;
  }
  .mobile-nav-btn {
    padding-inline: 0;
    font-size: 0.71rem;
  }
  .brand-mark, .mobile-nav-btn svg {
    display: none;
  }
}
</style>
