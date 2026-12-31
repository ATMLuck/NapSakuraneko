import { ref } from 'vue'

export type ThemeMode = 'day' | 'night'

const THEME_KEY = 'ns_ui_theme'
const MOTION_KEY = 'ns_ui_motion'

const theme = ref<ThemeMode>('day')
const motionEnabled = ref<boolean>(true)
let initialized = false

function safeReadStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 忽略无痕模式或存储受限环境
  }
}

function applyThemeDom(mode: ThemeMode): void {
  const root = document.documentElement
  if (mode === 'night') {
    root.dataset.theme = 'night'
  } else {
    delete root.dataset.theme
  }
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute('content', mode === 'night' ? '#0b1933' : '#1687fa')
  }
}

function applyMotionDom(enabled: boolean): void {
  document.documentElement.dataset.motion = enabled ? 'on' : 'off'
}

export function initThemeAndMotion(): void {
  if (initialized) return
  initialized = true

  const savedTheme = safeReadStorage(THEME_KEY)
  if (savedTheme === 'night' || savedTheme === 'day') {
    theme.value = savedTheme
  } else {
    theme.value = 'day'
  }

  const savedMotion = safeReadStorage(MOTION_KEY)
  if (savedMotion === 'on' || savedMotion === 'off') {
    motionEnabled.value = savedMotion === 'on'
  } else {
    motionEnabled.value = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  }

  applyThemeDom(theme.value)
  applyMotionDom(motionEnabled.value)
}

export function useTheme() {
  initThemeAndMotion()

  function toggleTheme(event?: MouseEvent): void {
    const next: ThemeMode = theme.value === 'day' ? 'night' : 'day'
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => { ready: Promise<void> }
    }

    const commit = () => {
      theme.value = next
      applyThemeDom(next)
      safeWriteStorage(THEME_KEY, next)
    }

    if (!motionEnabled.value || !doc.startViewTransition || !event) {
      commit()
      return
    }

    const x = event.clientX
    const y = event.clientY
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    )

    const transition = doc.startViewTransition(commit)
    transition.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`],
          },
          {
            duration: 420,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)',
          }
        )
      })
      .catch(() => {
        // 忽略 ViewTransition 取消异常
      })
  }

  function toggleMotion(): void {
    motionEnabled.value = !motionEnabled.value
    applyMotionDom(motionEnabled.value)
    safeWriteStorage(MOTION_KEY, motionEnabled.value ? 'on' : 'off')
  }

  return {
    theme,
    motionEnabled,
    toggleTheme,
    toggleMotion,
  }
}
