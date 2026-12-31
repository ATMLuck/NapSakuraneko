// Only drives a disposable webui-test container. No arbitrary target URL or user profile.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const secret = () => randomBytes(16).toString('hex')
const name = 'ns-browser-' + secret().slice(0, 12)
const tmpfs = ':uid=11001,gid=11001,mode=0700,size=16m'
const fixture = spawn('docker', ['run', '--rm', '-i', '--name', name, '--read-only',
  '--cap-drop=ALL', '--security-opt=no-new-privileges', '--log-driver=none',
  '--tmpfs', '/tmp'+tmpfs, '--tmpfs', '/run/secrets'+tmpfs,
  '-p', '127.0.0.1::6960', 'napsakuraneko/webui-test:0.8.0'], {stdio:['pipe','pipe','inherit']})
const exited = once(fixture,'exit')
const lines = createInterface({input:fixture.stdout})[Symbol.asyncIterator]()
async function send(command) {
  fixture.stdin.write(command+'\n')
  const timer = setTimeout(()=>fixture.stdin.end(),15000)
  try {
    const {value} = await lines.next()
    assert(value==='ok','fixture failed')
  } finally { clearTimeout(timer) }
}

let browser
let step = 'startup'
function stage(label) { step = label; console.log('Checking',label) }
try {
  const setup = secret(), password = secret(), replacement = secret()
  await send(setup)
  const origin = 'http://'+execFileSync('docker',['port',name,'6960/tcp'],{encoding:'utf8'}).trim()
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  browser = await chromium.launch(process.env.NS_CHROMIUM
    ? {executablePath:process.env.NS_CHROMIUM}
    : {channel:'chrome'})
  const ctx = await browser.newContext({reducedMotion:'reduce'})
  const page = await ctx.newPage()
  page.setDefaultTimeout(9000)
  let faults=0, doctorReads=0, actions=0, lastError=''
  page.on('pageerror',()=>faults++)
  page.on('response',r=>{
    const path = new URL(r.url()).pathname
    if (path.endsWith('/doctor')) doctorReads++
    if (path.endsWith('/continue')) actions++
    if (r.status()>=400) lastError=path+' '+r.status()
  })
  await ctx.route('**/*',route=>{
    if (new URL(route.request().url()).origin===origin) return route.continue()
    faults++
    return route.abort()
  })
  const button = name=>page.getByRole('button',{name,exact:true})
  const fill = (id,value)=>page.locator('#'+id).fill(value)
  const submit = ()=>page.locator('button[type="submit"]').click()
  const visible = text=>page.getByText(text,{exact:false}).first().waitFor()
  const qr = page.locator('img.qr-img')
  const overview = ()=>button('总览与登录').click()
  const security = ()=>button('账号与安全').click()
  const login = async ()=>{
    await fill('login-user','test_admin')
    await fill('login-pass',replacement)
    await submit()
    await page.waitForURL(origin+'/console')
  }
  async function checkQr() {
    await qr.waitFor()
    await page.waitForFunction(()=>document.querySelector('img.qr-img')?.naturalWidth===196)
    assert(await qr.evaluate(img=>img.width===196 && img.height===196 && img.naturalHeight===196))
  }
  const fits = async()=>{
    const overflow = await page.evaluate(()=>{
      if (document.documentElement.scrollWidth<=innerWidth) return []
      return [innerWidth, document.documentElement.scrollWidth, ...[...document.querySelectorAll('body *')]
        .filter(el=>el.getBoundingClientRect().right > innerWidth+1)
        .map(el=>el.tagName+'.'+el.classList[0]).slice(0,12)]
    })
    if (overflow.length) console.error('Overflow:',overflow)
    assert.equal(overflow.length,0)
  }
  try {
    stage('SPA, CSP, gateway outage, health probe and recovery')
    await page.route('**/api/v1/auth/state',route=>route.fulfill({
      status:502, contentType:'text/html', body:'<main>Gateway</main>'
    }),{times:1})
    const entry=await page.goto(origin+'/')
    assert(entry.ok() && entry.headers()['content-security-policy'].includes("default-src 'self'"))
    await visible('unexpected_response')
    await button('探测 /healthz').click()
    await visible('live=true')
    await button('重试连接管理服务').click()
    await page.waitForURL(origin+'/setup')
    stage('setup, simultaneous setup rejection, authenticated synthetic image')
    const other = await browser.newPage()
    await other.goto(origin+'/')
    await other.waitForURL(origin+'/setup')
    await fill('setup-code',setup)
    await fill('setup-user','test_admin')
    await fill('setup-pass',password)
    await fill('setup-confirm',password)
    await submit()
    await checkQr()
    await other.locator('#setup-code').fill(setup)
    await other.locator('#setup-user').fill('second_admin')
    await other.locator('#setup-pass').fill(password)
    await other.locator('#setup-confirm').fill(password)
    const rejected = other.waitForResponse(r=>r.url().endsWith('/auth/setup'))
    await other.locator('button[type="submit"]').click()
    assert.equal((await rejected).status(),403)
    await other.waitForURL(origin+'/login')
    await other.close()
    await page.reload()
    await checkQr()
    await fits()
    await page.setViewportSize({width:375,height:812})
    await fits()
    await checkQr()
    await button('切换至星夜主题').click()
    await page.locator('html[data-theme=night]').waitFor()
    stage('expiry, manual refresh, phone confirmation, binding')
    await send('qr_expired')
    await page.route('**/api/v1/qq/login/refresh', route=>route.fulfill({
      status:403, json:{error:'csrf'}
    }),{times:1})
    await button('刷新过期二维码').click()
    await visible('安全令牌已刷新')
    await button('刷新过期二维码').click()
    await checkQr()
    await send('confirm_phone')
    await visible('请在手机 QQ 上确认登录')
    assert.equal(await qr.count(),0)
    await send('online')
    await visible('QQ 已在线并完成身份核验')
    await visible('ready=false')
    await visible('反向 WS 已连通 AstrBot')
    await fits()
    stage('diagnostics, password change and login')
    await button('Doctor 诊断').click()
    await visible('目录所有权与权限体检')
    await visible('发送回执')
    await fits()
    const reads=doctorReads
    await page.waitForResponse(r=>r.url().endsWith('/doctor') && r.ok())
    assert(doctorReads>reads)
    await page.reload()
    await visible('目录所有权与权限体检')
    await page.setViewportSize({width:1280,height:850})
    await security()
    await button('修改管理员密码').click()
    await fill('cur-pw',password)
    await fill('new-pw',replacement)
    await fill('confirm-new-pw',replacement)
    await submit()
    await login()
    await visible('QQ 已在线并完成身份核验')
    stage('restart, saved account confirmation, mismatch')
    await send('restart')
    await login()
    await page.route('**/api/v1/qq/login/continue',route=>route.fulfill({
      status:409, json:{error:'login_unavailable'}
    }),{times:1})
    await button('使用已保存账号快速登录').click()
    await button('确认执行一次快速登录').click()
    await visible('login_unavailable')
    await page.route('**/api/v1/qq/login/continue',route=>route.fulfill({
      status:504, json:{error:'outcome_unknown'}
    }),{times:1})
    await button('使用已保存账号快速登录').click()
    await button('确认执行一次快速登录').click()
    await visible('outcome_unknown')
    await button('使用已保存账号快速登录').click()
    assert.equal(actions,2)
    await button('确认执行一次快速登录').click()
    await visible('请在手机 QQ 上确认登录')
    assert.equal(actions,3)
    await send('mismatch')
    await visible('检测到 QQ 身份冲突')
    await send('online')
    await visible('QQ 已在线并完成身份核验')
    stage('administrator recheck, unbind, reset, account lock, logout')
    await security()
    await button('解绑当前 QQ 账号').click()
    await fill('unbind-pw',secret())
    await submit()
    await visible('invalid_credentials')
    await fill('unbind-pw',replacement)
    await submit()
    await visible('尚未绑定（开箱待首次登录）')
    await send('reset')
    await overview()
    await checkQr()
    await send('locked')
    await login()
    await button('使用已保存账号快速登录').waitFor()
    await security()
    await visible('配置硬锁定')
    assert.equal(await button('解绑当前 QQ 账号').count(),0)
    await page.locator('.logout-btn').click()
    await page.waitForURL(origin+'/login')
    assert(await page.evaluate(()=>[...Object.keys(localStorage), ...Object.keys(sessionStorage)]
      .every(k=>['ns_ui_theme','ns_ui_motion'].includes(k))))
    assert.equal((await ctx.cookies()).length,0)
    stage('rate limit countdown and Vite proxy origin')
    await page.route('**/api/v1/auth/login',route=>route.fulfill({
      status:429, headers:{'Retry-After':'2'}, json:{error:'rate_limited'}
    }),{times:1})
    await fill('login-user','test_admin')
    await fill('login-pass',secret())
    await submit()
    await visible('rate_limited')
    assert(await page.locator('button[type="submit"]').isDisabled())
    await button('安全登录控制台').waitFor()
    process.env.NS_API_TARGET=origin
    const dev=await createServer({server:{port:0,host:'127.0.0.1',open:false},logLevel:'error'})
    try {
      await dev.listen()
      const local='http://127.0.0.1:'+dev.httpServer.address().port
      assert.equal((await fetch(local+'/healthz')).status,200)
      const result=await fetch(local+'/api/v1/auth/login',{
        method:'POST',headers:{Origin:local,'Content-Type':'application/json'},
        body:JSON.stringify({username:'test_admin',password:replacement})
      })
      assert.equal(result.status,200)
      assert((await result.json()).authenticated)
    } finally { await dev.close() }
    assert.equal(faults,0)
    console.log('Browser integration passed')
  } catch (error) {
    console.error('Last HTTP failure:',lastError || 'none','page errors:',faults)
    throw error
  }
} catch (error) {
  // Avoid dumping URLs with data, browser arguments, payloads or filled form values.
  console.error('Failed:',step,error.name,error.stack?.split('\n').find(line=>line.includes('browser-test.mjs:')))
  process.exitCode=1
} finally {
  fixture.stdin.end()
  const timeout=setTimeout(()=>fixture.kill(),10000)
  await browser?.close()
  const [code]=await exited
  clearTimeout(timeout)
  if (code!==0) process.exitCode=1
}
