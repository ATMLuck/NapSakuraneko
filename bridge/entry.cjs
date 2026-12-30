'use strict'
const { app, BrowserWindow } = require('electron')
const { connect } = require('./ipc.cjs')
const { Messages, decimal, listener } = require('./messages.cjs')
const { ClientMessages, clientScope } = require('./client.cjs')
const { launch } = require('./session.cjs')
const { version } = require('../package.json')

// Use the installed app's own launch flow and visible login page.
const getSession = launch(() => require('../application.asar/app_launcher/index.js'))

let native, login, loginEvents, confirmedUin = '', messages, currentUin = ''
let scope, report
const clientMode = process.env.NS_QQ_CLIENT === '1'
function client(binding, event) {
  scope = clientScope(binding)
  report = event
}
function trial(binding, event) {
  if (!binding || !['account','private','group'].every(k =>
    typeof binding[k] === 'string' && decimal(binding[k])) || binding.account === binding.private)
    throw new Error('Trial targets required')
  scope = binding
  report = event
}
const isLogin = win => win && !win.isDestroyed() && win.isVisible() &&
  /^app:\/\/\.\/renderer\/(?:login|newLogin)\.html(?:[?#]|$)/.test(win.webContents.getURL())
const mainWindow = () => BrowserWindow.getAllWindows().find(win =>
  /^app:\/\/\.\/renderer\/(?:index|main)\.html(?:[?#]|$)/.test(win.webContents.getURL()))

function disable() {
  currentUin = ''
  messages?.close()
  messages = undefined
}

function clearAccount() {
  disable()
  confirmedUin = ''
}

function watchLogin() {
  if (login) return
  native = require('../wrapper.node')
  const service = native.NodeIKernelLoginService.get()
  loginEvents = listener({
    onLoginSuccess(user) { confirmedUin = decimal(user?.uin) },
    onLogout: clearAccount, onKickedOffLine: clearAccount, onLoginFailed: clearAccount
  })
  service.addKernelLoginListener(loginEvents)
  login = service
}

// Read only geometry/state, never the URL, challenge bytes or surrounding profile.
const quickButton = `(()=>{
  const panel = document.querySelector('.login-new-panel .quick-page')
  const btn = panel?.querySelector('button.login-btn')
  if (panel?.querySelector('.account-list--single .avatar-item.is-selected') &&
      btn?.clientWidth && btn.innerText.trim() === '登录' && !btn.disabled) return btn
})()`
const region = `(()=>{
  if (${quickButton}) return { detail: 'quick_login' }
  const box = document.querySelector('.qr-code-img')
  const img = box?.querySelector('img')
  if (/二维码已失效|二维码已过期|重新获取二维码/.test(document.body.innerText))
    return { detail: 'qr_expired' }
  if (!img?.naturalWidth || !img.complete || !img.clientWidth) return { detail: 'waiting_for_qr' }
  const r = img.getBoundingClientRect()
  if (r.width !== 196 || r.height !== 196 || r.x < 0 || r.y < 0 ||
      r.right > innerWidth || r.bottom > innerHeight ||
      document.elementFromPoint(r.x + 98, r.y + 98) !== img)
    return { detail: 'confirm_phone' }
  return { detail: 'qr_ready', bounds: { x: Math.round(r.x), y: Math.round(r.y), width: 196, height: 196 } }
})()`

async function qr() {
  const win = globalThis.loginWin
  const rejected = { outcome: 'rejected' }
  if (!isLogin(win) || currentUin) return rejected
  const page = win.webContents
  const { bounds } = await page.executeJavaScript(region)
  if (!bounds || !isLogin(win)) return rejected
  const image = await page.capturePage(bounds)
  if (!isLogin(win) || image.isEmpty() || !(await page.executeJavaScript(region)).bounds) return rejected
  return { outcome: 'confirmed', data: { png: image.toPNG().toString('base64') } }
}

async function status() {
  const win = globalThis.loginWin
  if (isLogin(win)) {
    disable()
    watchLogin()
    const { detail } = await win.webContents.executeJavaScript(region)
    return { state: 'login', detail }
  }
  const main = mainWindow()
  if (!main) {
    disable()
    return { state: 'starting' }
  }
  watchLogin()
  const uin = decimal(globalThis.authData?.uin)
  if (confirmedUin && uin !== confirmedUin) {
    disable()
    return { state: 'unavailable', detail: 'identity_missing' }
  }
  if (currentUin !== uin) disable()
  if (!uin) return { state: 'unavailable', detail: 'identity_missing' }
  if (scope && uin !== scope.account) {
    disable()
    return { state: 'online', uin } // The core will close the mismatched session.
  }
  currentUin = uin
  let detail = 'session_missing'
  if (!messages) {
    const service = getSession()?.getMsgService()
    if (service) {
      detail = 'listener_missing'
      if (typeof service.addKernelMsgListener === 'function') {
        const Adapter = clientMode ? ClientMessages : Messages
        const next = new Adapter(service, () => isLogin(globalThis.loginWin) || !mainWindow() ||
          currentUin !== uin ? '' : decimal(globalThis.authData?.uin),
          scope ? () => globalThis.authData?.uid : undefined,
          clientMode ? getSession()?.getGroupService?.() : undefined)
        if (scope) {
          if (!next.canSend) return { state: 'unavailable', detail: 'send_missing' }
          if (next.subscribe(scope, report).outcome !== 'confirmed')
            return { state: 'unavailable', detail: 'listener_missing' }
        }
        messages = next
      }
    }
  }
  if (scope && !messages) return { state: 'unavailable', detail }
  return { state: 'online', uin, receive: !!messages, send: !!messages?.canSend,
           features:messages?.features,
           detail: messages ? messages.detail || messages.members?.detail || 'main_window' : detail }
}

async function request(packet, event) {
  if (packet.name === 'session.qr') return qr()
  if (packet.name === 'session.continue') {
    const win = globalThis.loginWin
    if (!isLogin(win) || currentUin) return { outcome: 'rejected' }
    const clicked = await win.webContents.executeJavaScript(`(()=>{
      const btn = ${quickButton}
      if (!btn) return false
      btn.click()
      return true
    })()`)
    return { outcome: clicked ? 'confirmed' : 'rejected' }
  }
  const live = await status()
  if (scope) {
    if (clientMode && messages && live.state === 'online' && live.uin === scope.account)
      return messages.request(packet)
    if (messages && live.state === 'online' && live.uin === scope.account &&
        packet.name === 'message.send' && Number.isSafeInteger(packet.timeoutMs))
      return messages.send({ ...packet.data, account: scope.account }, packet.timeoutMs)
    return { outcome: 'rejected' }
  }
  if (messages && live.state === 'online' && live.uin === packet.data.account) {
    if (packet.name === 'message.subscribe') return messages.subscribe(packet.data, event)
    if (packet.name === 'message.send') return messages.send(packet.data)
  }
  return { outcome: 'rejected' }
}

function close() {
  clearAccount()
  try { login?.removeKernelLoginListener(loginEvents) } catch {}
}

const adapter = { status, request, close }
if (clientMode) adapter.client = client
else if (process.env.NS_QQ_TRIAL === '1') adapter.trial = trial
app.whenReady().then(() => connect(version, adapter, () => app.quit()))
app.once('before-quit', close)
