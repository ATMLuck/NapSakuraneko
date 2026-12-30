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

function route(msg) {
  const kind = msg.chatType === 1 ? 'private' : msg.chatType === 2 ? 'group' : ''
  if (!kind) return
  const targetUin = decimal(msg.peerUin) || (kind === 'group' ? decimal(msg.peerUid) : '')
  if (!targetUin) return
  const nativePeerId = msg.peerUid
  if (typeof nativePeerId !== 'string' || !nativePeerId || nativePeerId === '0') return
  if (kind === 'group' && nativePeerId !== targetUin) return
  return { kind, targetUin, nativePeerId }
}

const peerKey = peer => peer.kind + ':' + peer.targetUin

// Accept only a native mention of this account. A name in plain text, an
// @all, an ambiguous UID or an extra element cannot activate the trial.
function marker(msg, binding, uid) {
  if (msg.chatType === 1) return textOf(msg) === '/nsc' ? [{ kind: 'text', text: '/nsc' }] : null
  const parts = msg.elements
  if (!Array.isArray(parts) || parts.length < 2 || parts.length > 8 ||
      parts.some(p => p?.elementType !== 1 || typeof p.textElement?.content !== 'string')) return null
  const at = parts[0].textElement
  const rest = parts.slice(1).map(p => p.textElement)
  if (at.atType !== 2 || rest.some(t => t.atType) ||
      rest.map(t => t.content).join('').trim() !== '/nsc') return null
  const account = decimal(at.atUid)
  if (account ? account !== binding.account : !uid || at.atNtUid !== uid) return null
  if (uid && at.atNtUid && at.atNtUid !== '0' && at.atNtUid !== uid) return null
  return [{ kind: 'mention', uin: binding.account }, { kind: 'text', text: ' /nsc' }]
}

