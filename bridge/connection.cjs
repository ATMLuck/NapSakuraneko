'use strict'
const os = require('node:os')

// Read the active NT session, not presence preferences (invisible, busy, etc.).
// A stale main window and authData can survive both disconnect and logout.
async function connection(session, interfaces = os.networkInterfaces) {
  let timer, msf
  try {
    const deadline = new Promise(resolve => { timer = setTimeout(resolve, 1500) })
    const value = await Promise.race([session.getMSFService().getMsfStatus(),deadline])
    if (Number.isInteger(value) && value>=0 && value<=16) msf = value
  } catch {} finally { clearTimeout(timer) }
  if (!Object.values(interfaces()).some(list => list?.some(addr => !addr.internal)))
    return {state:'offline',detail:'network_down',msf}
  if (msf === undefined) return {state:'unavailable',detail:'msf_unavailable'}
  if (msf !== 1) return {state:'offline',detail:'msf_offline',msf}
  return {msf}
}

module.exports = {connection}
