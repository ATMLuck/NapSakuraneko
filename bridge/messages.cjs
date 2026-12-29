'use strict'

// No number conversion for native 64-bit message IDs. Discard imprecise JS values.
function decimal(id) {
  if (Number.isSafeInteger(id) || typeof id === 'bigint') id = String(id)
  return typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) ? id : ''
}

function textOf(msg) {
  if (msg.elements?.length !== 1) return
  const element = msg.elements[0]
  if (element?.elementType === 1 && !element.textElement?.atType)
    return element.textElement?.content
}

function listener(methods) {
  return new Proxy(methods, { get: (target, key) => target[key] ?? (() => {}) })
}

function route(msg, binding) {
  const kind = msg.chatType === 1 ? 'private' : msg.chatType === 2 ? 'group' : ''
  if (!kind) return
  const targetUin = decimal(msg.peerUin) || (kind === 'group' ? decimal(msg.peerUid) : '')
  if (targetUin !== binding[kind]) return
  const nativePeerId = msg.peerUid
  if (typeof nativePeerId !== 'string' || !nativePeerId || nativePeerId === '0') return
  if (kind === 'group' && nativePeerId !== targetUin) return
  return { kind, targetUin, nativePeerId }
}

class Messages {
  constructor(service, identity) {
    this.service = service
    this.identity = identity
    this.sources = new Map()
    this.since = Math.floor(Date.now() / 1000)
    this.callbacks = listener({
      onRecvMsg: items => this.process(items, true),
      onAddSendMsg: item => this.process(item, false),
      onMsgInfoListUpdate: items => this.process(items, false)
    })
    this.canSend = typeof service.generateMsgUniqueId === 'function' && typeof service.sendMsg === 'function'
  }

  subscribe(binding, event) {
    if (this.binding || this.identity() !== binding.account) return { outcome: 'rejected' }
    this.service.addKernelMsgListener(this.callbacks)
    this.since = Math.floor(Date.now() / 1000)
    this.binding = binding
    this.event = event
    return { outcome: 'confirmed' }
  }

  process(items, incoming) {
    if (!this.binding || this.identity() !== this.binding.account) return
    for (const msg of Array.isArray(items) ? items : [items]) {
      if (!msg) continue
      const peer = route(msg, this.binding)
      if (!peer) continue
      const senderUin = decimal(msg.senderUin)
      const nativeId = decimal(msg.msgId)
      const time = Number(msg.msgTime)
      if (!senderUin || !nativeId || !Number.isSafeInteger(time) ||
          time < this.since || time > Date.now()/1000 + 30) continue
      const text = textOf(msg)
      if (senderUin === this.binding.account) {
        const p = this.pending
        if (!p || peer.kind !== p.peer.kind || peer.nativePeerId !== p.peer.nativePeerId ||
            text !== p.text || time < p.since || msg.sendStatus !== 2 ||
            (decimal(msg.msgUniqueId) !== p.unique && nativeId !== p.unique) || nativeId === p.sourceId) continue
        p.echo = nativeId
        this.confirm()
      } else if (incoming && text === 'NS-A' && !this.sources.has(peer.kind)) {
        if (peer.kind === 'private' && senderUin !== peer.targetUin) continue
        this.sources.set(peer.kind, { peer, nativeId, time })
        this.event('message.receive', { senderUin, nativeId, time, peer, segments: [{ kind: 'text', text }] })
      }
    }
  }

  confirm() {
    const p = this.pending
    if (p?.accepted && p.echo) p.finish({ outcome: 'confirmed', data: { nativeId: p.echo, selfEcho: true } })
  }

  async send(data) {
    const { peer, account, sourceId, segments } = data
    const src = this.sources.get(peer.kind)
    const text = segments?.[0]?.text
    const expected = peer.kind === 'private' ? 'NapSakuraneko 私聊测试' : 'NapSakuraneko 群聊测试'
    if (!this.canSend || this.pending || !src || src.used || this.binding?.account !== account ||
        account !== this.identity() || src.nativeId !== sourceId ||
        peer.nativePeerId !== src.peer.nativePeerId || peer.targetUin !== src.peer.targetUin ||
        text !== expected || segments.length !== 1 || segments[0].kind !== 'text' ||
        src.time < Date.now()/1000 - 600) return { outcome: 'rejected' }
    src.used = true
    const chatType = peer.kind === 'private' ? 1 : 2
    const contact = { chatType, peerUid: peer.nativePeerId, guildId: '' }
    const elements = [{ elementType: 1, elementId: '', textElement: {
      content: text, atType: 0, atUid: '', atNtUid: '', atTinyId: '', atChannelId: ''
    }}]
    let unique
    try { unique = decimal(await this.service.generateMsgUniqueId(chatType, Date.now().toString())) }
    catch { return { outcome: 'rejected' } }
    if (!unique || !this.binding || this.identity() !== account) return { outcome: 'rejected' }

    return new Promise(resolve => {
      const finish = result => {
        clearTimeout(timer)
        if (this.pending?.unique === unique) this.pending = undefined
        resolve(result)
      }
      const timer = setTimeout(() => finish({ outcome: 'unknown' }), 12500)
      this.pending = { unique, peer, text, sourceId, finish, since: Math.floor(Date.now()/1000) }
      try {
        Promise.resolve(this.service.sendMsg(unique, contact, elements, new Map())).then(ret => {
          if (this.pending?.unique !== unique) return
          if (ret?.result !== 0) return finish({ outcome: 'unknown' })
          this.pending.accepted = true
          this.confirm()
        }, () => finish({ outcome: 'unknown' }))
      } catch { finish({ outcome: 'unknown' }) }
    })
  }

  close() {
    this.pending?.finish({ outcome: 'unknown' })
    if (this.binding) {
      try { this.service.removeKernelMsgListener(this.callbacks) } catch {}
    }
    this.binding = undefined
    this.sources.clear()
  }
}
module.exports = { decimal, listener, Messages }
