// 离线模拟后端：仅用于本地 WebUI 前端联调与视觉验收，严禁进入生产运行或打包产物。
// 仅供页面预览。鉴权、限流、权限与原生时序验收请运行 npm run test:browser。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const { version } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'))
const distDir = path.resolve(__dirname, '../dist')
const port = Number(process.env.MOCK_PORT || 6960)
const host = process.env.MOCK_HOST || '127.0.0.1'
if (!['127.0.0.1', '::1'].includes(host)) throw Error('Mock server requires a loopback address')
const initialScenario = process.env.MOCK_SCENARIO || 'qrReady'
const seed = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../config/standalone.example.json'), 'utf8'))
const { url, heartInterval, reconnectInterval, reconnectMaxInterval } = seed.network.websocketClients[0]
const { snapshotRetentionDays, mappingRetentionDays } = seed.storage
const defaults = { access: seed.access, logQrCode: seed.webui.logQrCode, limits: seed.limits,
  connection: { url, heartInterval, reconnectInterval, reconnectMaxInterval },
  storage: { snapshotRetentionDays, mappingRetentionDays } }
let config = { editable: true, revision: crypto.randomBytes(16).toString('hex'),
  settings: defaults, customToken: initialScenario==='ready', tokenConfigured: initialScenario==='ready', restartRequired: false }

