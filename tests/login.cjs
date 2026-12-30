'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {once} = require('node:events')
const {spawn,execFile} = require('node:child_process')
const execute = require('node:util').promisify(execFile)
const {WebSocketServer} = require('ws')
const {connect} = require('../bridge/ipc.cjs')
const {connection} = require('../bridge/connection.cjs')
const {until,self,user} = require('./client_fixture.cjs')

async function run() {
  const session = code => ({getMSFService:()=>({getMsfStatus:()=>code})})
  const up = ()=>({ext:[{internal:false}]})
  assert.equal((await connection(session(1),up)).state,undefined)
  assert.equal((await connection(session(1),()=>({lo:[{internal:true}]}))).detail,'network_down')
  assert.equal((await connection(session(Promise.resolve(2)),up)).detail,'msf_offline')
  assert.equal((await connection({},up)).detail,'msf_unavailable')
  assert.equal((await connection(session('1'),up)).detail,'msf_unavailable')

  const dir = fs.mkdtempSync('/tmp/ns-login-')
  const server = new WebSocketServer({host:'127.0.0.1',port:0})
  await once(server,'listening')
  fs.writeFileSync(dir+'/token','login-test-secret')
  const cfg = {configVersion:1,account:{expectedUin:self},access:{},storage:{database:dir+'/db'},
    network:{websocketClients:[{enable:true,name:'test',url:'ws://127.0.0.1:'+server.address().port+'/ws',
      tokenFile:dir+'/token',heartInterval:80,reconnectInterval:50,reconnectMaxInterval:250}]}}
  fs.writeFileSync(dir+'/config',JSON.stringify(cfg))
  const env={...process.env,NS_RUN_DIR:dir,NS_CLIENT_SETUP:'login',NS_QQ_CLIENT:'1'}
  const bin=process.argv[2]
  const cli=async (...args)=>(await execute(bin,args,{env})).stdout
  const doctor=async ()=>JSON.parse(await cli('doctor','--json'))
  const core=spawn(bin,['serve','--config',dir+'/config'],{env,stdio:'inherit'})
  let ws,clients=0,emit,live={state:'login',detail:'qr_ready'},socket,finishCapture
  const frames=[],beats=[],calls=[]
  server.on('connection',s=>{
    ws=s
    ++clients
    s.on('message',bytes=>{
      const f=JSON.parse(bytes.toString())
      if (f.meta_event_type==='heartbeat') beats.push(f.status)
      else if (!f.meta_event_type) frames.push(f)
    })
  })
  const update=data=>{ live=data;emit('session.status',live) }
  const online={state:'online',uin:self,features:{'image.send':true},msf:1}
  const login=detail=>update({state:'login',detail})
  const attach=()=>connect('bad-secret-version',{
    client(binding,event){
      assert.deepEqual(binding,{account:self,privateUins:[],groupUins:[],allowAllPrivate:false,allowAllGroups:false})
      emit=event
    },
    status:()=>live,
    request({name}){
      calls.push(name)
      if(name==='session.qr') return new Promise(resolve=>{finishCapture=resolve})
      return {outcome:'confirmed'}
    },
    close(){}
  },()=>{},dir+'/bridge.sock')
  try {
    await until(()=>fs.existsSync(dir+'/admin.sock'),'admin')
    assert.equal((await doctor()).reason,'disconnected')
    await assert.rejects(cli('status','--online'),{code:3})
    socket=attach()
    await until(async()=>(await doctor()).qrReady,'login page')
    assert.equal((await doctor()).access.loginOnly,true)
    assert.equal((await doctor()).identity,'unverified')
    assert.equal((await doctor()).clientVersion,'')
    assert.equal(clients,0)
    assert(!(await cli('login')).includes('png'))
    await assert.rejects(cli('login','--terminal'),{code:2})
    await assert.rejects(cli('continue-login'),{code:1})
    const stale=assert.rejects(cli('login','--viewer'),e=>e.code===1 && !e.stdout.includes('old-qr'))
    await until(()=>finishCapture,'capture')
    login('qr_expired')
    login('qr_ready')
    finishCapture({outcome:'confirmed',data:{png:'old-qr'}})
    await stale
    login('qr_expired')
    assert.equal((await doctor()).canRefresh,true)
    await cli('refresh-login')
    login('quick_login')
    await cli('continue-login')
    assert.deepEqual(calls,['session.qr','session.refresh','session.continue'])
    const waiting=cli('login','--wait')
    update(online)
    await waiting
    await until(()=>beats.length,'heartbeat')
    assert.deepEqual(beats.at(-1),{online:true,good:false})
    const d=await doctor()
    assert.equal(d.reason,'no_conversations')
    assert.equal(d.wsState,'connected')
    assert.equal(d.identity,'matched')
    assert(d.lastHeartbeatAt>0 && d.heartbeatsWritten>0 && d.directories.runtime.private)
    assert.equal(d.capabilities['image.send'],true)
    assert(!JSON.stringify(d).includes('secret') && !JSON.stringify(d).includes(self))
    await cli('status','--online')
    await assert.rejects(cli('status','--ready'),{code:3})
    ws.send(JSON.stringify({action:'send_private_msg',params:{user_id:user,message:'denied'}}))
    await until(()=>frames.length,'rejected send')
    assert.equal(frames.shift().retcode,1200)
    update({state:'offline',detail:'msf_offline',msf:2})
    await until(()=>beats.at(-1).online===false,'offline heartbeat')
    assert.equal((await doctor()).capabilities['image.send'],false)
    update({state:'offline',detail:'network_down'})
    await until(async()=>(await doctor()).wsState==='waiting_qq','interface down')
    update({...online,features:{}})
    await until(()=>clients===2,'restored WS')
    const restored=await doctor()
    assert.equal(restored.qqDisconnects,1)
    assert.equal(restored.qqRecoveries,1)
    assert.equal(restored.capabilities['image.send'],false)
    assert.equal(restored.lastOfflineReason,'msf_offline')
    assert(restored.wsGeneration>d.wsGeneration && restored.qqEpoch>d.qqEpoch)
    socket.destroy()
    await until(async()=>!(await doctor()).bridge,'bridge gone')
    socket=attach()
    await until(async()=>(await doctor()).online,'new bridge')
    update({state:'online',uin:user,detail:'secret-detail',msf:99999})
    await until(async()=>(await doctor()).identity==='mismatch','identity mismatch')
    const wrong=await doctor()
    assert(!wrong.online && !wrong.ready && !wrong.wsGeneration && !wrong.detail && wrong.msfState===-1)
    assert.equal(wrong.bridgeGeneration,2)
    assert.equal(calls.length,3)
  } finally {
    socket?.destroy()
    ws?.terminate()
    core.kill('SIGTERM')
    if(core.exitCode===null) await once(core,'exit')
    server.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
