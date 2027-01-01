import type { ClientSettings } from './types'

export function generateOneBotToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function targetList(text: string): string[] {
  return text.split(/[\s,，、]+/u).filter(Boolean)
}

export function configProblem(settings: ClientSettings, oldUrl: string, token: string, self?: string): string {
  const { connection: c, storage, limits, access } = settings
  for (const [name, list] of [['私聊', access.privateUins], ['群聊', access.groupUins]] as const) {
    if (list.some(id => !/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n))
      return name + '名单请填写不带前导零的正整数。'
    if (new Set(list).size !== list.length) return name + '名单包含重复号码。'
  }
  if (self && access.privateUins.includes(self)) return '私聊名单不能包含当前绑定账号。'
  if (!/^wss?:\/\/[^/?#@\s]+\/[^?#\s]*$/.test(c.url)) return '请填写含路径的 ws:// 或 wss:// 地址，不含凭据、参数或片段。'
  if (oldUrl !== c.url && !token) return '更换地址时请填写对应的新令牌。'
  if (token && !/^[!-~]{1,4096}$/.test(token)) return '令牌仅支持 1 至 4096 个非空格可见 ASCII 字符。'
  if (c.reconnectInterval > c.reconnectMaxInterval) return '初始重连间隔不能大于最大间隔。'
  if (storage.snapshotRetentionDays > storage.mappingRetentionDays) return '快照保留时间不能长于消息映射。'
  if (limits.queueBytes < limits.maxFrameBytes) return '队列容量不能小于单帧上限。'
  return ''
}
