import { ref } from 'vue'

export type ToastTone = 'info' | 'ok' | 'warn' | 'danger'

export interface ToastItem {
  id: number
  tone: ToastTone
  message: string
}

const toasts = ref<ToastItem[]>([])
let nextId = 1

export function pushToast(message: string, tone: ToastTone = 'info', durationMs = 3600): void {
  const id = nextId++
  toasts.value = [...toasts.value.slice(-2), { id, tone, message }]
  window.setTimeout(() => {
    dismissToast(id)
  }, durationMs)
}

export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((item) => item.id !== id)
}

export function useToast() {
  return {
    toasts,
    pushToast,
    dismissToast,
  }
}
