'use strict'
const { decimal, Messages } = require('./messages.cjs')

function uin(id) {
  const s = decimal(id)
  return s && BigInt(s) <= 9223372036854775807n ? s : ''
}

// The core sends fully resolved access settings. Missing fields never imply all.
function clientScope(rule) {
  if (typeof rule?.account !== 'string' || !uin(rule.account)) throw new Error('Missing account')
  function targets(all, list) {
    if (typeof all !== 'boolean' || !Array.isArray(list) || (all && list.length) ||
        list.some(v => typeof v !== 'string' || !uin(v))) throw new Error('Invalid access')
    return {all, ids:new Set(list)}
  }
  return {account:rule.account, private:targets(rule.allowAllPrivate,rule.privateUins),
    group:targets(rule.allowAllGroups,rule.groupUins)}
}

function incomingParts(elements, group, account, uid) {
  if (!Array.isArray(elements) || !elements.length || elements.length > 1024) return
  const parts = []
  let bytes = 0
  for (const element of elements) {
    const t = element?.textElement
    if (element?.elementType !== 1 || !t) return
    if (!t.atType) {
      if (typeof t.content !== 'string' || t.content.includes('\0')) return
      bytes += Buffer.byteLength(t.content)
      if (bytes > 65536) return
      if (t.content.length) parts.push({kind:'text', text:t.content})
    } else {
      if (!group || t.atType !== 2) return
      const native = t.atNtUid && t.atNtUid !== '0' ? t.atNtUid : ''
      const target = uin(t.atUid) || (uid && native === uid ? account : '')
      if (!target || (native && uid && (native === uid) !== (target === account))) return
      parts.push({kind:'mention',uin:target})
    }
  }
  if (parts.length) return parts
}

class ClientMessages extends Messages {
  constructor(service, identity, uid) {
    super(service, identity)
    this.uid = uid
  }

  allowed(peer) {
    if (!this.binding || !peer || !['private','group'].includes(peer.kind) ||
        typeof peer.targetUin !== 'string' || !uin(peer.targetUin)) return false
    const {all,ids} = this.binding[peer.kind]
    if (!all && !ids.has(peer.targetUin)) return false
    if (peer.kind === 'group') return peer.nativePeerId === peer.targetUin
    return peer.targetUin !== this.binding.account && typeof peer.nativePeerId === 'string' &&
      /^[A-Za-z0-9_-]{1,256}$/.test(peer.nativePeerId) && peer.nativePeerId !== '0'
  }

  receive(msg, data) {
    const segments = incomingParts(msg.elements, data.peer.kind === 'group', this.binding.account, this.uid())
    if (!segments || !uin(data.senderUin)) return
    const label = value => typeof value === 'string' && value.length <= 256 ? value : ''
    this.event('message.receive', {...data,segments,nickname:label(msg.sendNickName),
      card:data.peer.kind === 'group' ? label(msg.sendMemberName) : ''})
  }

  async send({peer, account, segments}, timeoutMs) {
    if (!this.allowed(peer) || !Number.isSafeInteger(timeoutMs) || !Array.isArray(segments) ||
        !segments.length || segments.length > 1024 || segments.some(s =>
          s?.kind !== 'text' || typeof s.text !== 'string' || s.text.includes('\0')))
      return { outcome:'rejected' }
    const text = segments.map(s => s.text).join('')
    if (!text || Buffer.byteLength(text) > 65536) return { outcome:'rejected' }
    return this.dispatch(peer, account, text, Date.now() + Math.min(timeoutMs - 100, 12500))
  }
}

module.exports = { ClientMessages, clientScope, incomingParts }
