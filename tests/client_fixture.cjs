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
const at = {elementType:1,textElement:{content:'@bot',atType:2,atUid:self,atNtUid:'u_'+self}}
const uid = id => 'u_'+id
const now = () => String(Math.floor(Date.now()/1000))
let sequence=0
function message(target,id,elements,groupChat=target===group) {
  return {msgId:String(id),msgTime:now(),msgSeq:String(id),senderUin:groupChat?other:target,
    senderUid:uid(groupChat?other:target),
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

async function start(binary,dir,url,rule=access,tokenFile=dir+'/token',setup='file',options={}) {
  const env = {...process.env,NS_RUN_DIR:dir,NS_QQ_CLIENT:'1',NS_CLIENT_SETUP:setup}
  const cfg = {configVersion:1,account:{expectedUin:self},access:rule,storage:{database:dir+'/state.db'},
    network:{websocketClients:[{enable:true,name:'test',url,tokenFile,heartInterval:200,
      reconnectInterval:60,reconnectMaxInterval:500}]},limits:{sendTimeoutMs:1800,...options.limits}}
  fs.writeFileSync(dir+'/config',JSON.stringify(cfg))
  const cli = async (...args)=>JSON.parse((await runFile(binary,args,{env,encoding:'utf8'})).stdout)
  const child = spawn(binary,['serve','--config',dir+'/config'],{env,stdio:'inherit'})
  let callbacks, emit, memberEvents
  const sent = [], removed = [], queries = []
  const history = new Map()
  const remember = msg=>history.set(msg.peerUid+':'+msg.msgId,msg)
  function recalled(msg,actor) {
    const update={...msg,elements:[{grayTipElement:{revokeElement:{operatorUin:actor,senderUin:msg.senderUin}}}]}
    remember(update)
    callbacks.onMsgInfoListUpdate([update,update])
  }
  const adapter = new ClientMessages({
    addKernelMsgListener(cb){callbacks=cb},
    downloadRichMedia:options.download || (()=>({result:1})),
    removeKernelMsgListener(cb){assert.equal(cb,callbacks)},
    generateMsgUniqueId(){return String(8500000000000000000n+BigInt(++sequence))},
    sendMsg(msgUniqueId,contact,elements) {
      const g = contact.chatType===2
      const target = g?contact.peerUid:contact.peerUid.slice(2)
      const content = elements.map(e=>e.textElement?.content || '').join('')
      const echo = {...message(target,'9200000000000000'+sequence,elements,g),
        senderUin:self,senderUid:uid(self),msgUniqueId,sendStatus:2}
      sent.push({target,content,contact,elements,echo})
      remember(echo)
      const finish=()=>callbacks.onMsgInfoListUpdate([echo,echo])
      if (options.pictureEcho && elements.some(e=>e.picElement)) {
        options.pictureEcho(echo,callbacks)
        return {result:0}
      }
      if (content==='hold') setTimeout(finish,250)
      else if (content==='pending-row') callbacks.onAddSendMsg({...echo,sendStatus:1})
      else if (content==='clock-skew') callbacks.onMsgInfoListUpdate([{...echo,msgTime:String(Number(echo.msgTime)-2)}])
      else if (content!=='lost') finish()
      return {result:0}
    },
    getMsgsByMsgId(peer,[id]) {
      const msg=history.get(peer.peerUid+':'+id)
      return {result:0,msgList:msg?[msg]:[]}
    },
    recallMsg(peer,[id]) {
      removed.push(id)
      const msg=history.get(peer.peerUid+':'+id)
      assert.equal(msg.senderUin,self)
      const content=msg.elements[0].textElement?.content
      if (content==='late') setTimeout(()=>recalled(msg,self),120)
      else if (content!=='missing') recalled(msg,self)
      return {result:0}
    }
  },()=>self,()=>uid(self),{
    addKernelGroupListener(cb) {memberEvents=cb},
    removeKernelGroupListener(cb) {assert.equal(cb,memberEvents)},
    getUidByUins([id]) {return new Map([[id,uid(id)]])},
    getMemberInfo(g,[key],fresh) {
      queries.push({g,key,fresh})
      const id=key.slice(2)
      const ok=g===group && [self,other,user].includes(id)
      const infos=new Map([[key,{uid:key,uin:id,nick:'User',cardName:'Tester',role:3}]])
      memberEvents.onMemberInfoChange('90556',1,infos)
      if (!ok) return {result:1}
      if (fresh) setTimeout(()=>memberEvents.onMemberInfoChange(g,1,infos),15)
      else memberEvents.onMemberInfoChange(g,1,infos)
      return {result:0}
    }
  },dir+'/media',dir+'/profile')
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
      status:()=>({state:'online',uin:self,features:adapter.features}),
      request:packet=>adapter.request(packet),
      close:()=>adapter.close()
    },()=>{},dir+'/bridge.sock')
    await until(async()=>callbacks && (await cli('status','--json')).wsGeneration,'WS handshake',12000)
    return {sent,removed,queries,recalled,cli,emit,client,close,pending:()=>adapter.pending.size,receive:(...items)=>{
      items.forEach(remember)
      callbacks.onRecvMsg(items)
    }}
  } catch(e) {
    await close()
    throw e
  }
}
module.exports={start,until,self,user,other,group,uid,message,text,at}