// 生成合成的 196x196 装饰占位图 PNG（非真实 QQ 二维码，仅用于测试版面）
function buildSyntheticQrPng(variant = 0) {
  const w = 196
  const h = 196
  const raw = Buffer.alloc(h * (1 + w * 3))
  const cell = (x, y) => {
    if (x < 0 || y < 0 || x >= 41 || y >= 41) return false
    const i = x >= 34 ? x - 34 : x
    const j = y >= 34 ? y - 34 : y
    const finder = i < 7 && j < 7 && (x < 7 || y < 7) && Math.max(Math.abs(i - 3), Math.abs(j - 3)) !== 2
    const timing = (x === 6 && !(y % 2) && y >= 8 && y < 33) || (y === 6 && !(x % 2) && x >= 8 && x < 33)
    return finder || timing || (x > 8 && y > 8 && (x * 7 + y * 11 + variant) % 13 < 6)
  }
  for (let y = 0; y < h; y++) {
    const rowOffset = y * (1 + w * 3)
    raw[rowOffset] = 0
    for (let x = 0; x < w; x++) {
      const dark = cell(Math.floor((x - 16) / 4), Math.floor((y - 16) / 4))
      const c = dark ? 20 : 255
      const idx = rowOffset + 1 + x * 3
      raw[idx] = c
      raw[idx + 1] = dark ? 46 : 255
      raw[idx + 2] = dark ? 87 : 255
    }
  }
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const t = Buffer.from(type, 'ascii')
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
    return Buffer.concat([len, t, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const idat = zlib.deflateSync(raw)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64')
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

const state = {
  initialized: process.env.MOCK_INITIALIZED === '1' && Boolean(process.env.MOCK_PASSWORD),
  setupCode: crypto.randomBytes(16).toString('hex'),
  username: 'sakura_admin',
  password: process.env.MOCK_PASSWORD,
  sessions: new Map(),
  scenario: initialScenario,
  qrVariant: 0,
}

function makeBaseStatus() {
  const base = {
    mode: 'client',
    webuiEnabled: true,
    live: true,
    bridge: true,
    state: 'login',
    detail: 'qr_ready',
    canContinue: false,
    canRefresh: false,
    qrReady: true,
    online: false,
    identity: 'unbound',
    ready: false,
    reason: 'login',
    storageHealthy: true,
    clientVersion: '3.2.36-000',
    msfState: -1,
    lastReportAgeMs: 42,
    qqEpoch: 0,
    bridgeGeneration: 1,
    qqDisconnects: 0,
    qqRecoveries: 0,
    lastOfflineReason: '',
    wsState: 'waiting_token',
    wsGeneration: 0,
    wsFailures: 0,
    heartbeatsQueued: 0,
    heartbeatsWritten: 0,
    lastHeartbeatAt: 0,
    memberQueries: 0,
    memberFailures: 0,
    capabilities: {
      'image.receive': false,
      'image.send': false,
      'member.get': false,
      'mention.receive': false,
      'mention.send': false,
      'message.recall': false,
      'message.recalled': false,
      'message.receive': false,
      'message.send': false,
      'reply.receive': false,
      'reply.send': false,
      'session.continue': true,
      'session.info': false,
      'session.qr': true,
      'session.refresh': true,
      'session.status': true,
      'user.get': false,
    },
    work: { items: 0, bytes: 0, droppedEvents: 0, wsItems: 0, wsBytes: 0 },
    access: {
      allowAllPrivate: false,
      allowAllGroups: false,
      privateCount: 2,
      groupCount: 1,
      validation: false,
      loginOnly: false,
      features: false,
      mentionOnly: false,
      images: false,
    },
    messages: { reported: 0, duplicates: 0, confirmed: 0, unknown: 0, rejected: 0 },
    boundUin: '',
    accountLocked: false,
  }

  switch (state.scenario) {
    case 'expired':
      return { ...base, detail: 'qr_expired', qrReady: false, canRefresh: true }
    case 'confirmPhone':
      return { ...base, detail: 'confirm_phone', qrReady: false }
    case 'quickLogin':
      return { ...base, detail: 'quick_login', qrReady: false, canContinue: true }
    case 'mismatch':
      return { ...base, state: 'mismatch', detail: 'main_window', identity: 'mismatch', qrReady: false, reason: 'mismatch', msfState: 2 }
    case 'ready':
      return {
        ...base,
        state: 'online',
        detail: 'main_window',
        qrReady: false,
        online: true,
        identity: 'matched',
        ready: true,
        reason: 'ready',
        msfState: 1,
        qqEpoch: 2,
        qqDisconnects: 1,
        qqRecoveries: 1,
        wsState: 'connected',
        wsGeneration: 3,
        heartbeatsQueued: 24,
        heartbeatsWritten: 24,
        lastHeartbeatAt: Math.floor(Date.now() / 1000) - 8,
        boundUin: '91002',
        messages: { reported: 128, duplicates: 2, confirmed: 96, unknown: 0, rejected: 1 },
        capabilities: {
          ...base.capabilities,
          'message.receive': true,
          'message.send': true,
          'message.recalled': true,
          'mention.receive': true,
          'reply.receive': true,
          'image.receive': true,
          'image.send': true,
        },
      }
    default:
      return base
  }
}

function writeCommonHeaders(res, contentType, cookie) {
  res.setHeader('Content-Type', contentType)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  )
  if (cookie !== undefined) {
    res.setHeader('Set-Cookie', cookie)
  }
}

function sendJson(res, status, obj, cookie) {
  writeCommonHeaders(res, 'application/json; charset=utf-8', cookie)
  res.statusCode = status
  res.end(JSON.stringify(obj))
}

function getToken(req) {
  const raw = req.headers.cookie || ''
  for (const part of raw.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith('ns_mock_session=')) return trimmed.slice('ns_mock_session='.length)
  }
  return ''
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('invalid'))
      }
    })
  })
}

