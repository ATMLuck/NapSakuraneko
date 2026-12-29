'use strict'
const assert = require('node:assert/strict')
const { reader, encode } = require('../bridge/ipc.cjs')
const { decimal, Messages } = require('../bridge/messages.cjs')
const { sessionProvider } = require('../bridge/session.cjs')
const startup = { getSessionIdList: () => new Map([['nt','current'],['gpro','unrelated']]) }
const sdk = {
  NodeIQQNTStartupSessionWrapper: { create: () => startup },
  NodeIQQNTWrapperSession: { getNTWrapperSession: id => id }
}
const current = sessionProvider(sdk)
assert.equal(current(), undefined)
assert.equal(sdk.NodeIQQNTStartupSessionWrapper.create(), startup)
assert.equal(current(), 'current')
const frames = []
const receive = reader(v => frames.push(v))
const one = encode({ test: '猫' })
receive(one.subarray(0,2))
receive(Buffer.concat([one.subarray(2),one]))
assert.deepEqual(frames, [{ test: '猫' }, { test: '猫' }])
for (const bytes of [[0,0,0,0], [0,16,0,1], [0,0,0,1,255], [0,0,0,2,91,93]])
  assert.throws(() => reader(()=>{})(Buffer.from(bytes)))
assert.equal(decimal(9007199254740992),'')
assert.equal(decimal('9007199254740993'),'9007199254740993')

async function verify(kind) {
  let callbacks, sent = 0, incoming
  const direct = kind === 'private'
  const binding = { account: '101', private: '102', group: '103' }
  const source = {
    msgId: '9007199254740993', senderUin: '102', peerUin: binding[kind],
    peerUid: direct ? 'uid' : '103', chatType: direct ? 1 : 2, msgTime: String(Math.floor(Date.now()/1000)),
    elements: [{ elementType: 1, textElement: { content: 'NS-A' } }]
  }
  const service = {
    addKernelMsgListener(cb) { callbacks = cb },
    removeKernelMsgListener(cb) { assert.equal(cb, callbacks) },
    generateMsgUniqueId() { return '4242' },
    sendMsg(msgUniqueId, contact, elements) {
      ++sent
      assert.equal(contact.peerUid, source.peerUid)
      const echo = { ...source, msgUniqueId, msgId: '9007199254740994',
                     senderUin: binding.account, sendStatus: 2, elements }
      callbacks.onMsgInfoListUpdate([{ ...echo, msgUniqueId: 'invalid' }])
      callbacks.onMsgInfoListUpdate([echo])
      return { result: 0 }
    }
  }
  const adapter = new Messages(service, () => binding.account)
  assert.equal(callbacks, undefined)
  assert.equal(adapter.subscribe(binding, (name, data) => {
    assert.equal(name, 'message.receive')
    assert(!incoming)
    incoming = data
  }).outcome, 'confirmed')
  callbacks.onRecvMsg([{ ...source, peerUin: '104' }, { ...source, senderUin: '101' }])
  assert(!incoming)
  callbacks.onRecvMsg([source, source])
  assert.equal(incoming.nativeId,source.msgId)
  const request = { account: binding.account, peer: incoming.peer, sourceId: incoming.nativeId,
    segments: [{ kind: 'text', text: direct ? 'NapSakuraneko 私聊测试' : 'NapSakuraneko 群聊测试' }] }
  assert.equal((await adapter.send({ ...request, account:'104' })).outcome,'rejected')
  assert.equal((await adapter.send({ ...request, sourceId:'106' })).outcome,'rejected')
  assert.equal((await adapter.send(request)).outcome,'confirmed')
  assert.equal((await adapter.send(request)).outcome,'rejected')
  assert.equal(sent,1)
  adapter.close()
}

Promise.all([verify('private'), verify('group')]).catch(err => { console.error(err); process.exitCode = 1 })
