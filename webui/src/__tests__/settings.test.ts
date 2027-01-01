import { describe, expect, it } from 'vitest'
import { configProblem, generateOneBotToken, targetList } from '../api/settings'
import type { ClientSettings } from '../api/types'

const url = 'ws://astrbot:6199/ws'
function seed(): ClientSettings {
  return {
    access: { allowAllPrivate: false, allowAllGroups: false, privateUins: [], groupUins: [] },
    connection: { url, heartInterval: 30000, reconnectInterval: 3000, reconnectMaxInterval: 60000 },
    storage: { snapshotRetentionDays: 7, mappingRetentionDays: 30 },
    limits: { maxFrameBytes: 16777216, maxImageBytes: 8388608, queueItems: 256, queueBytes: 33554432,
      queryTimeoutMs: 5000, sendTimeoutMs: 15000, imageTimeoutMs: 60000 },
    logQrCode: true,
  }
}

describe('运行配置', () => {
  it('generates independent 32-byte OneBot tokens locally', () => {
    const token = generateOneBotToken()
    expect(/^[0-9a-f]{64}$/.test(token)).toBe(true)
    expect(token === generateOneBotToken()).toBe(false)
    expect(configProblem(seed(), url, token)).toBe('')
  })

  it('preserves identifiers as decimal strings, splitting pasted lists without rounding', () => {
    expect(targetList('  12，23,34\n9007199254740993 ')).toEqual(['12','23','34','9007199254740993'])
    const s = seed()
    expect(configProblem(s, url, '')).toBe('')
    for (const ids of [['1','1'],['00'],['-5'],['12'],['9223372036854775808']]) {
      s.access.privateUins = ids
      expect(configProblem(s, url, '', '12')).toBeTruthy()
    }
  })
  it('rejects a new endpoint without a fresh token and never allows query credentials', () => {
    const s = seed()
    s.connection.url = 'wss://example.invalid/ws'
    expect(configProblem(s, url, '')).toBeTruthy()
    expect(configProblem(s, url, 'abc')).toBe('')
    expect(configProblem(s, url, 'a b')).toBeTruthy()
    s.connection.url += '?x=1'
    expect(configProblem(s, url, 'abc')).toBeTruthy()
  })
  it('checks ordering of linked numeric limits', () => {
    for (const change of [(s: ClientSettings) => s.storage.snapshotRetentionDays = 31,
      (s: ClientSettings) => s.limits.queueBytes = 2048, (s: ClientSettings) => s.connection.reconnectInterval = 70000]) {
      const s = seed()
      change(s)
      expect(configProblem(s, url, '')).toBeTruthy()
    }
  })
})
