'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { once } = require('node:events')
const { WebSocketServer } = require('ws')
const { start,until,user,other,self,group,uid,message,text,at } = require('./client_fixture.cjs')
const { incomingParts,clientScope } = require('../bridge/client.cjs')
const binary=process.argv[2]
assert.throws(()=>clientScope({account:self}))
assert.equal(incomingParts([at],false,self,'self'),undefined)
assert.equal(incomingParts([at,{elementType:2}],true,self,'self'),undefined)
assert.equal(incomingParts([text('a'.repeat(65537))],false,self,'self'),undefined)
assert.deepEqual(incomingParts([text(' '),at,text('  text')],true,self,'self'),
  [{kind:'text',text:' '},{kind:'mention',uin:self},{kind:'text',text:'  text'}])

async function run() {
  const dir=fs.mkdtempSync('/tmp/ns-client-')
  fs.writeFileSync(dir+'/token','placeholder')
  const server=new WebSocketServer({host:'127.0.0.1',port:0})
  await once(server,'listening')
  const url='ws://127.0.0.1:'+server.address().port+'/ws'
  let socket,app,connections=0,seq=0
  const frames=[],events=[]
  server.on('connection',ws=>{
    socket=ws
    ws.on('message',bytes=>{
      const j=JSON.parse(bytes.toString())
      if (j.meta_event_type==='lifecycle') ++connections
      else if (j.post_type==='message') events.push(j)
      else if (!j.post_type) frames.push(j)
    })
  })
  const next = async list=>{
    await until(()=>list.length,'frame')
    return list.shift()
  }
  function action(name,params) {
    socket.send(JSON.stringify({action:name,params,echo:++seq}))
    return seq
  }
  function send(target,content,isGroup=false) {
    return action('send_msg',{[isGroup?'group_id':'user_id']:target,message:content,auto_escape:true,
      nativePeerId:'forged'})
  }
  async function check(echo,retcode=0) {
    const result=await next(frames)
    assert.equal(result.echo,echo)
    assert.equal(result.retcode,retcode)
    return result.data
  }
  try {
    app=await start(binary,dir,url)
    await until(()=>connections===1,'first WS')
    const diagnostic=await app.cli('doctor')
    assert.equal(diagnostic.ready,true)
    assert.equal(diagnostic.capabilities['mention.receive'],true)
    assert.equal(diagnostic.capabilities['message.recall'],false)
    assert.equal(diagnostic.access.privateCount,2)
    assert(!JSON.stringify(diagnostic).includes(user))
    await check(send(user,'no incoming yet'),1202)
    await check(send(group,'wrong kind'),1200)
    await check(send(self,'self'),1200)
    await check(send('90555','other group',true),1200)
    const first=message(user,'9007199254740993',[text(' a 🌸\n'),text(' [CQ:at,qq=all]')])
    app.receive(message('90555',2,[text('denied')]),{...first,senderUin:other},
      {...first,elements:[text('mixed'),{elementType:2}]},first,first)
    // A malformed or compromised adapter cannot bypass the core allowlist.
    app.emit('message.receive',{peer:{kind:'private',targetUin:'90555',nativePeerId:'u_90555'},
      senderUin:'90555',time:1,nativeId:'91',segments:[{kind:'text',text:'denied'}]})
    const direct=await next(events)
    assert.equal(direct.message_id,1)
    assert.deepEqual(direct.message.map(s=>s.data.text),[' a 🌸\n',' [CQ:at,qq=all]'])
    app.receive(message(group,4,[at,text(' /test')]),message(other,5,[text('next')]))
    const mention=await next(events)
    assert.equal(mention.sender.card,'Member')
    assert.equal(mention.message[0].data.qq,self)
    assert.equal(mention.message_id,2)
    assert.equal((await next(events)).message_id,3)
    const a=send(user,'hold'),b=send(user,'second'),c=send(other,'fast')
    await check(c)
    await check(a)
    await check(b)
    assert.deepEqual(app.sent.filter(s=>s.target===user).map(s=>s.content),['hold','second'])
    assert(app.sent.every(s=>s.contact.peerUid===uid(s.target)))
    const reply=await check(send(group,[{type:'text',data:{text:'one'}},{type:'text',data:{text:' two'}}],true))
    assert.equal(app.sent.at(-1).content,'one two')
    await check(send(group,[{type:'at',data:{qq:user}}],true),1200)
    assert.equal((await check(action('get_msg',{message_id:reply.message_id}))).group_id,Number(group))
    await check(send(user,'lost'),1204)
    assert.equal((await app.cli('status')).messages.unknown,1)
    socket.terminate()
    await until(()=>connections===2,'reconnection')
    const after=await check(send(user,'[CQ:at,qq=all]'))
    assert.equal(app.sent.at(-1).content,'[CQ:at,qq=all]')
    assert.equal(app.sent.filter(s=>s.content==='lost').length,1)
    assert.equal(events.length,0)
    await app.close()
    app=await start(binary,dir,url,{privateUins:[user],allowAllGroups:true})
    await until(()=>connections===3,'restart')
    await check(action('get_msg',{message_id:3}),1202)
    await check(send(other,'removed'),1200)
    const old=await check(action('get_msg',{message_id:1}))
    assert.equal(old.message[0].data.text,' a 🌸\n')
    app.receive({...first,msgTime:String(Math.floor(Date.now()/1000))},message('90555',7,[text('all groups')],true))
    const open=await next(events)
    assert.equal(open.group_id,90555)
    assert(open.message_id>after.message_id)
    await check(send(user,'restored'))
    assert.equal(app.sent[0].contact.peerUid,uid(user))
    assert.equal((await app.cli('status')).messages.duplicates,1)
    await app.close()
    app=await start(binary,dir,url,{allowAllPrivate:true,allowAllGroups:true})
    await until(()=>connections===4,'both channels enabled')
    app.receive(message('90555',8,[text('all private')]))
    assert.equal((await next(events)).user_id,90555)
    await check(send('90555','enabled'))
    await check(send('90555','also group',true))
    await check(send(self,'self'),1200)
    await app.close()
    app=await start(binary,dir,url,{})
    await until(()=>connections===5,'empty allowlist')
    assert.equal((await app.cli('doctor')).ready,false)
    await check(send(user,'disabled'),1200)
    await check(action('get_msg',{message_id:1}),1202)
    assert.deepEqual(app.sent,[])
    await app.close()
    app=await start(binary,dir,url,{privateUins:[user],groupUins:[group]},dir+'/token','interactive')
    await until(()=>connections===6,'restricted verification')
    assert.equal((await app.cli('doctor')).access.validation,true)
    await check(send(user,'NS-D p1'),1200)
    app.receive(message(user,91,[text('/nsd p1')]))
    await next(events)
    await check(send(user,'NS-D p2'),1200)
    await check(send(group,'NS-D p1',true),1200)
    await check(send(user,'NS-D p1'))
    await check(send(user,'NS-D p1'),1200)
    assert.equal(app.sent.length,1)
  } finally {
    await app?.close()
    server.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
