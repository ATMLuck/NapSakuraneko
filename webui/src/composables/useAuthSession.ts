import { computed, ref } from 'vue'
import { api } from '../api/client'
import { isAbortError, presentError } from '../api/errors'
import type { AuthState, ServiceAction } from '../api/types'

export type AuthPhase = 'loading' | 'offline' | 'setup' | 'login' | 'authenticated' | ServiceAction

const EMPTY_AUTH: AuthState = {
  initialized: false,
  authenticated: false,
  username: '',
  csrfToken: '',
}

const phase = ref<AuthPhase>('loading')
const session = ref<AuthState>({ ...EMPTY_AUTH })
const offlineMessage = ref<string>('')
const offlineCode = ref<string>('')
const healthLive = ref<boolean | null>(null)
const noticeMessage = ref<string>('')

const unauthorizedListeners = new Set<() => void>()
let stateController: AbortController | null = null
let stateSeq = 0

export function onSessionCleared(listener: () => void): () => void {
  unauthorizedListeners.add(listener)
  return () => {
    unauthorizedListeners.delete(listener)
  }
}

function notifySessionCleared(): void {
  for (const listener of unauthorizedListeners) {
    listener()
  }
}

function syncBrowserPath(nextPhase: AuthPhase): void {
  const current = window.location.pathname
  if (nextPhase === 'setup' && current !== '/setup') {
    window.history.replaceState(null, '', '/setup')
  } else if (nextPhase === 'login' && current !== '/login') {
    window.history.replaceState(null, '', '/login')
  } else if (
    nextPhase === 'authenticated' &&
    (current === '/' || current === '/setup' || current === '/login')
  ) {
    window.history.replaceState(null, '', '/console')
  }
}

export function applyAuthState(next: AuthState, notice = ''): void {
  // An earlier visibility probe must not resurrect a logged-out session.
  stateSeq += 1
  stateController?.abort()
  stateController = null
  const wasAuthenticated = session.value.authenticated
  session.value = {
    initialized: Boolean(next.initialized),
    authenticated: Boolean(next.authenticated),
    username: next.username || '',
    csrfToken: next.csrfToken || '',
  }
  offlineMessage.value = ''
  offlineCode.value = ''
  noticeMessage.value = notice

  if (!next.initialized) {
    phase.value = 'setup'
  } else if (!next.authenticated) {
    phase.value = 'login'
  } else {
    phase.value = 'authenticated'
  }

  if (wasAuthenticated && !next.authenticated) {
    notifySessionCleared()
  }
  syncBrowserPath(phase.value)
}

export async function refreshAuthState(options: { silent?: boolean; notice?: string } = {}): Promise<AuthState | null> {
  stateController?.abort()
  stateController = new AbortController()
  const seq = ++stateSeq

  if (!options.silent && phase.value !== 'authenticated') {
    phase.value = 'loading'
  }

  try {
    const data = await api.getAuthState(stateController.signal)
    if (seq !== stateSeq) return null
    applyAuthState(data, options.notice ?? '')
    return data
  } catch (error: unknown) {
    if (isAbortError(error) || seq !== stateSeq) return null
    const info = presentError(error)
    offlineMessage.value = `${info.title}：${info.detail}`
    offlineCode.value = info.code
    if (session.value.authenticated) notifySessionCleared()
    session.value = { ...EMPTY_AUTH }
    phase.value = 'offline'
    return null
  }
}

export async function checkServiceHealth(): Promise<boolean> {
  try {
    const res = await api.getHealth()
    healthLive.value = Boolean(res.live)
    return healthLive.value
  } catch {
    healthLive.value = false
    return false
  }
}

export async function handleUnauthorized(notice = '管理员会话已失效，请重新登录。'): Promise<void> {
  phase.value = 'loading'
  session.value = { ...EMPTY_AUTH }
  notifySessionCleared()
  await refreshAuthState({ silent: true, notice })
}

export async function syncSessionAfterCsrfError(): Promise<boolean> {
  const fresh = await refreshAuthState({ silent: true })
  return Boolean(fresh?.authenticated && fresh.csrfToken)
}

export function clearAuthNotice(): void {
  noticeMessage.value = ''
}

export function beginServiceTransition(action: ServiceAction) {
  ++stateSeq
  stateController?.abort()
  session.value = { ...EMPTY_AUTH }
  phase.value = action
  notifySessionCleared()
}

export function useAuthSession() {
  return {
    phase,
    session,
    offlineMessage,
    offlineCode,
    healthLive,
    noticeMessage,
    isAuthenticated: computed(() => phase.value === 'authenticated' && session.value.authenticated),
    refreshAuthState,
    checkServiceHealth,
    applyAuthState,
    handleUnauthorized,
    syncSessionAfterCsrfError,
    clearAuthNotice,
  }
}
