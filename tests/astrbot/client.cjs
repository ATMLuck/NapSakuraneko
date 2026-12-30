'use strict'
// Run explicitly on the dedicated AstrBot network, with no QQ or QQ volume.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { start,until,user,group,message,text,at } = require('../client_fixture.cjs')
const dir=fs.mkdtempSync('/tmp/ns-client-astrbot-')

async function run() {
  const app=await start(process.argv[2],dir,'ws://astrbot:6199/ws',
    {privateUins:[user],groupUins:[group]},'/run/secrets/onebot_token','interactive')
  try {
    await until(async()=>(await app.cli('status')).heartbeatsQueued>0,'connection')
    for (const [i,label] of ['p1','p2','g1'].entries()) {
      const isGroup=label==='g1'
      const target=isGroup?group:user
      const elements=isGroup?[at,text(' /nsd '+label)]:[text('/nsd '+label)]
      const marker=message(target,100+i,elements)
      app.receive(marker,marker)
      await until(async()=>(await app.cli('status')).messages.confirmed===i+1,label,15000)
      assert.equal(app.sent[i].content,'NS-D '+label)
      assert.equal(app.sent[i].target,target)
    }
    const result=await app.cli('doctor')
    assert.deepEqual(result.messages,{reported:3,duplicates:3,confirmed:3,unknown:0,rejected:0})
    assert.equal(result.memberFailures,1)
    assert.equal(app.sent.length,3)
    console.log('PASS: AstrBot, consecutive direct replies, group mention, duplicate suppression')
  } finally { await app.close() }
}

run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}))
