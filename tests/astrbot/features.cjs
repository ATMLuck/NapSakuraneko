'use strict'
// Dedicated test instance, synthetic QQ interface. No login or QQ data volume.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const { start,until,self,other,group,uid,message,text,at } = require('../client_fixture.cjs')
const dir=fs.mkdtempSync('/tmp/ns-astrbot-features-')

async function run() {
  const app=await start(process.argv[2],dir,'ws://astrbot:6199/ws',
    {privateUins:[other],groupUins:[group]},'/run/secrets/onebot_token','features')
  const doctor=()=>app.cli('doctor')
  try {
    await until(async()=>(await doctor()).ready,'connection')
    assert.equal((await doctor()).access.features,true)
    const info=message(group,51,[at,text(' /nsx info')])
    app.receive(info)
    await until(()=>app.queries.some(q=>q.key===uid(self)&&q.fresh) &&
      app.queries.some(q=>q.key===uid(other)&&q.fresh),'members',12000)
    for (const [i,label] of ['at','quote','quote','recall'].entries()) {
      const g=i!==1
      const source=message(g?group:other,52+i,g?[at,text(' /nsx '+label)]:[text('/nsx '+label)])
      app.receive(source,source)
      await until(async()=>(await doctor()).messages.confirmed===i+1,label,15000)
      const {elements,content,target}=app.sent[i]
      assert.equal(target,g?group:other)
      if (label==='at') assert.equal(elements[0].textElement.atNtUid,uid(other))
      if (label==='quote') assert.equal(elements[0].replyElement.replayMsgId,source.msgId)
      if (label==='recall') assert.equal(content,'NS-D RECALL')
    }
    await until(async()=>(await doctor()).recalls.confirmed===1,'recall',15000)
    const result=await doctor()
    assert.equal(app.sent.length,4)
    assert.deepEqual(app.removed,[app.sent[3].echo.msgId])
    assert.equal(result.memberFailures,0)
    assert.deepEqual(result.recalls,{confirmed:1,unknown:0,failed:0,notices:1})
    console.log('PASS: AstrBot member lookup, mention, private and group replies, single self recall')
  } catch(e) {
    const {messages,recalls,memberQueries,memberFailures}=await doctor()
    console.error({messages,recalls,memberQueries,memberFailures})
    throw e
  } finally { await app.close() }
}

run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}))
