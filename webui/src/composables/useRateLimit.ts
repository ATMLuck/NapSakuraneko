import { computed, ref } from 'vue'

const remainingSeconds = ref(0)
let timerId: number | null = null

function clearTimer(): void {
  if (timerId !== null) {
    window.clearInterval(timerId)
    timerId = null
  }
}

export function triggerRateLimitCooldown(seconds: number | null): void {
  const safeSeconds = seconds && seconds > 0 ? Math.ceil(seconds) : 30
  if (safeSeconds <= remainingSeconds.value && timerId !== null) {
    return
  }
  remainingSeconds.value = safeSeconds
  clearTimer()
  timerId = window.setInterval(() => {
    if (remainingSeconds.value <= 1) {
      remainingSeconds.value = 0
      clearTimer()
    } else {
      remainingSeconds.value -= 1
    }
  }, 1000)
}

export function resetRateLimitCooldown(): void {
  remainingSeconds.value = 0
  clearTimer()
}

export function useRateLimit() {
  return {
    cooldownSeconds: remainingSeconds,
    isRateLimited: computed(() => remainingSeconds.value > 0),
    triggerRateLimitCooldown,
    resetRateLimitCooldown,
  }
}
