'use strict'
const fs = require('node:fs/promises')
const {constants} = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
const {setTimeout:delay} = require('node:timers/promises')
const {decimal} = require('./messages.cjs')
const {contact,findMessage,revocation,rejected} = require('./native.cjs')

const md5 = pic => typeof pic?.md5HexStr === 'string' && /^[0-9a-f]{32}$/i.test(pic.md5HexStr)
  ? pic.md5HexStr.toLowerCase() : ''
const sizeOK = n => Number.isSafeInteger(n) && n > 0 && n <= 67108864

function imagePart(element) {
  const pic = element?.picElement
  const elementId = decimal(element?.elementId)
  const bytes = Number(decimal(pic?.fileSize))
  if (element?.elementType !== 2 || !pic || !elementId || !sizeOK(bytes) || !md5(pic) ||
      ![undefined,0,'0'].includes(pic.picSubType) || pic.isFlashPic) return
  return {kind:'image',elementId,bytes}
}

async function checkedFile(file, bytes, root, temporary) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !sizeOK(bytes)) return
  const resolved = await fs.realpath(file)
  if (resolved !== file || !resolved.startsWith(root+'/')) return
  const input = await fs.open(resolved,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat = await input.stat()
    if (!stat.isFile() || stat.size !== bytes || stat.uid !== process.getuid() ||
        (temporary && (stat.nlink !== 1 || (stat.mode & 0o077)))) return
    // Cap reads even when the QQ cache changes during a download.
    const buffer = Buffer.alloc(bytes)
    let offset = 0
    while (offset < bytes) {
      const {bytesRead} = await input.read(buffer,offset,bytes-offset,offset)
      if (!bytesRead) return
      offset += bytesRead
    }
    return buffer
  } finally { await input.close() }
}

// MD5 is QQ's native content identifier. The core separately validates image
// decoding and binds the optional live test to the original bytes with SHA-256.
const checksum = data => createHash('md5').update(data).digest('hex')

async function picture(part, directory) {
  const {handle,width,height,bytes} = part
  if (typeof handle !== 'string' || !/^[a-f0-9]{32}\.(png|jpg)$/.test(handle) ||
      ![width,height].every(n=>Number.isSafeInteger(n) && n>0 && n<=8192) || width*height>20000000) return
  const sourcePath = path.join(directory,handle)
  const bytesRead = await checkedFile(sourcePath,bytes,directory,true)
  if (!bytesRead) return
  const md5HexStr = checksum(bytesRead)
  const png = handle.endsWith('.png')
  return {elementType:2,elementId:'',picElement:{
    md5HexStr,fileSize:String(bytes),picWidth:width,picHeight:height,
    fileName:md5HexStr+(png?'.png':'.jpg'),sourcePath,original:true,picType:png?1001:1000,
    picSubType:0,thumbPath:new Map(),fileUuid:'',fileSubId:'',transferStatus:0,
    originalImageUrl:'',originImageUrl:'',thumbImageUrl:'',summary:'',emojiFrom:0,emojiWebUrl:'',
    emojiAd:{url:'',desc:''},emojiMall:{packageId:0,emojiId:0}
  }}
}

async function exportImage(owner,peer,id,part,valid) {
  const {handle,elementId,bytes} = part
  if (typeof handle !== 'string' || !/^[a-f0-9]{32}\.bin$/.test(handle) ||
      !decimal(elementId) || !sizeOK(bytes)) return false
  owner.detail = 'image_missing'
  const source = await findMessage(owner.service,peer,id)
  if (!source || revocation(source) || !valid()) return false
  const element = source.elements?.find(e=>decimal(e.elementId)===elementId)
  if (imagePart(element)?.bytes !== bytes) return false
  const pic = element.picElement
  const load = async file => {
    const buffer = await checkedFile(file,bytes,owner.profile,false).catch(()=>undefined)
    if (buffer && checksum(buffer)===md5(pic)) return buffer
  }
  let buffer = await load(pic.sourcePath)
  if (!buffer && valid()) {
    owner.detail = 'image_download'
    const result = await owner.service.downloadRichMedia({
      getReq:0,fileModelId:'0',msgId:id,chatType:contact(peer).chatType,peerUid:peer.nativePeerId,
      elementId,thumbSize:0,downloadType:1,filePath:'',downSourceType:0,triggerType:1
    })
    if (typeof result?.result==='number' && result.result!==0) return false
    owner.detail = 'image_path'
    // The request may complete before QQ finishes writing its original file.
    let file = result?.filePath || pic.sourcePath
    for (let i=0; i<80 && valid(); ++i) {
      if (i%5===4) {
        const updated = await findMessage(owner.service,peer,id)
        if (!updated || revocation(updated)) return false
        const current = updated.elements?.find(e=>decimal(e.elementId)===elementId)?.picElement
        if (md5(current)!==md5(pic)) return false
        file = current.sourcePath || file
      }
      buffer = await load(file)
      if (buffer) break
      await delay(200)
    }
  }
  if (!buffer || !valid()) return false
  owner.detail = 'image_copy'
  const output = path.join(owner.media,handle)
  const target = await fs.open(output,'wx',0o600)
  try { await target.writeFile(buffer) }
  finally {
    await target.close()
    if (!valid()) await fs.unlink(output).catch(()=>{})
  }
  return valid()
}

async function exportImages(owner,{nativeId,peer,images},valid) {
  if (!decimal(nativeId) || !Array.isArray(images) || !images.length || images.length>9) return rejected()
  for (const part of images) {
    if (!valid() || !(await exportImage(owner,peer,nativeId,part,valid))) return rejected()
  }
  owner.detail = ''
  return {outcome:'confirmed',data:{nativeId,peer}}
}

module.exports = {imagePart,picture,exportImages,md5}
