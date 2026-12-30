'use strict'
// Native service double + real bridge IPC & C++ core + local OneBot test server.
const assert = require('node:assert/strict')
const { spawn, execFile } = require('node:child_process')
const runFile = require('node:util').promisify(execFile)
const { once } = require('node:events')
const { createConnection } = require('node:net')
const fs = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const { WebSocketServer } = require('ws')
const { connect, encode } = require('../bridge/ipc.cjs')
const { Messages, marker } = require('../bridge/messages.cjs')
const binary = process.argv[2]
const account = '101', direct = '102', group = '103'
const text = (content, data={}) => ({ elementType:1,textElement:{content,...data} })
const mention = text('@test',{atType:2,atUid:account,atNtUid:'self'})
function incoming(isGroup, id, elements) {
  return {msgId:id, senderUin:direct, peerUin:isGroup?group:direct, peerUid:isGroup?group:'private-uid',
    chatType:isGroup?2:1,msgTime:String(Math.floor(Date.now()/1000)),elements}
}
const command = text(' /nsc')
for (const head of [text('@test'),text('@all',{atType:1,atUid:account}),
  text('@wrong',{atType:2,atUid:'104',atNtUid:'self'}),
  text('@wrong',{atType:2,atUid:account,atNtUid:'other'})]) {
  assert.equal(marker(incoming(true,'1',[head,command]),{account},'self'),null)
}
assert.equal(marker(incoming(true,'1',[mention,mention,command]),{account},'self'),null)
assert.equal(marker(incoming(true,'1',[mention,text(' /nsc 1')]),{account},'self'),null)
assert.equal(marker(incoming(true,'1',[text('@test',{atType:2,atNtUid:'self'}),command]),
  {account},'self')[0].uin,account)

async function run() {
  const dir = fs.mkdtempSync('/tmp/ns-trial-')
  const env = {...process.env, NS_RUN_DIR:dir}
  const server = new WebSocketServer({host:'127.0.0.1',port:0})
  await once(server,'listening')
  let app, received=0, callbacks, sends=0, emit, connected=0
  const frames = []
  server.on('connection',socket=>{
    app = socket
    socket.on('message',bytes=>{
      const j = JSON.parse(bytes.toString())
      if (j.meta_event_type === 'lifecycle') ++connected
      else if (!j.meta_event_type) frames.push(j)
    })
  })
  const config = {configVersion:1,account:{expectedUin:account},trial:{privateUin:direct,groupUin:group},
    storage:{database:dir+'/state.db'},network:{websocketClients:[{enable:true,name:'local',
      url:'ws://127.0.0.1:'+server.address().port+'/ws',tokenFile:dir+'/token',
      heartInterval:100,reconnectInterval:50,reconnectMaxInterval:100}]}}
  fs.writeFileSync(dir+'/config',JSON.stringify(config))
  fs.writeFileSync(dir+'/token','placeholder')
  const cli = async (...args)=>JSON.parse((await runFile(binary,args,{env,encoding:'utf8'})).stdout)
  const child = spawn(binary,['serve','--config',dir+'/config'],{env,stdio:'inherit'})
  async function wait(test) {
    for (let i=0;i<250;++i) {
      if (test()) return
      await delay(10)
    }
    throw Error('Timed out: '+String(test))
  }
  const next = async ()=>{ await wait(()=>frames.length); return frames.shift() }
  const send = async (isGroup,message='NS-C OK')=>{
    const params = isGroup?{group_id:group}:{user_id:direct}
    app.send(JSON.stringify({action:'send_msg',echo:++received,params:{...params,message}}))
    const result = await next()
    assert.equal(result.echo,received)
    return result.retcode
  }
  const messages = new Messages({
    addKernelMsgListener(cb) { callbacks=cb },
    removeKernelMsgListener() {},
    generateMsgUniqueId() { return String(1000+sends) },
    sendMsg(msgUniqueId,contact,elements) {
      assert.equal(contact.peerUid,sends?'103':'private-uid')
      const echo = {...incoming(!!sends,String(2000+sends),elements),msgUniqueId,sendStatus:2,senderUin:account}
      ++sends
      callbacks.onMsgInfoListUpdate([echo,echo])
      return {result:0}
    }
  },()=>account,()=>'self')
  let live = {state:'login',detail:'quick_login'}
  try {
    await wait(()=>fs.existsSync(dir+'/bridge.sock'))
    for (const bridgeBuild of ['stage-a','simulator']) {
      const client = createConnection(dir+'/bridge.sock')
      client.write(encode({v:1,kind:'hello',bridgeBuild,capabilities:['session.status']}))
      await once(client,'close')
    }
    connect('test',{
      trial(binding,event) {
        assert.deepEqual(binding,{account,private:direct,group})
        emit = event
        messages.subscribe(binding,event)
      },
      status:()=>live,
      request(q) {
        if (q.name === 'session.continue') return {outcome:'confirmed'}
        if (q.name === 'session.qr') return {outcome:'confirmed',data:{png:'synthetic'}}
        assert.equal(q.name,'message.send')
        return messages.send({...q.data,account},q.timeoutMs)
      },
      close:()=>messages.close()
    },()=>{},dir+'/bridge.sock')
    await wait(()=>emit)
    await delay(50)
    assert.equal((await cli('status')).state,'login')
    assert.equal((await cli('status')).qrReady,false)
    assert.equal(connected,0)
    assert.equal((await cli('continue-login')).outcome,'confirmed')
    live = {state:'login',detail:'qr_ready'}
    emit('session.status',live)
    assert.equal((await cli('status')).qrReady,true)
    assert.equal((await cli('login','--viewer')).png,'synthetic')
    live = {state:'online',uin:account}
    emit('session.status',live)
    await wait(()=>connected===1)
    assert.equal(await send(false),1200)
    const one = incoming(false,'9007199254740993',[text('/nsc')])
    callbacks.onRecvMsg([{...one,peerUin:'104'},one,one])
    assert.equal((await next()).message_type,'private')
    assert.equal(await send(false,'other'),1200)
    assert.equal(await send(true),1200)
    assert.equal(await send(false),0)
    assert.equal(await send(false),1200)
    const two = incoming(true,'9007199254740994',[mention,command])
    callbacks.onRecvMsg([two])
    const event = await next()
    assert.deepEqual(event.message[0],{type:'at',data:{qq:account}})
    app.terminate()
    await wait(()=>connected===2)
    assert.equal(await send(true),1200)
    callbacks.onRecvMsg([two,{...two,msgId:'9007199254740995'}])
    assert.equal((await next()).message_type,'group')
    assert.equal(await send(true),0)
    assert.equal(await send(true),1200)
    assert.equal(sends,2)
    const result = await cli('status')
    assert.equal(result.ready,true)
    assert.deepEqual(result.private,{reported:1,send:'confirmed'})
    assert.deepEqual(result.group,{reported:2,send:'confirmed'})
    emit('session.status',{state:'online',uin:'999'})
    await once(app,'close')
    assert.equal((await cli('status')).state,'mismatch')
  } finally {
    if (child.exitCode===null) {
      child.kill('SIGTERM')
      await once(child,'exit')
    }
    server.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
