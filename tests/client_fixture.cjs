'use strict'
// This fixture has no Electron, QQ client, login data or real targets.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { spawn, execFile } = require('node:child_process')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const runFile = require('node:util').promisify(execFile)
const { connect } = require('../bridge/ipc.cjs')
const { ClientMessages, clientScope } = require('../bridge/client.cjs')

const self='91001', user='91002', other='91003', group='91004'
const access = {privateUins:[user,other],groupUins:[group]}
const text = content => ({elementType:1,textElement:{content,atType:0}})
const at = {elementType:1,textElement:{content:'@bot',atType:2,atUid:self,atNtUid:'self'}}
const uid = id => 'u_'+id
const now = () => String(Math.floor(Date.now()/1000))
let sequence=0
function message(target,id,elements,groupChat=target===group) {
  return {msgId:String(id),msgTime:now(),senderUin:groupChat?other:target,
    peerUin:target,peerUid:groupChat?target:uid(target),chatType:groupChat?2:1,
    sendNickName:'Tester',sendMemberName:groupChat?'Member':'',elements}
}
async function until(predicate,label,ms=6000) {
  const end = Date.now()+ms
  while (Date.now()<end) {
    if (await predicate()) return
    await delay(25)
  }
  throw Error('Timed out waiting for '+label)
}

async function start(binary,dir,url,rule=access,tokenFile=dir+'/token',setup='file') {
  const env = {...process.env,NS_RUN_DIR:dir,NS_QQ_CLIENT:'1',NS_CLIENT_SETUP:setup}
  const cfg = {configVersion:1,account:{expectedUin:self},access:rule,storage:{database:dir+'/state.db'},
    network:{websocketClients:[{enable:true,name:'test',url,tokenFile,heartInterval:200,
      reconnectInterval:60,reconnectMaxInterval:500}]},limits:{sendTimeoutMs:1800}}
  fs.writeFileSync(dir+'/config',JSON.stringify(cfg))
  const cli = async (...args)=>JSON.parse((await runFile(binary,args,{env,encoding:'utf8'})).stdout)
  const child = spawn(binary,['serve','--config',dir+'/config'],{env,stdio:'inherit'})
  let callbacks, emit
  const sent = []
  const adapter = new ClientMessages({
    addKernelMsgListener(cb){callbacks=cb},
    removeKernelMsgListener(cb){assert.equal(cb,callbacks)},
    generateMsgUniqueId(){return String(8500000000000000000n+BigInt(++sequence))},
    sendMsg(msgUniqueId,contact,elements) {
      const g = contact.chatType===2
      const target = g?contact.peerUid:contact.peerUid.slice(2)
      const content = elements[0].textElement.content
      sent.push({target,content,contact})
      const echo = {...message(target,'9200000000000000'+sequence,elements,g),
        senderUin:self,msgUniqueId,sendStatus:2}
      const finish=()=>callbacks.onMsgInfoListUpdate([echo,echo])
      if (content==='hold') setTimeout(finish,250)
      else if (content!=='lost') finish()
      return {result:0}
    }
  },()=>self,()=> 'self')
  let client
  async function close() {
    if (child.exitCode===null && !child.signalCode) {
      child.kill('SIGTERM')
      const [code]=await once(child,'exit')
      assert.equal(code,0)
    }
    client?.destroy()
  }
  try {
    await until(()=>fs.existsSync(dir+'/bridge.sock'),'listener')
    client=connect('fixture',{
      client(binding,event){
        emit=event
        assert.equal(adapter.subscribe(clientScope(binding),event).outcome,'confirmed')
      },
      status:()=>({state:'online',uin:self}),
      request:packet=>adapter.send({...packet.data,account:self},packet.timeoutMs),
      close:()=>adapter.close()
    },()=>{},dir+'/bridge.sock')
    await until(async()=>callbacks && (await cli('status','--json')).wsGeneration,'WS handshake',12000)
    return {sent,cli,emit,client,close,receive:(...items)=>callbacks.onRecvMsg(items)}
  } catch(e) {
    await close()
    throw e
  }
}
module.exports={start,until,self,user,other,group,uid,message,text,at}
