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
      if (!senderUin || !nativeId) continue
      if (senderUin === this.binding.account) {
        const p = this.pending.get(peerKey(peer))
        if (p) this.observeSend(p,msg,peer,nativeId,time,false)
      } else if (incoming) {
        if (!Number.isSafeInteger(time) || time < this.since || time > Date.now()/1000 + 30) continue
        if (peer.kind === 'private' && senderUin !== peer.targetUin) continue
        this.receive(msg, {senderUin, nativeId, time, peer})
      }
    }
  }

  observeSend(p,msg,peer,nativeId,time,readback) {
    if (!p.unique || p.echo || !p.live() || !peer || peer.kind !== p.peer.kind ||
        peer.targetUin !== p.peer.targetUin || peer.nativePeerId !== p.peer.nativePeerId ||
        decimal(msg.senderUin) !== p.account || !nativeId || nativeId === p.sourceId) return
    const unique = decimal(msg.msgUniqueId)
    if (unique !== p.unique && nativeId !== p.unique) return
    // QQ timestamps are whole seconds from a different clock. Allow bounded
    // skew only for a current, uniquely correlated client send, never inbox.
    const skew = time < p.since
    if ((skew || readback) && unique && unique !== p.unique) return
    if (!Number.isSafeInteger(time) || time <= 0 || time > Date.now()/1000 + 30 ||
        (skew && (!p.matches || time < p.since - 30))) {
      p.reason = 'echo_invalid_time'
      return
    }
    if (msg.sendStatus !== 2) {
      p.reason = 'echo_pending'
      if (!readback && msg.sendStatus === 1 && unique === p.unique) {
        p.candidate = nativeId
        this.confirm(p)
      }
      return
    }
    if (p.matches ? !p.matches(msg) : textOf(msg) !== p.text) {
      p.reason = 'echo_mismatch'
      return
    }
    p.echo = nativeId
    p.sequence = decimal(msg.msgSeq)
    p.time = time
    p.clockSkew = skew
    p.readback = readback
    this.confirm(p)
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
    if (!p.accepted || !p.live()) return
    if (p.echo) return p.finish({ outcome: 'confirmed', data: {
      nativeId: p.echo, selfEcho: true, nativePeerId: p.peer.nativePeerId,
      ...(p.readback ? {readback:true} : {}), ...(p.clockSkew ? {clockSkew:true} : {}),
      peer: p.peer, senderUin: p.account, time: p.time, ...(p.sequence ? {sequence:p.sequence} : {})
    } })
    if (!p.candidate || !p.lookup || p.poll || p.end-Date.now() <= 500) return
    // Exactly one read-only check. A missing, stale or ambiguous record
    // cannot replace the normal callback and must never trigger a resend.
    p.poll = setTimeout(async()=>{
      if (!p.live()) return
      const id = p.candidate
      try {
        const msg = await p.lookup(id)
        if (msg && p.live() && p.candidate === id && decimal(msg.msgId) === id)
          this.observeSend(p,msg,route(msg),id,Number(msg.msgTime),true)
      } catch {} // Keep listening until the original deadline.
    },500)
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
        clearTimeout(p.poll)
        if (this.pending.get(key) === p) this.pending.delete(key)
        resolve(result)
      }
      const p = { account, peer, text, sourceId, matches:structured?.matches, lookup:structured?.lookup,
        finish, end, since: Math.floor(Date.now()/1000),
        live: () => this.pending.get(key) === p && this.binding === binding &&
          this.identity() === account && Date.now() < end }
      const abort = reason => finish(!p.unique ? {outcome:'rejected'} : {outcome:'unknown',
        reason:reason || (!p.accepted ? 'native_pending' : p.reason || 'echo_missing')})
      const timer = setTimeout(()=>abort(), end - Date.now())
      this.pending.set(key, p)
      const issue = async () => {
        try {
          const unique = decimal(await this.service.generateMsgUniqueId(chatType, Date.now().toString()))
          if (!unique || !p.live()) return abort()
          p.unique = unique
          const ret = await this.service.sendMsg(unique, contact, elements, new Map())
          if (this.pending.get(key) !== p) return
          if (ret?.result !== 0) return abort('native_error')
          p.accepted = true
          this.confirm(p)
        } catch { abort('native_error') }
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
