const USERNAME_RE = /^[A-Za-z0-9_-]{3,32}$/
const SETUP_CODE_RE = /^[!-~]{16,128}$/
const textEncoder = new TextEncoder()

export function countCodePoints(value: string): number {
  return Array.from(value).length
}

export function countUtf8Bytes(value: string): number {
  return textEncoder.encode(value).length
}

export function validateUsername(value: string): string | null {
  if (!value) return '请输入管理员用户名'
  if (!USERNAME_RE.test(value)) {
    return '用户名需为 3–32 位 ASCII 字母、数字、下划线或短横线（区分大小写）'
  }
  return null
}

export function validatePassword(
  value: string,
  options: { requireMinCodePoints: boolean; label?: string }
): string | null {
  const label = options.label ?? '密码'
  if (!value) return `请输入${label}`
  if (value.includes('\u0000')) return `${label}不能包含空字符 (NUL)`
  const bytes = countUtf8Bytes(value)
  if (bytes > 256) return `${label}超出长度限制（当前 ${bytes} 字节，上限 256 UTF-8 字节）`
  if (options.requireMinCodePoints) {
    const cps = countCodePoints(value)
    if (cps < 10) return `${label}至少需要 10 个字符（当前 ${cps} 个 Unicode 码点）`
  }
  return null
}

export function validateSetupCode(value: string): string | null {
  if (!value) return '请输入容器启动日志或预置文件中的初始化引导码'
  if (!SETUP_CODE_RE.test(value)) {
    return '引导码需为 16–128 字节可见 ASCII 字符且不含空白，请逐字保留分隔符'
  }
  return null
}
