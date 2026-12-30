'use strict'
const { decimal,listener } = require('./messages.cjs')

function uin(id) {
  const s = decimal(id)
  return s && BigInt(s) <= 9223372036854775807n ? s : ''
}

const uidOf = value => typeof value === 'string' && /^u_[A-Za-z0-9_-]{1,128}$/.test(value) ? value : ''
const label = value => typeof value === 'string' && value.length <= 256 ? value : ''
const contact = peer => ({chatType:peer.kind === 'group' ? 2 : 1, peerUid:peer.nativePeerId, guildId:''})
const rejected = () => ({outcome:'rejected'})
const unknown = () => ({outcome:'unknown'})

// Only use a keyed result for the requested identity. Never enumerate the group.
function byKey(response, ...keys) {
  if (!response || (typeof response.result === 'number' && response.result !== 0)) return
  const maps = response instanceof Map ? [response] : Object.values(response).filter(v => v instanceof Map)
  for (const map of maps) {
    for (const key of keys) if (key && map.has(key)) return map.get(key)
  }
}

// A short-lived, per-session UID association is distinct from member profile data.
// Only the native group service supplies current nicknames, cards and roles.
class Members {
  constructor(service, selfUid) {
    this.service = service
    this.selfUid = selfUid
    this.known = new Map()
    this.pending = new Set()
  }
  listen() {
    if (this.callbacks || typeof this.service?.addKernelGroupListener !== 'function') return
    const changed = (group,source,infos) => {
      for (const p of this.pending) {
        if (p.group !== uin(group)) continue
        const info = byKey(infos,p.uid,p.user) || byKey(source,p.uid,p.user)
        if (info) p.finish(info)
      }
    }
    const callbacks = listener({onMemberInfoChange:changed})
    this.service.addKernelGroupListener(callbacks)
    this.callbacks = callbacks
  }
  close() {
    this.closed = true
    if (this.callbacks) {
      try { this.service.removeKernelGroupListener(this.callbacks) } catch {}
    }
    for (const p of this.pending) p.finish()
    this.known.clear()
  }
  observe(user, uid) {
    if (this.closed || !uin(user) || !uidOf(uid)) return
    if (this.known.size >= 1024) this.known.delete(this.known.keys().next().value)
    this.known.set(user, uid)
  }
  async resolve(user, account) {
    const known = user === account ? uidOf(this.selfUid()) : this.known.get(user)
    if (known) return known
    const response = await this.service.getUidByUins([user])
    const found = byKey(response,user)
    const uid = uidOf(found) || uidOf(found?.uid)
    this.observe(user,uid)
    return uid
  }
  async lookup(group,uid,user,fresh,end) {
    // Some builds return just a request status. Register before invoking,
    // since the individual member update may arrive before the promise.
    this.listen()
    let resolve
    const result = new Promise(done=>{resolve=done})
    const p = {group,uid,user,finish:info=>{
      clearTimeout(timer)
      this.pending.delete(p)
      resolve(info)
    }}
    const timer = setTimeout(()=>p.finish(),Math.max(0,Math.min(3500,end-Date.now()-50)))
    this.pending.add(p)
    const fetch = async () => {
      const response = await this.service.getMemberInfo(group,[uid],fresh)
      if (!this.pending.has(p)) return
      if (typeof response?.result === 'number' && response.result !== 0) return p.finish()
      const info = byKey(response,uid,user)
      if (info) return p.finish(info)
      if (!fresh && typeof this.service.getMemberInfoCache === 'function') {
        const cached = byKey(await this.service.getMemberInfoCache(group,[uid]),uid,user)
        if (cached) return p.finish(cached)
      }
      if (!this.callbacks) p.finish()
    }
    fetch().catch(()=>p.finish())
    return result
  }
  async get(group, user, account, fresh, end) {
    this.detail = 'member_uid_missing'
    const uid = await this.resolve(user, account)
    if (!uid || this.closed || Date.now()>=end) return
    this.detail = 'member_lookup_failed'
    const info = await this.lookup(group,uid,user,fresh,end)
    if (!info) {
      this.detail = 'member_not_found'
      return
    }
    if ((uin(info.uin) && uin(info.uin) !== user) || (info.uid && info.uid !== uid)) {
      this.detail = 'member_identity_mismatch'
      return
    }
    const nickname = label(info.nick) || label(info.nickname)
    const card = label(info.cardName) || label(info.card)
    if (!nickname && !card) {
      this.detail = 'member_name_missing'
      return
    }
    const role = ({4:'owner',3:'admin',2:'member'})[info.role] || 'member'
    this.detail = ''
    return {uid, data:{groupUin:group,userUin:user,nickname,card,role,
      title:label(info.specialTitle),level:decimal(info.level)}}
  }
  async operator(uid, account) {
    if (!uidOf(uid)) return ''
    if (uid === uidOf(this.selfUid())) return account
    for (const [user, known] of this.known) if (uid === known) return user
    const info = byKey(await this.service.getUinByUids([uid]),uid)
    return uin(info) || uin(info?.uin)
  }
}

function replyId(element, records) {
  const r = element?.replyElement
  if (element?.elementType !== 7 || !r) return ''
  if (decimal(r.replayMsgId)) return decimal(r.replayMsgId)
  const sequence = decimal(r.replayMsgSeq)
  const matches = sequence && Array.isArray(records) ?
    records.filter(m => decimal(m?.msgSeq) === sequence && decimal(m.msgId)) : []
  if (matches.length === 1) return decimal(matches[0].msgId)
  return decimal(r.sourceMsgIdInRecords)
}

async function findMessage(service,peer,id) {
  const result = await service.getMsgsByMsgId(contact(peer),[id])
  if (typeof result?.result === 'number' && result.result !== 0) return
  const messages = result?.msgList
  if (!Array.isArray(messages)) return
  return messages.find(m => decimal(m.msgId) === id && m.peerUid === peer.nativePeerId &&
    m.chatType === contact(peer).chatType)
}

function quote(source) {
  const id = decimal(source?.msgId), seq = decimal(source?.msgSeq)
  const uid = uidOf(source?.senderUid)
  if (!id || !seq || !uid || revocation(source)) return
  return {elementType:7,elementId:'',replyElement:{
    replayMsgId:id,replayMsgSeq:seq,senderUid:uid,senderUidStr:uid
  }}
}

function revocation(msg) {
  for (const elem of Array.isArray(msg?.elements) ? msg.elements : []) {
    const data = elem?.grayTipElement?.revokeElement
    if (data) return data
  }
  if (msg?.isRecalled === true || decimal(msg?.recallTime)) return {}
}

module.exports = {Members,uin,uidOf,label,contact,findMessage,quote,replyId,revocation,rejected,unknown}