class Messages {
  constructor(service, identity, trialUid) {
    this.service = service
    this.identity = identity
    this.trialUid = trialUid
    this.pending = new Map()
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

  allowed(peer) {
    return peer.targetUin === this.binding[peer.kind]
  }

  process(items, incoming) {
    if (!this.binding || this.identity() !== this.binding.account) return
    for (const msg of Array.isArray(items) ? items : [items]) {
      if (!msg) continue
      const peer = route(msg)
      if (!peer || !this.allowed(peer)) continue
      const senderUin = decimal(msg.senderUin)
      const nativeId = decimal(msg.msgId)
      if (nativeId && this.onRecall?.(msg,peer,nativeId)) continue
      const time = Number(msg.msgTime)
      if (!senderUin || !nativeId || !Number.isSafeInteger(time) ||
          time < this.since || time > Date.now()/1000 + 30) continue
      if (senderUin === this.binding.account) {
        const p = this.pending.get(peerKey(peer))
        if (!p?.unique || peer.kind !== p.peer.kind || peer.nativePeerId !== p.peer.nativePeerId ||
            time < p.since || msg.sendStatus !== 2 ||
            (decimal(msg.msgUniqueId) !== p.unique && nativeId !== p.unique) || nativeId === p.sourceId ||
            (p.matches ? !p.matches(msg) : textOf(msg) !== p.text)) continue
        p.echo = nativeId
        p.sequence = decimal(msg.msgSeq)
        p.time = time
        this.confirm(p)
      } else if (incoming) {
        if (peer.kind === 'private' && senderUin !== peer.targetUin) continue
        this.receive(msg, {senderUin, nativeId, time, peer})
      }
    }
  }

  receive(msg, data) {
    const {peer, nativeId, time} = data
    const last = this.sources.get(peer.kind)
    if (last && (!this.trialUid || last.used || last.nativeId === nativeId || last.time > time)) return
    const text = textOf(msg)
    const segments = this.trialUid ? marker(msg, this.binding, this.trialUid())
      : text === 'NS-A' ? [{ kind: 'text', text }] : null
    if (!segments) {
      if (this.trialUid && peer.kind === 'group' && Array.isArray(msg.elements) &&
          msg.elements.some(e => e?.textElement?.content?.trim?.() === '/nsc'))
        this.detail = 'mention_unresolved'
      return
    }
    this.detail = ''
    this.sources.set(peer.kind, { peer, nativeId, time })
    this.event('message.receive', { ...data, segments })
  }

  confirm(p) {
    if (p.accepted && p.echo) p.finish({ outcome: 'confirmed', data: {
      nativeId: p.echo, selfEcho: true, nativePeerId: p.peer.nativePeerId,
      peer: p.peer, senderUin: p.account, time: p.time, ...(p.sequence ? {sequence:p.sequence} : {})
    } })
  }

  async send(data, timeoutMs = 15000) {
    const { peer, account, sourceId, segments } = data
    const end = Date.now() + Math.min(timeoutMs - 100, 12500)
    const src = this.sources.get(peer.kind)
    const text = segments?.[0]?.text
    const expected = this.trialUid ? 'NS-C OK'
      : peer.kind === 'private' ? 'NapSakuraneko 私聊测试' : 'NapSakuraneko 群聊测试'
    if (!this.canSend || this.pending.has(peerKey(peer)) || !src || src.used || this.binding?.account !== account ||
        account !== this.identity() || src.nativeId !== sourceId ||
        (!this.trialUid && peer.nativePeerId !== src.peer.nativePeerId) || peer.targetUin !== src.peer.targetUin ||
        text !== expected || segments.length !== 1 || segments[0].kind !== 'text' ||
        src.time < Date.now()/1000 - (this.trialUid ? 60 : 600) ||
        !Number.isSafeInteger(end) || end <= Date.now()) return { outcome: 'rejected' }
    src.used = true
    return this.dispatch(src.peer, account, text, end, sourceId)
  }

  async dispatch(peer, account, text, end, sourceId, structured) {
    const key = peerKey(peer)
    const binding = this.binding
    if (!binding || binding.account !== account || account !== this.identity() || !this.allowed(peer) ||
        !this.canSend || this.pending.has(key) || !Number.isSafeInteger(end) ||
        end <= Date.now()) return { outcome: 'rejected' }
    const chatType = peer.kind === 'private' ? 1 : 2
    const contact = { chatType, peerUid: peer.nativePeerId, guildId: '' }
    const elements = structured?.elements ?? [{ elementType: 1, elementId: '', textElement: {
      content: text, atType: 0, atUid: '', atNtUid: '', atTinyId: '', atChannelId: ''
    }}]
    return new Promise(resolve => {
      const finish = result => {
        clearTimeout(timer)
        if (this.pending.get(key) === p) this.pending.delete(key)
        resolve(result)
      }
      const p = { account, peer, text, sourceId, matches:structured?.matches, finish, since: Math.floor(Date.now()/1000) }
      const abort = () => finish({ outcome: p.unique ? 'unknown' : 'rejected' })
      const timer = setTimeout(abort, end - Date.now())
      this.pending.set(key, p)
      const issue = async () => {
        try {
          const unique = decimal(await this.service.generateMsgUniqueId(chatType, Date.now().toString()))
          if (this.pending.get(key) !== p || this.binding !== binding || !unique ||
              this.identity() !== account || Date.now() >= end) return abort()
          p.unique = unique
          const ret = await this.service.sendMsg(unique, contact, elements, new Map())
          if (this.pending.get(key) !== p) return
          if (ret?.result !== 0) return abort()
          p.accepted = true
          this.confirm(p)
        } catch { abort() }
      }
      void issue()
    })
  }

  close() {
    for (const p of this.pending.values()) p.finish({ outcome: p.unique ? 'unknown' : 'rejected' })
    if (this.binding) {
      try { this.service.removeKernelMsgListener(this.callbacks) } catch {}
    }
    this.binding = undefined
    this.sources.clear()
  }
}
module.exports = { decimal, listener, Messages, marker }
