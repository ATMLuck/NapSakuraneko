'use strict'
const fs=require('node:fs')
const assert=require('node:assert/strict')
const {once}=require('node:events')
const {WebSocketServer}=require('ws')
const {setTimeout:delay}=require('node:timers/promises')
const {start,until,other,user,group,message,text,at}=require('./client_fixture.cjs')
const {png,image}=require('./image_fixture.cjs')
const {picture}=require('../bridge/images.cjs')

async function run() {
  const binary=process.argv[2]
  const dir=fs.mkdtempSync('/tmp/ns-images-')
  const token=dir+'/token'
  fs.writeFileSync(token,'placeholder')
  const server=new WebSocketServer({host:'127.0.0.1',port:0})
  await once(server,'listening')
  const url='ws://127.0.0.1:'+server.address().port+'/ws'
  const frames=[],events=[],notices=[]
  let ws,app,sequence=0,connections=0
  server.on('connection',client=>{
    ws=client
    client.on('message',bytes=>{
      const j=JSON.parse(bytes)
      if (j.meta_event_type==='lifecycle') connections++
      else if (j.post_type==='message') events.push(j)
      else if (j.post_type==='notice') notices.push(j)
      else if (!j.post_type) frames.push(j)
    })
  })
  const next=async list=>{await until(()=>list.length,'frame');return list.shift()}
  const action=(action,params)=>{
    ws.send(JSON.stringify({action,params,echo:++sequence}))
    return sequence
  }
  const send=(target,message)=>action(target===group?'send_group_msg':'send_private_msg',
    {[target===group?'group_id':'user_id']:target,message})
  async function result(echo,retcode=0) {
    const packet=await next(frames)
    assert.equal(packet.echo,echo)
    assert.equal(packet.retcode,retcode)
    return packet.data
  }
  const get=id=>result(action('get_msg',{message_id:id}))
  const data=png(256,160), encoded=data.toString('base64')
  const part=file=>({type:'image',data:{file}})
  const pic=part('base64://'+encoded)
  const chats={privateUins:[other],groupUins:[group]}
  const clean=()=>until(()=>!fs.readdirSync(dir+'/media').length,'media cleanup')
  const doctor=()=>app.cli('doctor')
  let downloads=0
  const download=async request=>{
    ++downloads
    assert.equal(request.chatType,1)
    assert.equal(request.peerUid,'u_'+other)
    await delay(250)
    fs.writeFileSync(dir+'/profile/'+request.elementId+'.png',data)
    return {result:0}
  }
  try {
    app=await start(binary,dir,url,chats,token,'file',{download,limits:{maxImageBytes:data.length}})
    assert.equal((await doctor()).capabilities['image.receive'],true)
    assert.equal((await doctor()).capabilities['image.send'],true)
    const first=message(other,1,[text('left'),image(dir,11,data,false),text('right')])
    app.receive(first,first,message(other,2,[text('after')]),message(group,3,[at,text('other peer')]))
    assert.equal((await next(events)).group_id,Number(group))
    const received=await next(events)
    assert.deepEqual(received.message.map(p=>p.type),['text','image','text'])
    assert.equal(received.message[1].data.url==='data:image/png;base64,'+encoded,true)
    assert(!received.raw_message.includes('base64'))
    assert.equal((await next(events)).raw_message,'after')
    assert.equal(downloads,1)
    const snap=await get(received.message_id)
    assert.deepEqual(snap.message[1],part('image'))
    assert(!JSON.stringify(snap).includes(dir))
    const outgoing=await result(send(other,pic))
    assert.equal(app.sent[0].elements[0].picElement.picWidth,256)
    assert.equal(app.sent[0].elements[0].picElement.picHeight,160)
    assert.deepEqual((await get(outgoing.message_id)).message,[part('image')])
    await result(send(group,[pic,{type:'text',data:{text:'middle'}},pic]))
    assert.deepEqual(app.sent[1].elements.map(e=>e.elementType),[2,1,2])
    await clean()
    for (const file of ['file:///etc/passwd','https://example.invalid/pic','../x','data:image/png;base64,X'])
      await result(send(group,part(file)),1200)
    for (const payload of ['a','///%','a===','AA=A','////====',encoded+'AAAA',
      data.subarray(0,-4).toString('base64')]) await result(send(group,part('base64://'+payload)),1400)
    await result(send(group,[pic,part('base64://AAAA')]),1200)
    await result(send(group,Array(10).fill(pic)),1400)
    await result(send(user,pic),1200)
    assert.equal(app.sent.length,2)
    const invalid=message(group,4,[image(dir,13,Buffer.from('invalid'))])
    app.receive(invalid)
    await until(async()=>(await doctor()).images.failed===1,'rejected image')
    const recalled=message(other,5,[image(dir,14,data,false)])
    app.receive(recalled)
    await until(()=>downloads===2,'download')
    app.recalled(recalled,other)
    assert.equal((await next(notices)).notice_type,'friend_recall')
    await until(async()=>(await doctor()).images.pending===0,'recall invalidated')
    assert.equal(events.length,0)
    await clean()
    assert(!JSON.stringify(await doctor()).includes(dir))
    await app.close()
    assert(!fs.readFileSync(dir+'/state.db').includes(encoded.slice(0,80)))
    // Neither an adapter-controlled filename nor a symlink can select a file.
    const bad={handle:'../token',width:1,height:1,bytes:11}
    assert.equal(await picture(bad,dir+'/media'),undefined)
    bad.handle='a'.repeat(32)+'.png'
    fs.symlinkSync(token,dir+'/media/'+bad.handle)
    assert.equal(await picture(bad,dir+'/media'),undefined)
    app=await start(binary,dir,url,chats,token,'images')
    await clean()
    await result(send(other,pic),1200)
    const source=message(group,6,[image(dir,15,data)])
    app.receive({...source,senderUin:user,msgId:'61'},message(group,62,[text('text')]))
    await delay(80)
    assert.equal(events.length,0)
    app.receive(source)
    await next(events)
    await result(send(group,part('base64://'+png().toString('base64'))),1200)
    await result(send(other,pic),1200)
    await result(send(group,'rejected'),1200)
    await result(send(group,pic))
    await result(send(group,pic),1200)
    app.receive(message(other,7,[image(dir,16,data)]))
    await next(events)
    ws.terminate()
    await until(()=>connections===3,'reconnect')
    await result(send(other,pic),1200)
    assert.equal(app.sent.length,1)
    await app.close()
    let echo
    app=await start(binary,dir,url,chats,token,'file',{limits:{imageTimeoutMs:650,sendTimeoutMs:2500},
      pictureEcho:(msg,callbacks)=>{
        echo=()=>callbacks.onMsgInfoListUpdate([msg])
        callbacks.onMsgInfoListUpdate([{...msg,elements:[image(dir,23,png())]}])
      }})
    const lost=send(group,pic)
    await until(()=>echo,'dispatch')
    await result(action('get_group_member_info',{group_id:group,user_id:other}))
    await result(lost,1204)
    echo()
    await clean()
    assert.equal(app.sent.length,1)
    assert.equal((await doctor()).messages.unknown,1)
    assert.equal((await doctor()).storageHealthy,true)
    await app.close()

    // Both directions exceed the IPC control frame limit. The adapter
    // receives handles only, even when a mixed message carries two images.
    app=await start(binary,dir,url,chats,token,'file',{download})
    const large=png(832,512,0)
    assert(large.length>1024*1024)
    const largePart=image(dir,31,large)
    app.receive(message(other,31,[largePart,text('middle'),image(dir,32,data)]))
    const mixed=await next(events)
    assert.deepEqual(mixed.message.map(p=>p.type),['image','text','image'])
    assert(mixed.message[0].data.url==='data:image/png;base64,'+large.toString('base64'))
    assert(mixed.message[2].data.url==='data:image/png;base64,'+encoded)
    await result(send(other,part('base64://'+large.toString('base64'))))
    assert.equal(app.sent[0].elements[0].picElement.md5HexStr,largePart.picElement.md5HexStr)
    await clean()
    const previous=connections
    app.receive(message(other,33,[image(dir,33,data,false)]))
    await until(()=>downloads===3,'stale download')
    ws.terminate()
    await until(()=>connections>previous,'new connection')
    await until(async()=>(await doctor()).images.pending===0,'download finished')
    await clean()
    app.receive(message(other,34,[text('fresh')]))
    assert.equal((await next(events)).raw_message,'fresh')
    assert.equal(events.length,0)
    assert.equal((await doctor()).images.reported,1)
    assert.equal(app.sent.length,1)
  } finally {
    await app?.close()
    server.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
