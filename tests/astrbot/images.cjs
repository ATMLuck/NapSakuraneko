'use strict'
// Dedicated AstrBot container and synthetic native QQ service. No real QQ session.
const fs=require('node:fs')
const assert=require('node:assert/strict')
const {start,until,other,group,message}=require('../client_fixture.cjs')
const {png,image}=require('../image_fixture.cjs')
const dir=fs.mkdtempSync('/tmp/ns-astrbot-images-')
async function run() {
  const app=await start(process.argv[2],dir,'ws://astrbot:6199/ws',
    {privateUins:[other],groupUins:[group]},'/run/secrets/onebot_token','images')
  const doctor=()=>app.cli('doctor')
  try {
    assert.equal((await doctor()).access.images,true)
    for (const [i,target] of [other,group].entries()) {
      const part=image(dir,i+10,png(256+i,128))
      const msg=message(target,i+100,[part])
      app.receive(msg,msg)
      await until(async()=>(await doctor()).images.confirmed===i+1,'AstrBot image '+i,15000)
      assert.equal(app.sent[i].target,target)
      assert.equal(app.sent[i].elements.length,1)
      assert.equal(app.sent[i].elements[0].picElement.md5HexStr,part.picElement.md5HexStr)
    }
    assert.equal(app.sent.length,2)
    assert.equal((await doctor()).images.failed,0)
    console.log('PASS: real AstrBot image resolution and identical private/group responses via mock QQ')
  } catch(e) {
    const {messages,images}=await doctor()
    console.error({messages,images})
    throw e
  } finally {await app.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}))
