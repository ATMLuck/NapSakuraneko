'use strict'
const net = require('node:net')
const { TextDecoder } = require('node:util')
const limit = 1024 * 1024

function encode(value) {
  const body = Buffer.from(JSON.stringify(value))
  if (body.length > limit) throw new RangeError()
  const size = Buffer.alloc(4)
  size.writeUInt32BE(body.length)
  return Buffer.concat([size, body])
}

function reader(handler) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let input = Buffer.alloc(0)
  return chunk => {
    input = Buffer.concat([input, chunk])
    while (input.length >= 4) {
      const size = input.readUInt32BE()
      if (!size || size > limit) throw new RangeError()
      if (input.length < 4 + size) return
      const value = JSON.parse(decoder.decode(input.subarray(4, 4 + size)))
      input = input.subarray(4 + size)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError()
      handler(value)
    }
  }
}

// The supervisor owns the process lifetime. A disconnected bridge never replays work.
function connect(build, adapter, stop, path = '/run/napsakuraneko/bridge.sock') {
  const client = net.createConnection(path)
  let seq = 0, session, timer, working = 0, checking = false
  let pending = false, reset = false
  function write(packet) {
    if (client.destroyed) return
    if (client.writableLength > limit) return client.destroy()
    try { client.write(encode({ v: 1, session, ...packet })) }
    catch { client.destroy() }
  }
  const event = (name, data) => write({ kind: 'event', name, seq: ++seq, data })
  const report = async () => {
    if (checking) return
    checking = true
    try { event('session.status', await adapter.status()) }
    catch { event('session.status', { state: 'unavailable' }) }
    finally { checking = false }
  }
  async function request(packet) {
    ++working
    let answer
    try { answer = await adapter.request(packet, event) }
    catch { answer = { outcome: ['message.send','message.recall','session.refresh','session.continue']
      .includes(packet.name) ? 'unknown' : 'rejected' } }
    --working
    write({ kind: 'result', id: packet.id, data: {}, ...answer })
  }
  const read = reader(packet => {
    if (packet.v !== 1) throw new Error()
    if (!session && packet.kind === 'welcome' && /^[0-9a-f]{32}$/.test(packet.session)) {
      if (adapter.client) {
        if (packet.trial) throw new Error()
        adapter.client(packet.access, event)
        pending = packet.access?.pending === true
      } else if (packet.access) throw new Error()
      else if (adapter.trial) adapter.trial(packet.trial, event)
      else if (packet.trial) throw new Error()
      session = packet.session
      timer = setInterval(report, 3000)
      adapter.observe?.(report)
      void report()
    } else if (session && packet.session === session && adapter.client && packet.kind === 'bound' && pending) {
      if (!packet.access?.account || packet.access.pending) throw new Error()
      adapter.client(packet.access, event)
      pending = false
      void report()
    } else if (session && packet.session === session && adapter.client && packet.kind === 'reset') {
      reset = true
      client.destroy()
    } else if (session && packet.session === session && packet.kind === 'request' &&
               typeof packet.id === 'string') {
      if (working >= (adapter.client ? 32 : adapter.trial ? 8 : 1))
        write({kind:'result',id:packet.id,outcome:'rejected',data:{}})
      else void request(packet)
    } else throw new Error()
  })
  client.on('connect', () => write({
    kind: 'hello', clientBuild: build, bridgeBuild: adapter.client ? 'stage-d' : adapter.trial ? 'stage-c' : 'stage-a',
    capabilities: ['session.status', 'session.qr', 'session.continue', 'message.receive', 'message.send',
      ...(adapter.client ? ['session.refresh','mention.receive','reply.receive','message.recalled'] : [])]
  }))
  client.on('data', chunk => { try { read(chunk) } catch { client.destroy() } })
  client.on('error', () => client.destroy())
  client.once('close', () => {
    clearInterval(timer)
    adapter.close()
    stop(reset)
  })
  return client
}

module.exports = { connect, reader, encode }
