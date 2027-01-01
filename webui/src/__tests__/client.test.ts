import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { ApiRequestError } from '../api/errors'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

describe('api client', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sends same-origin no-store GET and strict JSON POST with CSRF where required', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)

    fetchMock.mockResolvedValueOnce(jsonResponse({ live: true }))
    const health = await api.getHealth()
    expect(health.live).toBe(true)
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/healthz',
      expect.objectContaining({ method: 'GET', credentials: 'same-origin', cache: 'no-store' })
    )

    const csrf = 'a'.repeat(64)
    fetchMock.mockResolvedValueOnce(jsonResponse({ outcome: 'confirmed' }))
    const refresh = await api.refreshLoginQr(csrf)
    expect(refresh.outcome).toBe('confirmed')
    const [, init] = fetchMock.mock.calls[1]!
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe('{}')
    const headers = init?.headers as Headers
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('X-NS-CSRF')).toBe(csrf)
  })

  it('validates log entries and rejects mismatched control acknowledgements without retries', async () => {
    const request = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', request)
    const entry = { id: 1, time: 1000, source: 'QQ', level: 'info', message: 'event',
      chat: { channel: 'private', direction: 'received', text: '[图片]' } }
    request.mockResolvedValueOnce(jsonResponse({ controlEnabled: true, entries: [entry] }))
    expect((await api.getLogs()).entries).toEqual([entry])
    request.mockResolvedValueOnce(jsonResponse({ controlEnabled: true, entries: [{ ...entry, chat: {} }] }))
    await expect(api.getLogs()).rejects.toMatchObject({ code: 'unexpected_response' })
    request.mockResolvedValueOnce(jsonResponse({ accepted: true, action: 'shutdown' }, 202))
    await expect(api.service('restart', 'example', 'csrf')).rejects.toMatchObject({ code: 'unexpected_response' })
    request.mockResolvedValueOnce(jsonResponse({ accepted: true, action: 'restart' }, 200))
    await expect(api.service('restart', 'example', 'csrf')).rejects.toMatchObject({ code: 'unexpected_response' })
    request.mockResolvedValueOnce(jsonResponse({ accepted: true, action: 'restart' }, 202))
    expect((await api.service('restart', 'example', 'csrf')).accepted).toBe(true)
    expect(request).toHaveBeenCalledTimes(5)
    expect(request).toHaveBeenLastCalledWith('/api/v1/service/restart', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ password: 'example' }),
    }))
  })

  it('distinguishes readonly from incomplete config and stale revisions', async () => {
    const request = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', request)
    request.mockResolvedValueOnce(jsonResponse({ editable: false }))
    expect(await api.getConfig()).toEqual({ editable: false })
    request.mockResolvedValueOnce(jsonResponse({ editable: true, settings: {} }))
    await expect(api.getConfig()).rejects.toMatchObject({ code: 'unexpected_response' })
    request.mockResolvedValueOnce(jsonResponse({ error: 'config_changed' }, 409))
    await expect(api.saveConfig({ revision: '0'.repeat(32), settings: null, password: '', token: '' }, 'csrf'))
      .rejects.toMatchObject({ code: 'config_changed' })
  })

  it('parses Retry-After on 429 rate_limited and preserves error code on 504 outcome_unknown', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: 'rate_limited' }, 429, { 'Retry-After': '60' })
    )
    await expect(api.loginAdmin({ username: 'admin', password: 'secretpassword' })).rejects.toMatchObject({
      status: 429,
      code: 'rate_limited',
      retryAfter: 60,
    })

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'outcome_unknown' }, 504))
    await expect(api.continueLogin('0'.repeat(64))).rejects.toMatchObject({
      status: 504,
      code: 'outcome_unknown',
    })
  })

  it('maps reverse-proxy HTML responses to unexpected_response and fetch failures to network_error', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)

    fetchMock.mockResolvedValueOnce(
      new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      })
    )
    try {
      await api.getAuthState()
      expect.unreachable('should have thrown')
    } catch (err) {
      expect(err).toBeInstanceOf(ApiRequestError)
      expect((err as ApiRequestError).code).toBe('unexpected_response')
      expect((err as ApiRequestError).status).toBe(502)
    }

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(api.getAuthState()).rejects.toMatchObject({
      status: 0,
      code: 'network_error',
    })
  })

  it('rejects misleading 200 responses before showing setup or confirming an action', async () => {
    const request = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', request)
    for (const read of [api.getAuthState, api.getStatus, api.getDoctor]) {
      request.mockResolvedValueOnce(jsonResponse({}))
      await expect(read()).rejects.toMatchObject({ code: 'unexpected_response' })
    }
    request.mockResolvedValueOnce(jsonResponse({ outcome: 'unknown' }))
    await expect(api.continueLogin('a'.repeat(64))).rejects.toMatchObject({ code: 'unexpected_response' })
    expect(request.mock.calls[3]?.[1]?.redirect).toBe('error')
    expect(request).toHaveBeenCalledTimes(4)
  })
})
