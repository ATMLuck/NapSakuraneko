'use strict'
// Explicit integration target. This container must not have QQ or a QQ profile.
const assert = require('node:assert/strict')
const { createConnection } = require('node:net')
const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const WebSocket = require('ws')
const { reader, encode } = require('../../bridge/ipc.cjs')

const binary = process.argv[2]
const url = 'ws://astrbot:6199/ws'
const self = '91001', user = '91002', group = '91003'
const dir = fs.mkdtempSync('/tmp/ns-astrbot-')
const env = { ...process.env, NS_RUN_DIR:dir }
const text = text => ({ kind:'text', text })

function rejectAuth(token, expected) {
  return new Promise((resolve,reject) => {
    const headers = { 'X-Client-Role':'Universal', 'X-Self-ID':self }
    if (token) headers.Authorization = 'Bearer ' + token
    const socket = new WebSocket(url,{headers,handshakeTimeout:4000})
    socket.on('error',reject)
    socket.once('open',()=>{socket.close();reject(Error('Expected auth rejection'))})
    socket.once('unexpected-response',(_,reply)=>{
      reply.resume()
      console.log('HTTP',reply.statusCode,'on invalid authentication')
      if (reply.statusCode === expected) resolve()
      else reject(Error('Unexpected auth response'))
    })
  })
}

async function run() {
  await rejectAuth('',401)
  await rejectAuth('intentionally-invalid',403)
  const config = {configVersion:1, account:{expectedUin:self},storage:{database:dir+'/state.db'},
    network:{websocketClients:[{enable:true,name:'astrbot',url,tokenFile:'/run/secrets/onebot_token',
      heartInterval:500,reconnectInterval:300,reconnectMaxInterval:2000}]}}
  fs.writeFileSync(dir+'/config', JSON.stringify(config))
  const child = spawn(binary,['serve','--config',dir+'/config'],{env,stdio:'inherit'})
  let socket, seq=0, session, profile=0, stranger=0, sends=0, current
  const emit = frame => socket.write(encode({v:1,session,...frame}))
  const event = (name,data)=>emit({kind:'event',seq:++seq,name,data})
  const online = ()=>event('session.status',{state:'online',uin:self})
  const timeout = async (predicate, label) => {
    for (let i=0;i<160;++i) {
      if (predicate()) return
      if (child.exitCode!==null) throw Error('core exited')
      await delay(100)
    }
    throw Error('Timed out waiting for '+label)
  }
  function reply(packet) {
    if (!session) {
      assert.equal(packet.kind,'welcome')
      session = packet.session
      return online()
    }
    assert.equal(packet.session,session)
    const ack = (data,outcome='confirmed')=>emit({kind:'result',id:packet.id,data,outcome})
    if (packet.name === 'member.get') {
      assert.deepEqual(packet.data,{userUin:self,groupUin:group,noCache:false})
      if (++profile === 1) return ack({...packet.data,nickname:'Test'})
      return ack({},'rejected')
    }
    if (packet.name === 'user.get') {
      ++stranger
      assert.equal(packet.data.userUin,self)
      return ack({userUin:self,nickname:'Test'})
    }
    assert.equal(packet.name,'message.send')
    assert.deepEqual(packet.data.peer,current)
    assert.deepEqual(packet.data.segments,[text('NS-C OK')])
    ack({nativeId:'900719925474099'+(++sends)})
    console.log(current.kind,'fixed reply',sends)
  }
  let timer
  try {
    await timeout(()=>fs.existsSync(dir+'/bridge.sock'),'bridge')
    socket = createConnection(dir+'/bridge.sock')
    socket.on('data',reader(reply))
    emit({kind:'hello',clientBuild:'test',bridgeBuild:'simulator',
      capabilities:['session.status','message.receive','message.send','member.get','user.get']})
    await timeout(()=>!!session,'welcome')
    timer = setInterval(online,3000)
    const status = () => JSON.parse(execFileSync(binary,['status'],{env,encoding:'utf8'}))
    await timeout(()=>status().ready && status().heartbeatsQueued > 0,'ready and heartbeat')
    for (const [index,kind] of ['private','group','group'].entries()) {
      current = {kind,targetUin:kind==='private'?user:group}
      const segments = kind==='private' ? [text('/nsc')] : [{kind:'mention',uin:self},text(' /nsc')]
      const data = {senderUin:user,peer:current,nativeId:'800719925474099'+index,
        time:Math.floor(Date.now()/1000),segments}
      event('message.receive',data)
      event('message.receive',data)
      await timeout(()=>sends===index+1,kind+' reply')
      await delay(600)
      assert.equal(sends,index+1)
    }
    assert.deepEqual([profile,stranger,sends],[2,1,3])
    const result = status()
    assert.equal(result.memberQueries,2)
    assert.equal(result.memberFailures,1)
    console.log('PASS: private, group, member fallback, duplicate suppression')
  } finally {
    clearInterval(timer)
    socket?.destroy()
    if (child.exitCode===null) {
      child.kill('SIGTERM')
      await once(child,'exit')
    }
  }
}

run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}))
