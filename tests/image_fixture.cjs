'use strict'
// Synthetic pixels only. No QQ files or externally hosted images.
const fs=require('node:fs')
const {deflateSync}=require('node:zlib')
const {createHash}=require('node:crypto')
function u32(n) {
  const bytes=Buffer.alloc(4)
  bytes.writeUInt32BE(n>>>0)
  return bytes
}
function chunk(type,data) {
  const body=Buffer.concat([Buffer.from(type),data])
  let crc=-1
  for (const b of body) {
    crc ^= b
    for (let i=0;i<8;++i) crc=(crc>>>1)^((crc&1)?0xedb88320:0)
  }
  return Buffer.concat([u32(data.length),body,u32(~crc)])
}
function png(width=64,height=48,level=6,gray) {
  const header=Buffer.concat([u32(width),u32(height),Buffer.from([8,2,0,0,0])])
  const bytes=Buffer.alloc(height*(width*3+1))
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const at=y*(width*3+1)+1+x*3
    bytes[at]=x
    bytes[at+1]=y
    bytes[at+2]=x^y
    if (gray) bytes.fill(gray(x,y),at,at+3)
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('IDAT',deflateSync(bytes,{level})),chunk('IEND',Buffer.alloc(0))])
}
function image(dir,id,data,write=true) {
  fs.mkdirSync(dir+'/profile',{recursive:true})
  const file=dir+'/profile/'+id+'.png'
  if (write) fs.writeFileSync(file,data)
  return {elementType:2,elementId:String(id),picElement:{sourcePath:file,fileSize:String(data.length),
    md5HexStr:createHash('md5').update(data).digest('hex'),picSubType:0}}
}
module.exports={png,image}
