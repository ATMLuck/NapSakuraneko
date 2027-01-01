'use strict'
// Only the dedicated webui-test image runs this peer. Commands arrive on stdin,
// never via HTTP. No QQ installation, real accounts or login material.
const assert = require('node:assert/strict')
const {spawn, execFile} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const {createInterface} = require('node:readline')
const {WebSocketServer} = require('ws')
const {connect} = require('../bridge/ipc.cjs')
const {self, user, until} = require('./client_fixture.cjs')
const {marks} = require('./qr_fixture.cjs')

async function main() {
  process.umask(0o077)
  const dir = fs.mkdtempSync('/tmp/ns-browser-')
  const ws = new WebSocketServer({host:'127.0.0.1', port:0})
  await once(ws, 'listening')
  const cfg = {
    configVersion:2, account:{expectedUin:''}, access:{}, storage:{database:dir+'/state.db'},
    webui:{listen:'0.0.0.0', port:6960, logQrCode:false},
    network:{websocketClients:[{enable:true, name:'mock', tokenFile:'',
      url:'ws://127.0.0.1:'+ws.address().port+'/ws', heartInterval:500}]}
  }
  const env = {...process.env, NS_UPDATES_OFFLINE:'1', NS_RUN_DIR:dir, NS_QQ_CLIENT:'1', NS_CLIENT_SETUP:'managed'}
  const bin = process.argv[2]
  let child, peer, scope, report, current, emit, variant=false, reset=false, quick=0, refreshed=0
  let expectsConnection=false
  function login(detail) { current = {state:'login', detail}; report?.() }
  function attach(detail) {
    login(detail)
    reset = false
    scope = undefined
    peer = connect('3.2.36-000', {
      client(rule,event) { scope = rule; emit = event },
      observe(fn) { report = fn },
      status() { return current.state==='online' && scope.pending ? {...current, pending:true} : current },
      request({name}) {
        if (name==='session.qr') return {outcome:'confirmed', data:{png:marks(variant)}}
        if (name==='session.continue') { quick++; login('confirm_phone') }
        else if (name==='session.refresh') { refreshed++; variant=true; login('qr_ready') }
        else return {outcome:'rejected'}
        return {outcome:'confirmed'}
      },
      close() { report = null }
    }, value => {reset=value}, dir+'/bridge.sock')
  }
  async function stop() {
    if (child && child.exitCode===null && !child.signalCode) {
      child.kill('SIGTERM')
      await once(child, 'exit')
    }
    peer?.destroy()
    report = null
  }
  async function start(detail) {
    // Only a restart activates a saved token or reset.
    const overlay=dir+'/webui-config.json'
    expectsConnection=fs.existsSync(overlay) && Boolean(JSON.parse(fs.readFileSync(overlay)).tokenId)
    fs.writeFileSync(dir+'/config', JSON.stringify(cfg))
    child = spawn(bin, ['serve','--config',dir+'/config'], {env,stdio:['ignore','pipe','inherit']})
    let listening=false
    child.stdout.on('data', data=>{ if(data.includes('WebUI http')) listening=true })
    await until(()=>listening,'WebUI')
    await assert.rejects(require('node:util').promisify(execFile)(bin,['login','--viewer'],{env}),
      e=>e.code===1 && e.stdout.trim()==='{"error":"webui_required"}')
    attach(detail)
    await until(()=>scope,'IPC')
  }
  try {
    const input = createInterface({input:process.stdin})
    for await (const line of input) {
      if (!child) {
        assert.match(line,/^[a-f0-9]{32}$/)
        fs.writeFileSync('/run/secrets/webui_setup_code',line)
        await start('qr_ready')
      } else if (line==='restart' || line==='shutdown') {
        await until(()=>child.exitCode !== null,'controlled exit')
        assert.equal(child.exitCode,line==='restart'?76:0)
        if (line==='restart') await start('quick_login')
      } else if (line==='preview') {
        emit('message.receive',{peer:{kind:'group',targetUin:'1234',nativePeerId:'1234'},
          senderUin:user,nativeId:'browser-preview',time:Math.floor(Date.now()/1000),
          segments:[{kind:'text',text:'<img src=x> 🌸'+'a'.repeat(160)}]})
      } else if (line==='locked') {
        await stop()
        cfg.account.expectedUin=self
        await start('quick_login')
      } else if (line==='online' || line==='mismatch') {
        current={state:'online',msf:1,uin:line==='online'?self:user,detail:'main_window'}
        await report()
        if (line==='online') {
          await until(()=>scope.account===self && ws.clients.size===(expectsConnection ? 1 : 0),'binding')
        }
      } else if (line==='reset') {
        await until(()=>reset && !ws.clients.size,'reset')
        assert.equal(quick,1)
        assert.equal(refreshed,1)
        attach('qr_ready')
        await until(()=>scope?.pending,'new login')
      } else if (line==='qr_expired' || line==='confirm_phone') login(line)
      else throw Error('Unknown test command')
      console.log('ok')
    }
  } finally {
    await stop()
    ws.close()
  }
}
main().catch(e=>{console.error('Browser test fixture failed:',e.name); process.exit(1)})
