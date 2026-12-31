'use strict'
const {png} = require('./image_fixture.cjs')
function moduleAt(x,y,extra) {
  if(x<0 || y<0 || x>=41 || y>=41) return false
  const i=x>=34 ? x-34 : x,j=y>=34 ? y-34 : y
  const finder=i<7 && j<7 && (x<7 || y<7) && Math.max(Math.abs(i-3),Math.abs(j-3))!==2
  const timing=x===6 && !(y%2) && y>=8 && y<33 || y===6 && !(x%2) && x>=8 && x<33
  return finder || timing || (x>8 && y>8 && (x*7+y*11+(extra?1:0))%13<6)
}
function marks(extra) {
  return png(196,196,6,(a,b)=>moduleAt(Math.floor((a-16)/4),Math.floor((b-16)/4),extra)
    ? 0 : 255).toString('base64')
}
module.exports = {moduleAt, marks}
