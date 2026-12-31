import { describe, expect, it } from 'vitest'
import {
  countCodePoints,
  countUtf8Bytes,
  validatePassword,
  validateSetupCode,
  validateUsername,
} from '../api/validators'

describe('validators', () => {
  it('validates username rules strictly', () => {
    expect(validateUsername('admin_01-X')).toBeNull()
    expect(validateUsername('abc')).toBeNull()
    expect(validateUsername('ab')).not.toBeNull()
    expect(validateUsername('a'.repeat(33))).not.toBeNull()
    expect(validateUsername('admin 123')).not.toBeNull()
    expect(validateUsername('管理员')).not.toBeNull()
  })

  it('counts Unicode code points and UTF-8 bytes accurately and preserves spaces', () => {
    const spacesPw = '  sakura  '
    expect(countCodePoints(spacesPw)).toBe(10)
    expect(validatePassword(spacesPw, { requireMinCodePoints: true })).toBeNull()

    // 10 个 3 字节中文字符：10 码点、30 字节 -> 合法
    const cjkOk = '樱奈子控制台管理密码十'
    expect(countCodePoints(cjkOk)).toBe(11)
    expect(countUtf8Bytes(cjkOk)).toBe(33)
    expect(validatePassword(cjkOk, { requireMinCodePoints: true })).toBeNull()

    // 90 个中文字符：270 UTF-8 字节 > 256 字节 -> 拒绝
    const cjkTooLarge = '樱'.repeat(90)
    expect(countUtf8Bytes(cjkTooLarge)).toBe(270)
    expect(validatePassword(cjkTooLarge, { requireMinCodePoints: true })).not.toBeNull()

    // 含 NUL 字节 -> 拒绝
    expect(validatePassword('valid12345\u0000', { requireMinCodePoints: false })).not.toBeNull()

    // 9 字符：登录态允许，但 setup/newPassword 拒绝
    expect(validatePassword('123456789', { requireMinCodePoints: false })).toBeNull()
    expect(validatePassword('123456789', { requireMinCodePoints: true })).not.toBeNull()
  })

  it('accepts both default 4x8 hex and custom visible ASCII setup codes', () => {
    expect(validateSetupCode('01234567-89abcdef-01234567-89abcdef')).toBeNull()
    expect(validateSetupCode('custom_PreShared!Secret#2026')).toBeNull()
    expect(validateSetupCode('too-short')).not.toBeNull()
    expect(validateSetupCode('contains space 12345678')).not.toBeNull()
  })
})
