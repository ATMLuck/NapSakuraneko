'use strict'
// Loopback-only test peers. No QQ process, account, profile or remote endpoint.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createConnection } = require('node:net')
const { once } = require('node:events')
const { randomBytes } = require('node:crypto')
const { spawn, execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { WebSocketServer } = require('ws')
const { reader, encode } = require('../bridge/ipc.cjs')
const binary = process.argv[2]
const fixture = __dirname + '/fixtures/onebot11.jsonl'
const original = __dirname + '/../arch-docs/research/fixtures/onebot11.jsonl'
const read = path => fs.readFileSync(path, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line))
const steps = read(fs.existsSync(original) ? original : fixture)
assert.deepEqual(steps, read(fixture))

class Inbox {
  items = []
  waiters = []
  push(value) {
    if (this.waiters.length) this.waiters.shift()(value)
    else this.items.push(value)
  }
  async next(label) {
    if (this.items.length) return this.items.shift()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout: ' + label)), 5000)
      this.waiters.push(v => { clearTimeout(timer); resolve(v) })
    })
  }
}

async function mockBridge(dir) {
  const socket = createConnection(dir + '/bridge.sock')
  const requests = new Inbox()
  socket.on('data', reader(packet => requests.push(packet)))
  socket.write(encode({ v:1, kind:'hello', clientBuild:'test',
    capabilities:['session.status','session.info','member.get','user.get',
      'message.receive','message.send','message.recalled'] }))
  const welcome = await requests.next('welcome')
  assert.equal(welcome.kind, 'welcome')
  const session = welcome.session
  let seq = 0
  const event = (name,data) => socket.write(encode({v:1,kind:'event',session,seq:++seq,name,data}))
  const ack = (req,data,outcome='confirmed') =>
    socket.write(encode({v:1,kind:'result',session,id:req.id,outcome,data}))
  async function take(name) {
    const packet = await requests.next(name)
    assert.equal(packet.session,session)
    assert.equal(packet.kind,'request')
    assert.equal(packet.name,name)
    assert.ok(!('echo' in packet) && packet.timeoutMs > 0)
    return packet
  }
  const status = (uin='10001') => event('session.status',{state:'online',uin,nickname:'樱'})
  return {socket,event,status,take,ack,requests}
}

