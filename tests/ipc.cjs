'use strict'
const assert = require('node:assert/strict')
const { spawn, execFileSync } = require('node:child_process')
const { mkdtempSync, existsSync, rmdirSync } = require('node:fs')
const { createConnection } = require('node:net')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { encode, reader } = require('../bridge/ipc.cjs')
const binary = process.argv[2]
const dir = mkdtempSync('/tmp/ns-test-')
const env = { ...process.env, NS_RUN_DIR: dir }
const core = spawn(binary, ['serve'], { env, stdio: 'inherit' })
const status = () => JSON.parse(execFileSync(binary,['status'],{ env,encoding:'utf8' }))
async function until(condition) {
  for (let n=0;n<100;++n) {
    if (condition()) return
    await delay(30)
  }
  assert.fail('timed out')
}
async function main() {
  await until(() => existsSync(dir+'/admin.sock'))
  assert.equal(status().bridge,false)
  const bad = createConnection(dir+'/bridge.sock')
  bad.write(Buffer.from([0,16,0,1]))
  await once(bad,'close')
  const client = createConnection(dir+'/bridge.sock')
  const hello = encode({v:1,kind:'hello',clientBuild:'1.0',capabilities:['session.status','session.qr']})
  client.write(hello.subarray(0,3))
  let session
  client.on('data',reader(packet => {
    if (packet.kind === 'welcome') {
      session = packet.session
      client.write(encode({v:1,kind:'event',session,seq:1,name:'session.status',
        data:{state:'login',detail:'qr_ready'}}))
    } else {
      assert.equal(packet.name,'session.qr')
      client.write(encode({v:1,kind:'result',session,id:packet.id,outcome:'confirmed',data:{png:'mock'}}))
    }
  }))
  client.write(hello.subarray(3))
  await until(() => status().qrReady)
  const login = spawn(binary,['login'],{env})
  let data = ''
  login.stdout.on('data',buf => {data += buf})
  assert.equal((await once(login,'close'))[0],0)
  assert.equal(JSON.parse(data).png,'mock')
  client.write(encode({v:1,kind:'event',session,seq:3,name:'session.heartbeat',data:{}}))
  await once(client,'close')
  assert.equal(status().bridge,false)
}
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(async () => {
  core.kill('SIGTERM')
  if (core.exitCode === null) await once(core,'exit')
  rmdirSync(dir)
})
