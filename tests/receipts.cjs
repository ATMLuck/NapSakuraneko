'use strict'
// No QQ, sockets or real timers. Advance the client clock independently of QQ's timestamps.
const assert = require('node:assert/strict')
const { ClientMessages, clientScope } = require('../bridge/client.cjs')

async function scenario(test) {
  const original = {now:Date.now, setTimeout, clearTimeout}
  let now = 1800000000000, callbacks, identity = '101'
  const timers = new Map(), calls = [], lookups = []
  Date.now = () => now
  global.setTimeout = (fn,ms) => {
    const handle = {at:now + Math.max(ms,0)}
    timers.set(handle,fn)
    return handle
  }
  global.clearTimeout = handle => timers.delete(handle)
  const flush = () => new Promise(resolve=>setImmediate(resolve))
  async function advance(ms) {
    await flush()
    const end = now+ms
    for (;;) {
      const first = [...timers.keys()].sort((a,b)=>a.at-b.at)[0]
      if (!first || first.at>end) break
      const fn = timers.get(first)
      timers.delete(first)
      now = first.at
      fn()
      await flush()
    }
    now = end
    await flush()
  }
  const peer = {kind:'private',targetUin:'102',nativePeerId:'u_102'}
  const service = {
    addKernelMsgListener(cb) { callbacks=cb },
    removeKernelMsgListener(cb) { assert.equal(cb,callbacks) },
    generateMsgUniqueId() { return String(8100000000000000000n+BigInt(calls.length)) },
    sendMsg(msgUniqueId,contact,elements) {
      calls.push({msgUniqueId,chatType:contact.chatType,peerUid:contact.peerUid,
        peerUin:peer.targetUin,msgTime:String(Math.floor(now/1000)),senderUin:'101',elements,
        msgId:String(8200000000000000000n+BigInt(calls.length)),msgSeq:'33',sendStatus:2})
      return service.result ?? {result:0}
    },
    getMsgsByMsgId(contact,ids) {
      lookups.push({contact,ids})
      return service.records
    }
  }
  const client = new ClientMessages(service,()=>identity,()=> 'u_101')
  const scope = clientScope({account:'101',allowAllPrivate:false,allowAllGroups:false,
    privateUins:['102'],groupUins:['103']})
  const incoming = []
  client.subscribe(scope,(...args)=>incoming.push(args))
  function send(timeoutMs=15000, extra={}) {
    return client.request({name:'message.send',timeoutMs,...extra,
      data:{peer,segments:[{kind:'text',text:'same'}]}})
  }
  const echo = (overrides={},i=calls.length-1) => callbacks.onMsgInfoListUpdate([{...calls[i],...overrides}])
  try {
    await test({send,client,calls,callbacks,incoming,echo,service,advance,lookups,
      changeAccount(){identity='104'}})
    assert.equal(client.pending.size,0)
    assert.equal(timers.size,0)
  } finally {
    client.close()
    Date.now = original.now
    global.setTimeout = original.setTimeout
    global.clearTimeout = original.clearTimeout
  }
}