const server = http.createServer(async (req, res) => {
  const url = req.url || '/'
  if (url === '/healthz') {
    return sendJson(res, 200, { live: true })
  }

  // 仅本地 mock 辅助切换场景（非真实后端端点）
  if (url.startsWith('/__mock/scenario/') && req.method === 'POST') {
    state.scenario = url.slice('/__mock/scenario/'.length)
    return sendJson(res, 200, { scenario: state.scenario })
  }

  if (url.includes('?') || url.includes('#')) {
    return sendJson(res, 400, { error: 'invalid_path' })
  }

  if (url === '/api/v1/auth/state' && req.method === 'GET') {
    const csrf = state.sessions.get(getToken(req)) || ''
    return sendJson(res, 200, {
      initialized: state.initialized,
      authenticated: Boolean(csrf),
      username: csrf ? state.username : '',
      csrfToken: csrf,
    })
  }

  if (url.startsWith('/api/')) {
    const token = getToken(req)
    const csrf = state.sessions.get(token) || ''

    if (req.method === 'POST' && (url === '/api/v1/auth/setup' || url === '/api/v1/auth/login')) {
      const body = await readJsonBody(req).catch(() => null)
      if (!body) return sendJson(res, 400, { error: 'invalid_request' })

      if (url.endsWith('/setup')) {
        if (state.initialized) return sendJson(res, 403, { error: 'already_initialized' })
        if (body.setupCode !== state.setupCode) return sendJson(res, 403, { error: 'invalid_credentials' })
        state.initialized = true
        state.username = body.username
        state.password = body.password
      } else {
        if (!state.initialized) return sendJson(res, 409, { error: 'setup_required' })
        if (body.username !== state.username || body.password !== state.password) {
          return sendJson(res, 403, { error: 'invalid_credentials' })
        }
      }

      const sid = crypto.randomBytes(32).toString('hex')
      const nextCsrf = crypto.randomBytes(32).toString('hex')
      state.sessions.set(sid, nextCsrf)
      return sendJson(
        res,
        200,
        { initialized: true, authenticated: true, username: state.username, csrfToken: nextCsrf },
        `ns_mock_session=${sid}; Path=/; HttpOnly; SameSite=Strict`
      )
    }

    if (!csrf) return sendJson(res, 401, { error: 'unauthorized' })
    if (url === '/api/v1/updates' && req.method === 'GET') {
      return sendJson(res, 200, {
        status: 'available', currentVersion: version, latestVersion: '1.0.1', updateAvailable: true,
        release: { tag: 'v1.0.1', name: '模拟版本 v1.0.1', publishedAt: '2027-01-10T12:00:00Z',
          notes: '仅用于预览更新提醒。请勿执行示例命令。',
          url: 'https://github.com/ATMLuck/NapSakuraneko/releases/tag/v1.0.1' },
        checkedAt: new Date().toISOString(), cached: false,
      })
    }
    if (req.method === 'POST' && req.headers['x-ns-csrf'] !== csrf) {
      return sendJson(res, 403, { error: 'csrf' })
    }

    if (url === '/api/v1/logs' && req.method === 'GET') {
      return sendJson(res, 200, { controlEnabled: true, entries: [
        { id: 1, time: Date.now() - 10000, source: 'Core', level: 'info', message: '模拟服务已启动' },
        { id: 2, time: Date.now() - 5000, source: 'QQ', level: 'info', message: '收到消息',
          chat: { direction: 'received', channel: 'private', text: '示例消息[图片]' } },
      ] })
    }
    if (['/api/v1/service/restart', '/api/v1/service/shutdown'].includes(url) && req.method === 'POST') {
      const body = await readJsonBody(req).catch(() => null)
      if (!body || body.password !== state.password) return sendJson(res, 403, { error: 'invalid_credentials' })
      state.sessions.clear()
      return sendJson(res, 202, { accepted: true, action: url.split('/').pop() })
    }
    if (url === '/api/v1/config' && req.method === 'GET') return sendJson(res, 200, config)
    if (url === '/api/v1/config/save' && req.method === 'POST') {
      const body = await readJsonBody(req).catch(() => null)
      if (!body || body.password !== state.password) return sendJson(res, 403, { error: 'invalid_credentials' })
      if (body.revision !== config.revision) return sendJson(res, 409, { error: 'config_changed' })
      const customToken = !!body.settings && (!!body.token || config.customToken)
      config = { ...config, revision: crypto.randomBytes(16).toString('hex'), settings: body.settings ?? defaults,
        customToken, tokenConfigured: customToken, restartRequired: customToken || !!body.settings }
      return sendJson(res, 200, config)
    }
    if (url === '/api/v1/status' && req.method === 'GET') {
      return sendJson(res, 200, makeBaseStatus())
    }
    if (url === '/api/v1/doctor' && req.method === 'GET') {
      const { boundUin: _u, accountLocked: _l, ...snap } = makeBaseStatus()
      return sendJson(res, 200, {
        ...snap,
        version,
        directories: {
          runtime: { owned: true, private: true, accessible: true },
          state: { owned: true, private: true, accessible: true },
          profile: { owned: true, private: true, accessible: true },
        },
        missingCapabilities: state.scenario === 'ready' ? ['member.get', 'message.recall', 'reply.send'] : [],
        recalls: { confirmed: 3, failed: 0, unknown: 0, notices: 5 },
        incomingReplies: 14,
        unresolvedReplies: 1,
        snapshotHits: 29,
        sendReceipts: { readback: 1, clockSkew: 0, maxSendMs: 820, lastUnknown: '' },
        images: { reported: 12, confirmed: 9, failed: 0, pending: 0 },
      })
    }
    if (url === '/api/v1/qq/login/qr' && req.method === 'GET') {
      const s = makeBaseStatus()
      const panel = {
        state: s.state,
        detail: s.detail,
        canContinue: s.canContinue,
        canRefresh: s.canRefresh,
        qrReady: s.qrReady,
      }
      if (s.qrReady) {
        panel.pngDataUrl = 'data:image/png;base64,' + buildSyntheticQrPng(state.qrVariant)
      }
      return sendJson(res, 200, panel)
    }
    if (url === '/api/v1/qq/login/refresh' && req.method === 'POST') {
      state.qrVariant += 1
      state.scenario = 'qrReady'
      return sendJson(res, 200, { outcome: 'confirmed' })
    }
    if (url === '/api/v1/qq/login/continue' && req.method === 'POST') {
      state.scenario = 'confirmPhone'
      return sendJson(res, 200, { outcome: 'confirmed' })
    }
    if (url === '/api/v1/qq/unbind' && req.method === 'POST') {
      const body = await readJsonBody(req).catch(() => null)
      if (!body || body.password !== state.password) return sendJson(res, 403, { error: 'invalid_credentials' })
      state.scenario = 'qrReady'
      return sendJson(res, 200, { boundUin: '', accountLocked: false })
    }
    if (url === '/api/v1/auth/logout' && req.method === 'POST') {
      state.sessions.delete(token)
      return sendJson(
        res,
        200,
        { initialized: true, authenticated: false, username: '', csrfToken: '' },
        'ns_mock_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'
      )
    }
    if (url === '/api/v1/auth/password' && req.method === 'POST') {
      const body = await readJsonBody(req).catch(() => null)
      if (!body || body.currentPassword !== state.password) {
        return sendJson(res, 403, { error: 'invalid_credentials' })
      }
      state.password = body.newPassword
      state.sessions.clear()
      return sendJson(
        res,
        200,
        { initialized: true, authenticated: false, username: '', csrfToken: '' },
        'ns_mock_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'
      )
    }
    return sendJson(res, 404, { error: 'not_found' })
  }

  // 复刻 src/webui/static.cpp 静态文件策略托管 dist/
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'method_not_allowed' })
  }
  if (!/^\/[A-Za-z0-9/._-]*$/.test(url) || url.includes('/.') || url.includes('//')) {
    return sendJson(res, 400, { error: 'invalid_path' })
  }
  let rel = url.slice(1)
  if (!rel.slice(rel.lastIndexOf('/') + 1).includes('.')) {
    rel = 'index.html'
  }
  const ext = path.extname(rel)
  const mime = MIME[ext]
  const full = path.join(distDir, rel)
  if (!mime || !full.startsWith(distDir) || !fs.existsSync(full)) {
    return sendJson(res, 404, { error: 'not_found' })
  }
  const content = fs.readFileSync(full)
  writeCommonHeaders(res, mime)
  res.statusCode = 200
  res.end(req.method === 'HEAD' ? undefined : content)
})

server.listen(port, host, () => {
  console.log(`[Mock WebUI] http://${host}:${port}/ (setup code: ${state.setupCode}, scenario: ${state.scenario})`)
})
