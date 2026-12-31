'use strict'
// Synthetic identities, local HTTP/WS, registration marks only. Never emit auth material on failure.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const {once} = require('node:events')
const {spawn,execFile} = require('node:child_process')
const {randomBytes} = require('node:crypto')
const {setTimeout:delay} = require('node:timers/promises')
const {WebSocketServer} = require('ws')
const {connect} = require('../bridge/ipc.cjs')
const {until,self,user} = require('./client_fixture.cjs')
const {png} = require('./image_fixture.cjs')
const run = require('node:util').promisify(execFile)
const secret = ()=>randomBytes(20).toString('hex')
const host = '127.0.0.1'
const bin = process.argv[2]
const prefix = '/api/v1/'

function moduleAt(x,y,extra) {
  if(x<0 || y<0 || x>=41 || y>=41) return false
  const i=x>=34 ? x-34 : x,j=y>=34 ? y-34 : y
  const finder=i<7 && j<7 && (x<7 || y<7) && Math.max(Math.abs(i-3),Math.abs(j-3))!==2
  const timing=x===6 && !(y%2) && y>=8 && y<33 || y===6 && !(x%2) && x>=8 && x<33
  return finder || timing || (x>8 && y>8 && (x*7+y*11+(extra?1:0))%13<6)
}
function marks(extra) {
  return png(196,196,6,(a,b)=>moduleAt(Math.floor((a-16)/4),Math.floor((b-16)/4),extra)
    ? 0 : 255).toString('base64')
}
function verifyGrid(logs,extra) {
  const lines=logs.slice(logs.lastIndexOf('[NapSakuraneko] QR-BEGIN ')).split('\n')
  const stamp=lines[0].split(' ')[2]
  assert(/^[0-9]+$/.test(stamp) && lines[26].startsWith('[NapSakuraneko] QR-END '+stamp+' '))
  for(let row=0;row<25;++row) {
    const line=lines[row+1]
    assert.equal(line.length,49)
    for(let col=0;col<49;++col) {
      const mask=' ▀▄█'.indexOf(line[col])
      assert(mask>=0)
      for(let k=0;k<2;++k)
        assert.equal(Boolean(mask & (1<<k)),moduleAt(col-4,2*row+k-4,extra))
    }
  }
}
async function main() {
  const temp=net.createServer().listen(0,host)
  await once(temp,'listening')
  const port=temp.address().port
  const ws=new WebSocketServer({port:0,host})
  await once(ws,'listening')
  temp.close()
  const identities=[],frames=[]
  ws.on('connection',(client,req)=>{
    identities.push(req.headers['x-self-id'])
    client.on('message',bytes=>frames.push(JSON.parse(bytes.toString())))
  })
  const dir=fs.mkdtempSync('/tmp/ns-web-')
  const env={...process.env,NS_RUN_DIR:dir,NS_QQ_CLIENT:'1',NS_CLIENT_SETUP:'file'}
  const cfg={configVersion:2,account:{expectedUin:''},access:{},storage:{database:dir+'/state.db'},
    network:{websocketClients:[{enable:true,name:'test',url:'ws://127.0.0.1:'+ws.address().port+'/ws',
      tokenFile:dir+'/token',heartInterval:80,reconnectInterval:50,reconnectMaxInterval:250}]},
    webui:{listen:host,port,staticDir:dir+'/static'}}
  const token=secret(), username='test_admin', password=secret(), replacement=secret()
  fs.writeFileSync(dir+'/token',token)
  fs.mkdirSync(dir+'/static')
  fs.writeFileSync(dir+'/static/index.html','<main>fixture</main>')
  fs.symlinkSync(dir+'/token',dir+'/static/bad.js')
  let child,logs='',cookie='',csrf='',bridge,live,emit,reset,scope,holdCapture,denyQuick=false
  let picture=marks(false)
  const calls=[]
  const login=detail=>({state:'login',detail})
  const online=uin=>({state:'online',uin,msf:1,detail:'main_window'})
  function update(status) {
    live=status
    emit('session.status',status)
  }
  async function attach(initial) {
    live=initial
    reset=false
    scope=undefined
    bridge=connect('3.2.36-000',{
      client(rule,event) { scope=rule;emit=event },
      status:()=>live.state==='online' && scope.pending ? {...live,pending:true} : live,
      request({name}){
        calls.push(name)
        if(name==='session.qr' && holdCapture) return new Promise(resolve=>{ holdCapture=resolve })
        if(name==='session.qr') return {outcome:'confirmed',data:{png:picture}}
        if(name==='session.continue' && denyQuick) return {outcome:'rejected'}
        if(name==='session.refresh') {picture=marks(true);update(login('qr_ready'))}
        return {outcome:'confirmed'}
      },
      close(){}
    },value=>{reset=value},dir+'/bridge.sock')
    await until(()=>scope,'bridge welcome')
  }
  async function request(method,path,code,body,headers={}) {
    const data=body===undefined ? '' : typeof body==='string' ? body : JSON.stringify(body)
    const req=http.request({host,port,path,method,agent:false,headers:{
      Cookie:cookie,'X-NS-CSRF':csrf,'Content-Type':'application/json','Content-Length':Buffer.byteLength(data),...headers}})
    req.end(data)
    const [res]=await once(req,'response')
    let out=''
    for await(const chunk of res) out+=chunk
    assert.equal(res.statusCode,code,method+' '+path)
    assert.equal(res.headers['cache-control'],'no-store')
    assert.equal(res.headers['x-frame-options'],'DENY')
    assert(res.headers['content-security-policy'].includes("frame-ancestors 'none'"))
    if(code===429) assert(Number(res.headers['retry-after'])>0)
    if(method==='HEAD' || !res.headers['content-type'].startsWith('application/json')) return out
    const result=JSON.parse(out)
    if(res.headers['set-cookie']) {
      const line=res.headers['set-cookie'][0]
      assert(line.includes('HttpOnly') && line.includes('SameSite=Strict'))
      if(headers['X-Forwarded-Proto']) assert(line.includes('; Secure'))
      cookie=line.split(';')[0]
      csrf=result.csrfToken
    }
    return result
  }
  const get=(path,code=200,headers)=>request('GET',prefix+path,code,undefined,headers)
  const post=(path,body={},code=200,headers)=>request('POST',prefix+path,code,body,headers)
  const ready=async test=>until(async()=>test(await get('status')),'status')
  const qrCount=()=>logs.split('[NapSakuraneko] QR-END ').length-1
  async function start() {
    logs=''
    fs.writeFileSync(dir+'/config',JSON.stringify(cfg))
    child=spawn(bin,['serve','--config',dir+'/config'],{env,stdio:['ignore','pipe','inherit']})
    child.stdout.setEncoding('utf8').on('data',chunk=>{logs+=chunk})
    await until(()=>logs.includes('WebUI '),'HTTP start')
    assert.equal((logs.match(/WebUI https?:/g)||[]).length,1)
  }
  async function stop() {
    if(child && child.exitCode===null && !child.signalCode) {
      child.kill('SIGTERM')
      const [code]=await once(child,'exit')
      assert.equal(code,0)
    }
    bridge?.destroy()
    assert(![token,password,replacement,picture,'\x1b','data:image/'].some(s=>logs.includes(s)))
  }
  try {
    await start()
    assert(logs.includes('http://127.0.0.1:'+port+'/'))
    const setupCode=logs.match(/setup code: ([a-f0-9-]+)/)?.[1]
    assert(setupCode?.length===35)
    assert.deepEqual(await request('GET','/healthz',200),{live:true})
    assert.equal(await request('GET','/console',200),'<main>fixture</main>')
    assert.equal(await request('HEAD','/',200),'')
    await request('GET','/../token',400)
    await request('GET','/%2e%2e/token',400)
    await request('GET','/bad.js',404)
    await request('POST','/console',405)
    await get('status',401)
    await get('doctor',401)
    await get('qq/login/qr',401)
    await post('qq/unbind',{password},401)
    await post('auth/setup',{setupCode,username,password},415,{'Content-Type':'text/plain'})
    await post('auth/setup',{setupCode,username,password},403,{Origin:'https://other.invalid'})
    await post('auth/setup','{"username":"test","username":"test"}',400)
    await post('auth/setup',{username,setupCode,password:'短密码'},400)
    await post('auth/login','x'.repeat(8193),413)
    await post('auth/login',{username,password},409)
    assert.equal((await get('auth/state')).initialized,false)
    await post('auth/setup',{setupCode:secret(),username,password},403)
    const auth=await post('auth/setup',{setupCode,username,password})
    assert(auth.authenticated && auth.initialized && auth.csrfToken.length===64)
    assert.deepEqual(await get('auth/state'),auth)
    await post('auth/setup',{setupCode,username,password},403)
    await post('auth/logout',{},403,{'X-NS-CSRF':'bogus'})
    await post('qq/login/continue',{},403,{'X-NS-CSRF':''})
    await post('qq/login/password',{},404)
    await post('qq/login/sms',{},404)
    await post('qq/unbind',{password},409)
    await post('qq/login/continue',{},409)
    await get('unknown',404)
    const original=cookie
    await post('auth/login',{username,password},200,{'X-Forwarded-Proto':'https',Cookie:''})
    assert(original!==cookie)
    await post('auth/password',{currentPassword:password,newPassword:replacement})
    await get('status',401,{Cookie:original})
    await get('status',401)
    await post('auth/login',{username,password},403)
    await post('auth/login',{username,password:replacement})
    await attach(login('qr_ready'))
    assert(scope.pending && scope.account==='')
    await ready(s=>s.identity==='unbound' && !s.boundUin && !s.accountLocked && !s.ready && s.qrReady)
    await until(()=>qrCount()===1,'printed marks')
    verifyGrid(logs,false)
    assert((await get('qq/login/qr')).pngDataUrl==='data:image/png;base64,'+picture)
    await assert.rejects(run(bin,['login','--viewer'],{env}),
      e=>e.code===1 && e.stdout.trim()==='{"error":"webui_required"}')
    await post('qq/login/refresh',{},409)
    update(live)
    await until(()=>calls.filter(n=>n==='session.qr').length>=2,'second capture')
    assert.equal(qrCount(),1)
    update(login('qr_expired'))
    await ready(s=>s.canRefresh)
    await until(()=>logs.includes('QR-EXPIRED '),'expiry marker')
    assert(!(await get('qq/login/qr')).pngDataUrl)
    await post('qq/login/refresh')
    await until(()=>qrCount()===2,'refreshed marks')
    verifyGrid(logs,true)
    assert.equal(identities.length,0)
    update({...online(self),pending:true})
    await until(()=>scope.account===self,'binding')
    update(online(self))
    await ready(s=>s.online && s.boundUin===self && s.wsGeneration)
    await until(()=>logs.includes('QQ-ONLINE '),'online marker')
    await until(()=>frames.some(f=>f.meta_event_type==='lifecycle'),'online connect')
    assert.equal(identities[0],self)
    assert.equal(String(frames[0].self_id),self)
    assert(!JSON.stringify(await get('doctor')).includes(self))
    assert(!JSON.stringify(await get('status')).includes('png'))
    const previous=cookie
    await stop()
    assert(!fs.readFileSync(dir+'/state.db').includes(replacement))
    cfg.webui.logQrCode=false
    cfg.webui.publicUrl='https://example.invalid/'
    await start()
    assert(!logs.includes('setup code') && logs.includes(cfg.webui.publicUrl))
    await get('status',401,{Cookie:previous})
    await post('auth/login',{username,password:replacement})
    await ready(s=>s.boundUin===self && !s.online)
    await attach(login('quick_login'))
    await ready(s=>s.canContinue)
    assert.equal(scope.account,self)
    await post('qq/login/continue')
    assert.equal(calls.filter(c=>c==='session.continue').length,1)
    update(online(user))
    await ready(s=>s.identity==='mismatch' && !s.wsGeneration && !s.ready && s.boundUin===self)
    update(online(self))
    await ready(s=>s.online && s.wsGeneration)
    await post('qq/unbind',{password},403)
    await post('qq/unbind',{password:replacement})
    await until(()=>reset && ws.clients.size===0,'reset closes old connections')
    await ready(s=>!s.online && !s.boundUin && !s.wsGeneration)
    await stop()
    await start()
    await post('auth/login',{username,password:replacement})
    await attach(online(self))
    await ready(s=>s.identity==='mismatch' && !s.boundUin)
    update(login('quick_login'))
    await ready(s=>s.canContinue)
    denyQuick=true
    await post('qq/login/continue',{},409)
    update({...online(self),pending:true})
    await ready(s=>s.identity==='mismatch' && !s.boundUin)
    update(login('qr_ready'))
    await ready(s=>s.qrReady)
    holdCapture=true
    const stale=get('qq/login/qr',409)
    await until(()=>typeof holdCapture==='function','in-flight QR')
    update(login('qr_expired'))
    update(login('qr_ready'))
    holdCapture({outcome:'confirmed',data:{png:picture}})
    holdCapture=null
    assert.equal((await stale).error,'qr_unavailable')
    assert((await get('qq/login/qr')).pngDataUrl)
    await delay(700)
    assert.equal(qrCount(),0)
    update({...online(user),pending:true,msf:2})
    await ready(s=>s.identity==='mismatch' && !s.boundUin && !s.wsGeneration)
    update(login('qr_ready'))
    await ready(s=>s.qrReady)
    update({...online(user),pending:true})
    await until(()=>scope.account===user,'new binding')
    update(online(user))
    await ready(s=>s.wsGeneration && s.boundUin===user)
    assert.deepEqual(identities,[self,self,user])
    await stop()
    cfg.account.expectedUin=user
    await start()
    await post('auth/login',{username,password:replacement})
    assert((await get('status')).accountLocked)
    assert.equal((await post('qq/unbind',{password:replacement},403)).error,'account_locked')
    await post('auth/logout')
    await get('status',401)
    for(let i=0;i<5;++i) await post('auth/login',{username,password},403)
    assert.equal((await post('auth/login',{username,password:replacement},429)).error,'rate_limited')
  } finally {
    await stop()
    ws.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
main().catch(e=>{console.error(e.stack.split('\n').filter(s=>!s.includes('ns_session')).slice(0,8).join('\n'));process.exitCode=1})