async function run() {
  for (const [limit,wait] of [[15000,13000],[22000,21000]]) {
    await scenario(async({send,advance,echo,calls})=>{
      const result = send(limit)
      await advance(wait)
      echo()
      assert.equal((await result).outcome,'confirmed','valid self echo within sendTimeoutMs')
      assert.equal(calls.length,1)
    })
  }
  await scenario(async({send,advance,echo,callbacks,calls,incoming})=>{
    const sent = send()
    await advance(0)
    const msgTime=String(Date.now()/1000-1)
    callbacks.onRecvMsg([{...calls[0],msgTime,senderUin:'102'}])
    assert.equal(incoming.length,0)
    echo({msgTime})
    await advance(15000)
    const result=await sent
    assert.equal(result.outcome,'confirmed')
    assert.equal(result.data.clockSkew,true)
    assert.equal(result.data.time,Number(msgTime))
  })

  // A missing terminal update may be recovered from exactly one native row.
  await scenario(async({send,advance,calls,echo,lookups,service})=>{
    const sent=send()
    await advance(0)
    const row=calls[0]
    service.records={result:0,msgList:[row]}
    echo({sendStatus:1})
    echo({sendStatus:1})
    await advance(500)
    const result=await sent
    assert.equal(result.outcome,'confirmed')
    assert.equal(result.data.nativeId,row.msgId)
    assert.equal(result.data.readback,true)
    assert.equal(calls.length,1)
    assert.deepEqual(lookups,[{contact:{chatType:1,peerUid:'u_102',guildId:''},ids:[row.msgId]}])
  })
  for (const bad of [
    {peerUid:'u_103'},{peerUin:'103'},{senderUin:'102'},{msgId:'1'},{msgUniqueId:'3'},
    {isRecalled:true},{sendStatus:1},{elements:[]},{msgTime:'10'}
  ]) {
    await scenario(async({send,advance,calls,echo,lookups,service})=>{
      const sent=send(1200)
      await advance(0)
      service.records={result:0,msgList:[{...calls[0],...bad}]}
      echo({sendStatus:1})
      await advance(1200)
      assert.equal((await sent).outcome,'unknown')
      assert.equal(lookups.length,1)
      assert.equal(calls.length,1)
    })
  }
  // An accepted callback wins against pending reads. A late lookup never
  // completes the next, identical send in the same conversation.
  await scenario(async({send,advance,calls,echo,lookups,service})=>{
    let resolve
    service.records=new Promise(done=>{resolve=done})
    const first=send()
    await advance(0)
    echo({sendStatus:1})
    await advance(501)
    echo()
    assert.equal((await first).outcome,'confirmed')
    const second=send(1000)
    await advance(0)
    resolve({result:0,msgList:[calls[0]]})
    echo({},0)
    await advance(1000)
    assert.deepEqual(await second,{outcome:'unknown',reason:'echo_missing'})
    assert.equal(lookups.length,1)
    assert.equal(calls.length,2)
  })
  await scenario(async({send,advance,echo,service})=>{
    let accept
    service.result=new Promise(done=>{accept=done})
    const result=send()
    await advance(10)
    echo()
    await advance(10)
    accept({result:0})
    assert.equal((await result).outcome,'confirmed')
  })
  await scenario(async({send,advance,echo,service})=>{
    service.result=new Promise(()=>{})
    const result=send(600)
    await advance(0)
    echo()
    await advance(600)
    assert.deepEqual(await result,{outcome:'unknown',reason:'native_pending'})
  })
  await scenario(async({send,advance,echo,service,calls})=>{
    service.result={result:1}
    const result=send()
    await advance(0)
    echo()
    assert.deepEqual(await result,{outcome:'unknown',reason:'native_error'})
    assert.equal(calls.length,1)
  })
  for (const [bad,reason] of [
    [{msgTime:'1799999969'},'echo_invalid_time'],[{msgTime:'1800000031'},'echo_invalid_time'],
    [{elements:[]},'echo_mismatch'],[{sendStatus:1},'echo_pending'],
    [{msgUniqueId:'9007199254740993'},'echo_missing'],[{peerUid:'u_103'},'echo_missing']
  ]) {
    await scenario(async({send,advance,echo,calls})=>{
      const sent=send(250)
      await advance(0)
      echo(bad)
      await advance(250)
      echo()
      assert.deepEqual(await sent,{outcome:'unknown',reason})
      assert.equal(calls.length,1)
    })
  }
  await scenario(async({send,advance,echo,calls,lookups,changeAccount})=>{
    const sent=send(2000)
    await advance(0)
    echo({sendStatus:1})
    changeAccount()
    echo()
    await advance(2000)
    assert.equal((await sent).outcome,'unknown')
    assert.equal(calls.length,1)
    assert.equal(lookups.length,0)
  })
  await scenario(async({send,advance,echo,calls,client,lookups})=>{
    const sent=send()
    await advance(0)
    echo({sendStatus:1})
    client.close()
    await advance(15000)
    assert.equal((await sent).outcome,'unknown')
    assert.equal(calls.length,1)
    assert.equal(lookups.length,0)
  })
  await scenario(async({send,advance,echo,calls})=>{
    assert.equal((await send(15000,{deadlineUnixMs:Date.now()+50})).outcome,'rejected')
    assert.equal(calls.length,0)
    const sent=send(15000,{deadlineUnixMs:Date.now()+400})
    await advance(301)
    echo()
    assert.equal((await sent).outcome,'unknown')
    assert.equal(calls.length,1)
  })
  // Reproduce the two skewed E4 replies with identical text. Neither an old
  // send ID nor a mismatched element may exploit the relaxed timestamp check.
  await scenario(async({send,advance,echo,calls,client})=>{
    const first=send()
    await advance(0)
    echo({msgTime:'1799999999'})
    assert.equal((await first).data.clockSkew,true)
    const second=send()
    await advance(0)
    echo({msgTime:'1799999999'},0)
    echo({msgTime:'1799999999',elements:[]})
    echo({msgTime:'1799999999',peerUid:'u_other'})
    assert.equal(client.pending.size,1)
    echo({msgTime:'1799999999'})
    const ack=await second
    assert.equal(ack.data.nativeId,calls[1].msgId)
    assert.equal(ack.data.clockSkew,true)
    assert.equal(calls.length,2)
  })
  // Unique ID generation can finish after expiry. No mutation is permitted.
  await scenario(async({send,advance,calls,service})=>{
    let resolve
    service.generateMsgUniqueId=()=>new Promise(done=>{resolve=done})
    const result=send(300)
    await advance(301)
    resolve('123')
    await advance(1)
    assert.equal((await result).outcome,'rejected')
    assert.equal(calls.length,0)
  })
}
// An unresolved promise alone would let Node exit successfully.
const guard=setTimeout(()=>{throw Error('receipt test stalled')},5000)
run().catch(error=>{ console.error(error); process.exitCode = 1 }).finally(()=>clearTimeout(guard))
