import { computed, ref } from 'vue'
import { api } from '../api/client'
import type { UpdateCheck, UpdateStatus } from '../api/types'
import { isApiRequestError } from '../api/errors'
import { handleUnauthorized, onSessionCleared, useAuthSession } from './useAuthSession'

const messages: Record<UpdateStatus, string> = {
  available: '有新版本可用',
  current: '已是最新版',
  ahead: '本地版本领先',
  no_release: '暂无正式版',
  unavailable: '暂时无法获取版本信息',
  rate_limited: '检查次数受限，请稍后重试',
}
const key = 'napsakuraneko.ignoredVersion'
const result = ref<UpdateCheck | null>(null)
const pending = ref(false)
const visible = ref(false)
const ignored = ref('')
const label = computed(() => pending.value ? '正在检查…' : messages[result.value?.status ?? 'unavailable'])
const command = computed(() => result.value?.updateAvailable ? 'bash upgrade.sh --to v' + result.value.latestVersion : '')
let active: AbortController | undefined
let storageFailed = false

function clear() {
  active?.abort()
  active = undefined
  visible.value = pending.value = false
  result.value = null
}
onSessionCleared(clear)

function ignore(value: boolean) {
  ignored.value = value ? result.value?.latestVersion ?? '' : ''
  try {
    if (value) localStorage.setItem(key, ignored.value)
    else localStorage.removeItem(key)
  } catch { storageFailed = true }
}

async function check(manual = false) {
  if (!useAuthSession().isAuthenticated.value || pending.value) return
  const controller = new AbortController()
  active = controller
  pending.value = true
  try {
    const next = await api.getUpdates(controller.signal)
    if (active !== controller) return
    result.value = next
    if (!storageFailed) {
      try { ignored.value = localStorage.getItem(key) ?? '' }
      catch { storageFailed = true }
    }
    visible.value = next.updateAvailable && (manual || ignored.value !== next.latestVersion)
  } catch (error) {
    if (active !== controller) return
    result.value = null
    if (isApiRequestError(error) && error.code === 'unauthorized') await handleUnauthorized()
  } finally {
    if (active === controller) {
      active = undefined
      pending.value = false
    }
  }
}

export function useUpdateCheck() {
  return { result, pending, label, command, visible, ignored, check, clear, ignore }
}