async function run(secure, wrongHost = false) {
  const dir = fs.mkdtempSync('/tmp/ns-ws-')
  const token = randomBytes(24).toString('hex')
  const env = {...process.env, NS_RUN_DIR:dir}
  let child, peer, server
  const connections = new Inbox(), tlsErrors = new Inbox()
  let attempts = 0
  try {
    if (secure) {
      const key = dir+'/key.pem', cert = dir+'/cert.pem'
      execFileSync('openssl',['req','-x509','-nodes','-newkey','rsa:2048','-keyout',key,'-out',cert,
        '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-days','1'],{stdio:'ignore'})
      env.SSL_CERT_FILE = cert
      server = require('node:https').createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)})
      server.on('tlsClientError', e => tlsErrors.push(e))
    } else server = require('node:http').createServer()
    const ws = new WebSocketServer({server,verifyClient({req}, done) {
      ++attempts
      assert.equal(req.url,'/ws')
      assert.equal(req.headers['x-client-role'],'Universal')
      assert.equal(req.headers['x-self-id'],'10001')
      if (secure) assert.equal(req.socket.servername,'localhost')
      assert.ok(req.headers.authorization === 'Bearer '+token)
      if (!secure && attempts === 1) return done(false,401)
      done(true)
    }})
    ws.on('connection', socket => {
      const frames = new Inbox(), beats = new Inbox()
      socket.on('message',(bytes,binaryFrame) => {
        assert.equal(binaryFrame,false)
        const frame = JSON.parse(bytes.toString())
        assert.ok(!('case' in frame) && !('direction' in frame))
        if (frame.meta_event_type === 'heartbeat') beats.push(frame)
        else frames.push(frame)
      })
      connections.push({socket,frames,beats,send:frame=>socket.send(JSON.stringify(frame))})
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const port = server.address().port
    const base = wrongHost ? 'wss://127.0.0.1' : secure ? 'wss://localhost' : 'ws://127.0.0.1'
    const config = {configVersion:1,account:{expectedUin:'10001'},storage:{database:dir+'/state.db'},
      network:{websocketClients:[{enable:true,name:'local',url:base+':'+port+'/ws',
        tokenFile:dir+'/token',heartInterval:100,reconnectInterval:25,reconnectMaxInterval:100}]},
      limits:{queryTimeoutMs:1500,sendTimeoutMs:1000,queueItems:12,maxFrameBytes:65536,queueBytes:131072}}
    fs.writeFileSync(dir+'/config', JSON.stringify(config))
    fs.writeFileSync(dir+'/token',token+'\n',{mode:0o600})
    const args = ['--config',dir+'/config']
    execFileSync(binary,['check-config',...args],{env})
    assert.ok(!fs.existsSync(dir+'/state.db'))
    child = spawn(binary,['serve',...args],{env,stdio:'inherit'})
    for (let i=0;i<200 && !fs.existsSync(dir+'/bridge.sock');++i) await delay(10)
    const wrong = await mockBridge(dir)
    wrong.status('11111')
    await once(wrong.socket,'close')
    assert.equal(attempts,0)
    peer = await mockBridge(dir)
    peer.status()
    if (wrongHost) {
      await tlsErrors.next('TLS hostname rejection')
      assert.equal(attempts,0)
      return
    }
    const app = await connections.next('WS connection')
    assert.equal(attempts,secure ? 1 : 2)
    if (secure) {
      assert.equal((await app.frames.next('WSS lifecycle')).sub_type,'connect')
      assert.equal((await app.beats.next('WSS heartbeat')).status.good,true)
      peer.status('11111')
      await once(app.socket,'close')
      return
    }
    await replay(app,peer)
    await faults(app,peer,connections)
    assert.equal(peer.requests.items.length,0)
  } finally {
    if (child && child.exitCode === null && !child.signalCode) {
      child.kill('SIGTERM')
      const [code] = await once(child,'exit')
      assert.equal(code,0)
    } else if (child) assert.fail('service exited unexpectedly')
    if (peer) peer.socket.destroy()
    if (server) server.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}

const privatePeer = {kind:'private',targetUin:'20001'}
const groupPeer = {kind:'group',targetUin:'30001'}
const native = n => '9123456789012345' + n
const text = text => ({kind:'text',text})
const direct = {peer:privatePeer,nativeId:native(101),time:1800000002,
  senderUin:'20001',nickname:'小林',segments:[text('/ping')]}
const group = {peer:groupPeer, senderUin:'20001', nickname:'小林',card:'林',role:'member'}
const incoming = {
  private:direct,
  group:{...group,nativeId:native(201),time:1800000010,segments:[{kind:'mention',uin:'10001'},text(' /ping')]},
  quote:{...group,nativeId:native(203),time:1800000014,segments:[{kind:'reply',nativeId:native(202)},text('收到了')]}
}

async function replay(app,peer) {
  const ids = new Map([[101,1],[102,2],[201,3],[202,4],[203,5],[103,6]])
  let events=0, actions=0, responses=0, login
  const pings = new Set()
  for (const row of steps) {
    const {case:name,direction,frame} = row
    if (direction === 'to_impl') {
      ++actions
      const request = structuredClone(frame)
      if (request.action === 'get_msg') request.params.message_id = ids.get(202)
      app.send(request)
      if (name === 'out_of_order' && request.action === 'get_login_info') login = await peer.take('session.info')
      if (request.action === 'get_group_member_info') {
        const q = await peer.take('member.get')
        assert.deepEqual(q.data,{groupUin:'30001',userUin:'10001',noCache:false})
        peer.ack(q,{...q.data,nickname:'樱',card:'樱助手',level:'1',joinTime:1799000000,lastSentTime:1799900000})
      }
      if (request.action.startsWith('send_') && name !== 'bad_params') {
        const q = await peer.take('message.send')
        assert.deepEqual(q.data.peer,name === 'group' ? groupPeer : privatePeer)
        if (name !== 'literal') assert.ok(pings.delete(name))
        assert.deepEqual(q.data.segments,[text(name === 'literal' ? '[CQ:at,qq=all] 原样保留' : 'pong')])
        const id = name === 'private' ? 102 : name === 'group' ? 202 : 103
        peer.ack(q,{nativeId:native(id),time:'1800000011',card:'樱助手',role:'member'})
      }
      continue
    }
    assert.equal(direction,'to_app')
    if (frame.post_type === 'message') peer.event('message.receive',incoming[name])
    const expected = structuredClone(frame)
    const actual = await (name === 'heartbeat' ? app.beats : app.frames).next(name)
    if (expected.post_type) {
      ++events
      if (expected.post_type === 'meta_event') {
        assert.ok(Math.abs(actual.time - Date.now()/1000) < 10)
        expected.time = actual.time
        if (name === 'heartbeat') expected.interval = 100
      } else {
        expected.message_id = ids.get(expected.message_id)
        if (name === 'quote') {
          expected.message[0].data.id = String(ids.get(202))
          expected.raw_message = '[CQ:reply,id='+ids.get(202)+']收到了'
        }
        // Only the test app recognizes /ping and permits the matching send action.
        if (actual.message.at(-1).data.text.trim() === '/ping') pings.add(name)
      }
    } else {
      ++responses
      if (expected.data?.message_id) expected.data.message_id = ids.get(expected.data.message_id)
      if (expected.data?.real_id) expected.data.real_id = ids.get(expected.data.real_id)
      if (expected.echo?.seq === 6) peer.ack(login,{uin:'10001',nickname:'樱'})
    }
    assert.deepEqual(actual,expected,name)
  }
  assert.deepEqual([steps.length,events,actions,responses,pings.size],[27,5,11,11,0])
}

async function faults(app,peer,connections) {
  const send = echo => ({action:'send_private_msg',params:{user_id:20001,message:'text'},echo})
  const get = (message_id,echo) => ({action:'get_msg',params:{message_id},echo})
  const next = () => app.frames.next('response')
  app.socket.send('{')
  assert.equal((await next()).retcode,1400)
  app.send({action:'get_version_info'})
  const version = await next()
  assert.equal(version.data.app_name,'NapSakuraneko')
  assert.equal(version.data.app_version,require('../vcpkg.json')['version-string'])
  assert.equal(version.data.protocol_version,'v11')
  peer.event('message.receive',direct)
  peer.event('message.receive',{...direct,senderUin:'10001',nativeId:native(102)})
  app.send({action:'send_group_msg',params:{group_id:30001,message:'[CQ:reply,id=1]no'},echo:false})
  assert.deepEqual(await next(),{status:'failed',retcode:1202,data:null,echo:false})
  app.send(send('one'))
  app.send(send('two'))
  const first = await peer.take('message.send')
  app.send({action:'get_stranger_info',params:{user_id:'20001',no_cache:true},echo:'query'})
  const query = await peer.take('user.get')
  assert.equal(query.data.noCache,true)
  peer.ack(query,{userUin:'20001',nickname:'小林'})
  assert.equal((await next()).echo,'query')
  assert.equal(peer.requests.items.length,0)
  peer.ack(first,{nativeId:native(501)})
  assert.equal((await next()).echo,'one')
  const second = await peer.take('message.send')
  peer.ack(second,{},'rejected')
  assert.equal((await next()).retcode,1200)
  app.send(send('late'))
  const late = await peer.take('message.send')
  assert.deepEqual(await next(),{status:'failed',retcode:1204,data:null,echo:'late'})
  peer.ack(late,{nativeId:native(502)})
  app.send(send('old'))
  const old = await peer.take('message.send')
  app.send(send('queued-on-old'))
  app.send({action:'get_status',echo:'barrier'})
  assert.equal((await next()).echo,'barrier')
  app.socket.terminate()
  app = await connections.next('reconnect')
  assert.equal((await next()).sub_type,'connect')
  peer.ack(old,{nativeId:native(503)})
  app.send(send('new'))
  const current = await peer.take('message.send')
  peer.event('message.receive',{...direct,senderUin:'10001',nativeId:native(504)})
  peer.ack(current,{nativeId:native(504)})
  const result = await next()
  assert.equal(result.echo,'new')
  assert.equal(result.data.message_id,9)
  app.send(get(8,'old-committed'))
  assert.equal((await next()).data.message_id,8)
  peer.event('message.recalled',{peer:privatePeer,nativeId:native(501)})
  peer.event('message.receive',{...direct,nativeId:native(510)})
  assert.equal((await next()).message_id,10)
  app.send(get(7,'withdrawn'))
  assert.equal((await next()).retcode,1202)

  // Keep requests in flight, fill the job budget, then finish them in reverse order.
  for (let i=0;i<11;++i) app.send({action:'get_login_info',echo:i})
  const pending = []
  for (let i=0;i<10;++i) pending.push(await peer.take('session.info'))
  assert.equal((await next()).retcode,1203)
  for (const item of pending.reverse()) peer.ack(item,{uin:'10001',nickname:'樱'})
  const echoes = new Set()
  for (let i=0;i<10;++i) echoes.add((await next()).echo)
  assert.equal(echoes.size,10)
  app.send({action:'send_group_msg',params:{group_id:30001,message:'[CQ:reply,id=4]ok'}})
  const quoted = await peer.take('message.send')
  assert.deepEqual(quoted.data.segments,[{kind:'reply',nativeId:native(202)},text('ok')])
  peer.ack(quoted,{nativeId:native(533),peer:privatePeer})
  assert.equal((await next()).retcode,1204)
  app.socket.send('x'.repeat(65537))
  app = await connections.next('oversized frame reconnect')
  assert.equal((await next()).sub_type,'connect')
  app.send(send('lost'))
  await peer.take('message.send')
  peer.socket.destroy()
  assert.equal((await next()).retcode,1204)
  app.send({action:'get_status'})
  assert.deepEqual((await next()).data,{online:false,good:false})
  app.send(send('offline'))
  assert.equal((await next()).retcode,1201)
}

run(false).then(()=>run(true)).then(()=>run(true,true)).catch(e => {console.error(e); process.exitCode=1})
