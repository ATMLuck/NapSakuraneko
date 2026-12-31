'use strict'
const { decimal, Messages } = require('./messages.cjs')
const { imagePart,picture,exportImages,md5 } = require('./images.cjs')

const { Members,uin,uidOf,label,contact,findMessage,quote,replyId,revocation,rejected,unknown } = require('./native.cjs')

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

function incomingParts(elements, group, account, uid, records) {
  if (!Array.isArray(elements) || !elements.length || elements.length > 1024) return
  const parts = []
  let bytes = 0, images = 0
  for (const element of elements) {
    if (element?.elementType === 2) {
      const image = imagePart(element)
      if (!image || ++images>9) return
      parts.push(image)
      continue
    }
    if (element?.elementType === 7 && !parts.length) {
      const id = replyId(element,records)
      const sequence = decimal(element.replyElement?.replayMsgSeq)
      const time = decimal(element.replyElement?.replyMsgTime)
      if (!id && !(sequence && time)) return
      parts.push({kind:'reply',nativeId:id,sequence,...(time ? {time} : {})})
      continue
    }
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

function echoMatches(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false
  return expected.every((e,i) => {
    const a = actual[i]
    if (a?.elementType !== e.elementType) return false
    if (e.picElement) return md5(a.picElement) === md5(e.picElement) &&
      decimal(a.picElement?.fileSize) === e.picElement.fileSize
    if (e.replyElement) {
      const r = a.replyElement
      return decimal(r?.replayMsgId) === e.replyElement.replayMsgId ||
        (decimal(r?.replayMsgSeq) === e.replyElement.replayMsgSeq &&
          (r.senderUidStr || r.senderUid) === e.replyElement.senderUid)
    }
    const t = a.textElement
    if (!t || t.atType !== e.textElement.atType) return false
    if (!t.atType) return t.content === e.textElement.content
    return (uin(t.atUid) === e.textElement.atUid || t.atNtUid === e.textElement.atNtUid) &&
      (!uin(t.atUid) || uin(t.atUid) === e.textElement.atUid) &&
      (!uidOf(t.atNtUid) || t.atNtUid === e.textElement.atNtUid)
  })
}

class ClientMessages extends Messages {
  constructor(service, identity, uid, groupService, media='/run/napsakuraneko/media',
              profile='/home/probe/.config/QQ') {
    super(service, identity)
    this.uid = uid
    this.media = media
    this.profile = profile
    this.members = new Members(groupService, uid)
    this.recalls = new Map()
    const members = typeof groupService?.getMemberInfo === 'function'
    const lookup = typeof service.getMsgsByMsgId === 'function'
    this.features = {'member.get':members,'mention.send':members,'reply.send':lookup,
      'image.receive':lookup && typeof service.downloadRichMedia === 'function','image.send':this.canSend,
      'message.recall':lookup && typeof service.recallMsg === 'function'}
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
    const segments = incomingParts(msg.elements, data.peer.kind === 'group', this.binding.account, this.uid(),msg.records)
    if (!segments || !uin(data.senderUin)) {
      if (msg.elements?.[0]?.replyElement) this.detail = 'reply_unparsed'
      if (msg.elements?.[0]?.picElement) this.detail = 'image_invalid'
      return
    }
    this.members.observe(data.senderUin,msg.senderUid)
    this.event('message.receive', {...data,segments,sequence:decimal(msg.msgSeq),nickname:label(msg.sendNickName),
      card:data.peer.kind === 'group' ? label(msg.sendMemberName) : ''})
  }

  async request({name,data,timeoutMs,deadlineUnixMs}) {
    const binding = this.binding
    if (!binding || this.identity() !== binding.account || !Number.isSafeInteger(timeoutMs) ||
        timeoutMs <= 100) return rejected()
    const media = name === 'image.receive' || data?.segments?.some?.(p=>p?.kind==='image')
    // The core has already charged queueing and preparation to this budget.
    // Don't start a fresh timeout after IPC and the asynchronous status check.
    const now = Date.now()
    const send = name === 'message.send'
    const limit = send || media ? 300000 : 12500
    let end = now + Math.min(timeoutMs - 100, limit)
    if (send && deadlineUnixMs !== undefined) {
      if (!Number.isSafeInteger(deadlineUnixMs)) return rejected()
      end = Math.min(end,deadlineUnixMs - 100)
      if (end <= now) return rejected()
    }
    const valid = () => Date.now() < end && binding === this.binding && binding.account === this.identity()
    // Native queries can outlive their caller. Recheck this deadline before every mutation.
    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(
      ()=>resolve(['member.get','image.receive'].includes(name) ? rejected() : unknown()),end-Date.now()+25) })
    try {
      return await Promise.race([this.perform(name,data,binding.account,end,valid),timeout])
    } finally { clearTimeout(timer) }
  }

  async perform(name,data,account,end,valid) {
    if (name === 'member.get') {
      const {groupUin:g,userUin:u,noCache} = data
      if (!this.features[name] || !uin(u) ||
          !this.allowed({kind:'group',targetUin:g,nativePeerId:g})) return rejected()
      const member = await this.members.get(g,u,account,noCache === true,end)
      return valid() && member ? {outcome:'confirmed',data:member.data} : rejected()
    }
    if (!this.allowed(data.peer)) return rejected()
    this.detail = ''
    if (name === 'image.receive' && this.features[name]) return exportImages(this,data,valid)
    if (name === 'message.send') return this.sendParts(data,account,end,valid)
    if (name === 'message.recall' && this.features[name]) return this.recall(data,account,end,valid)
    return rejected()
  }

  async sendParts({peer,segments},account,end,valid) {
    if (!Array.isArray(segments) || !segments.length || segments.length > 1024) return rejected()
    const elements = []
    let bytes = 0, sourceId, images = 0
    for (const part of segments) {
      if (!valid()) return rejected()
      if (part?.kind === 'image' && this.features['image.send']) {
        this.detail = 'image_upload'
        if (++images>9) return rejected()
        const element = await picture(part,this.media).catch(()=>undefined)
        if (!element) return rejected()
        elements.push(element)
        continue
      }
      if (part?.kind === 'reply' && !elements.length && this.features['reply.send']) {
        sourceId = decimal(part.nativeId)
        if (!sourceId) return rejected()
        this.detail = 'source_missing'
        const source = await findMessage(this.service,peer,sourceId).catch(()=>undefined)
        if (!source) return rejected()
        this.detail = 'source_invalid'
        const reply = quote(source)
        if (!reply) return rejected()
        elements.push(reply)
        this.detail = ''
        continue
      }
      const t = {atType:0,atUid:'',atNtUid:'',atTinyId:'',atChannelId:''}
      if (part?.kind === 'mention' && peer.kind === 'group' && this.features['mention.send'] && uin(part.uin)) {
        const member = await this.members.get(peer.targetUin,part.uin,account,false,end).catch(()=>undefined)
        if (!member) return rejected()
        t.content = '@' + (member.data.card || member.data.nickname)
        t.atType = 2
        t.atUid = part.uin
        t.atNtUid = member.uid
      } else if (part?.kind === 'text' && typeof part.text === 'string' && !part.text.includes('\0')) {
        t.content = part.text
      } else return rejected()
      bytes += Buffer.byteLength(t.content)
      if (bytes > 65536) return rejected()
      const prev = elements.at(-1)?.textElement
      if (!t.atType && prev?.atType === 0) prev.content += t.content
      else if (t.content.length) elements.push({elementType:1,elementId:'',textElement:t})
    }
    if ((!bytes && !images) || !valid()) return rejected()
    const matches = msg => {
      if (echoMatches(msg.elements,elements)) return true
      this.detail = images ? 'image_echo' : 'echo_mismatch'
      return false
    }
    // An add-send callback may identify the outgoing row before QQ publishes
    // a terminal update. Only read that exact row, never search by content.
    const lookup = typeof this.service.getMsgsByMsgId === 'function' ? async id => {
      const msg = await findMessage(this.service,peer,id)
      if (msg && !revocation(msg)) return msg
    } : undefined
    const result = await this.dispatch(peer,account,'',end,sourceId,{elements,matches,lookup})
    if (result.outcome === 'confirmed') this.detail = ''
    if (result.outcome === 'unknown' && !this.detail) this.detail = 'send_unconfirmed'
    return result
  }

  onRecall(msg,peer,nativeId) {
    const revoke = revocation(msg)
    if (!revoke) return false
    const binding = this.binding
    const key = peer.kind + ':' + peer.nativePeerId + ':' + nativeId
    const p = this.recalls.get(key)
    const operator = uin(revoke.operatorUin)
    const uid = uidOf(revoke.operatorUid)
    let reported = false
    const report = actor => {
      if (reported || binding !== this.binding || this.identity() !== binding.account) return
      reported = true
      const data = {peer,nativeId}
      if (actor) data.operatorUin = actor
      const sender = uin(revoke.senderUin)
      if (sender) data.senderUin = sender
      this.event('message.recalled',data)
      if (p && p.peer.targetUin === peer.targetUin && actor === binding.account) {
        p.observed = true
        p.confirm()
      }
    }
    if (operator) report(operator)
    else if (uid && uid === this.uid()) report(binding.account)
    else if (uid) {
      const timer = setTimeout(()=>report(''),750)
      this.members.operator(uid,binding.account).catch(()=>'').then(actor=>{
        clearTimeout(timer)
        report(actor)
      })
    } else report('')
    return true
  }

  async recall({peer,nativeId},account,end,valid) {
    if (!decimal(nativeId)) return rejected()
    this.detail = 'source_missing'
    const source = await findMessage(this.service,peer,nativeId).catch(()=>undefined)
    const key = peer.kind + ':' + peer.nativePeerId + ':' + nativeId
    if (!source || revocation(source) || uin(source.senderUin) !== account ||
        this.recalls.has(key) || !valid()) return rejected()
    this.detail = ''
    return new Promise(resolve => {
      let poll
      const finish = result => {
        clearTimeout(timer)
        clearTimeout(poll)
        if (this.recalls.get(key) === p) this.recalls.delete(key)
        resolve(result)
      }
      const abort = () => { this.detail = 'recall_unconfirmed'; finish(unknown()) }
      const timer = setTimeout(abort,end-Date.now())
      const p = {peer,abort,confirm:()=>{
        if (p.accepted && p.observed && valid()) finish({outcome:'confirmed',
          data:{peer,nativeId,operatorUin:account,observed:true}})
      }}
      this.recalls.set(key,p)
      const issue = async () => {
        const ret = await this.service.recallMsg(contact(peer),[nativeId])
        if (this.recalls.get(key) !== p) return
        if (ret?.result !== 0) return abort()
        p.accepted = true
        p.confirm()
        if (!p.observed) poll = setTimeout(async()=>{
          try {
            const msg = await findMessage(this.service,peer,nativeId)
            if (msg && valid() && this.recalls.get(key) === p) this.onRecall(msg,peer,nativeId)
          } catch {} // Still wait for a native callback. Never reissue recallMsg.
        },500)
      }
      issue().catch(abort)
    })
  }

  close() {
    for (const p of this.recalls.values()) p.abort()
    this.members.close()
    super.close()
  }
}

module.exports = { ClientMessages, clientScope, incomingParts }
