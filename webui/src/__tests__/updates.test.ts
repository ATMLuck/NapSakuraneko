import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { applyAuthState, beginServiceTransition } from '../composables/useAuthSession'
import { useUpdateCheck } from '../composables/useUpdateCheck'
import type { UpdateCheck } from '../api/types'

const session = { initialized: true, authenticated: true, username: 'test', csrfToken: 'a'.repeat(64) }
const version = (latestVersion: string): UpdateCheck => ({
  currentVersion: '1.9.0', latestVersion, status: 'available', updateAvailable: true,
  cached: false, checkedAt: '2027-01-01T00:00:00Z',
  release: { tag: 'v' + latestVersion, publishedAt: '2027-01-01T00:00:00Z', name: 'Title',
    notes: '<img src=x>', url: 'https://github.com/ATMLuck/NapSakuraneko/releases/tag/v' + latestVersion },
})
const u = useUpdateCheck()
describe('release checks', () => {
  afterEach(() => {
    u.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
  })
  it('rejects inconsistent, oversized or unsafe release data', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const reply = (data: unknown) => fetch.mockResolvedValueOnce(new Response(JSON.stringify(data),
      { headers: { 'Content-Type': 'application/json' } }))
    const good = version('1.10.0')
    reply(good)
    expect(await api.getUpdates()).toEqual(good)
    for (const data of [version('1.8.0'), version('2.01.0'), version('2.0.0;exit'), version('2.0.4294967296'),
      { ...good, release: { ...good.release, url: 'https://example.com' } },
      { ...good, release: { ...good.release, notes: 'x'.repeat(16386) } }]) {
      reply(data)
      await expect(api.getUpdates()).rejects.toMatchObject({ code: 'unexpected_response' })
    }
  })
  it('ignores precisely one version and allows manual inspection', async () => {
    applyAuthState(session)
    const get = vi.spyOn(api, 'getUpdates').mockResolvedValue(version('1.10.0'))
    await u.check()
    expect(u.command.value).toBe('bash upgrade.sh --to v1.10.0')
    u.ignore(true)
    u.clear()
    await u.check()
    expect(u.visible.value).toBe(false)
    await u.check(true)
    expect(u.visible.value).toBe(true)
    u.clear()
    get.mockResolvedValue(version('2.0.0'))
    await u.check()
    expect(u.visible.value).toBe(true)
  })
  it('cancels in-flight checks and discards late results after a session transition', async () => {
    applyAuthState(session)
    let resolve!: (data: UpdateCheck) => void
    const get = vi.spyOn(api, 'getUpdates').mockReturnValue(new Promise(done => { resolve = done }))
    const work = u.check()
    beginServiceTransition('shutdown')
    expect(get.mock.calls[0]![0]?.aborted).toBe(true)
    resolve(version('1.10.0'))
    await work
    expect(u.visible.value).toBe(false)
    expect(u.result.value).toBeNull()
  })
  it('keeps the current-page ignore choice if browser storage is disabled', async () => {
    applyAuthState(session)
    vi.stubGlobal('localStorage', { getItem() { throw Error() }, setItem() { throw Error() } })
    vi.spyOn(api, 'getUpdates').mockResolvedValue(version('1.10.0'))
    await u.check()
    u.ignore(true)
    u.clear()
    await u.check()
    expect(u.visible.value).toBe(false)
  })
})
