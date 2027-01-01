// Only drives a disposable webui-test container. No arbitrary target URL or user profile.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const secret = () => randomBytes(16).toString('hex')
const name = 'ns-browser-' + secret().slice(0, 12)
const tmpfs = ':uid=11001,gid=11001,mode=0700,size=16m'
const fixture = spawn('docker', ['run', '--rm', '-i', '--name', name, '--read-only',
  '--cap-drop=ALL', '--security-opt=no-new-privileges', '--log-driver=none',
  '--tmpfs', '/tmp'+tmpfs, '--tmpfs', '/run/secrets'+tmpfs,
  '-p', '127.0.0.1::6960', 'napsakuraneko/webui-test:' + version], {stdio:['pipe','pipe','inherit']})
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
  let faults=0, doctorReads=0, actions=0, updateReads=0, lastError=''
  page.on('pageerror',()=>faults++)
  page.on('response',r=>{
    const path = new URL(r.url()).pathname
    if (path.endsWith('/doctor')) doctorReads++
    if (path.endsWith('/updates')) updateReads++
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
    assert.equal(updateReads,0)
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
    assert.equal(updateReads,1)
    stage('release notice, mobile layout, manual copy and ignored version')
    await page.setViewportSize({width:375,height:812})
    let checks=0
    const updatePath='**/api/v1/updates'
    await page.route(updatePath,route=>{
      ++checks
      return route.fulfill({json:{status:'available',currentVersion:version,latestVersion:'9.1.2',
        checkedAt:'2027-01-11T12:00:00Z',cached:true,updateAvailable:true,
        release:{tag:'v9.1.2',name:'Test',publishedAt:'2027-01-10T12:00:00Z',
          notes:'<img src=x> '+ 'a'.repeat(2048),url:'https://github.com/ATMLuck/NapSakuraneko/releases/tag/v9.1.2'}}})
    })
    await page.reload()
    const dialog=page.getByRole('dialog')
    await dialog.waitFor()
    await fits()
    assert.equal(await dialog.locator('img').count(),0)
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:null, configurable:true}))
    await button('复制升级命令').click()
    await visible('请手动复制')
    assert.equal(await dialog.locator('input[readonly]').inputValue(),'bash upgrade.sh --to v9.1.2')
    await dialog.getByRole('checkbox').check()
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await page.reload()
    await checkQr()
    await button('Doctor 诊断').click()
    await visible('有新版本可用')
    assert.equal(checks,2)
    assert.equal(await dialog.count(),0)
    await button('检查更新').click()
    await dialog.waitFor()
    assert.equal(checks,3)
    await dialog.getByRole('checkbox').uncheck()
    await page.keyboard.press('Escape')
    await page.waitForFunction(()=>document.activeElement?.textContent.includes('检查更新'))
    await page.unroute(updatePath)
    await overview()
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
    await visible('等待配置 OneBot 令牌')
    await fits()
    stage('managed settings, input validation, saved scope and credential clearing')
    await button('运行配置').click()
    await page.waitForURL(origin+'/config')
    await visible('保存后重启 NapSakuraneko 生效')
    await fill('config-groups','1234,1234')
    await fill('config-password',password)
    await submit()
    await visible('群聊名单包含重复号码')
    await fill('config-groups','1234')
    const tokenInput=page.locator('#config-token')
    await visible('未配置 · 暂不连接')
    assert(await tokenInput.inputValue()==='')
    await button('生成随机令牌').click()
    const generated=await tokenInput.inputValue()
    assert(/^[0-9a-f]{64}$/.test(generated))
    await button('生成随机令牌').click()
    assert(generated!==await tokenInput.inputValue())
    assert.equal(await tokenInput.getAttribute('type'),'password')
    await button('显示令牌').click()
    assert.equal(await tokenInput.getAttribute('type'),'text')
    await button('隐藏令牌').click()
    // Keep the real system clipboard untouched.
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
      writeText: async text=>{ if (document.querySelector('#config-token').value!==text) throw Error('mismatch') }
    }}))
    await button('复制令牌').click()
    await visible('已复制，请在 OneBot 对端手动填写相同令牌')
    await fits()
    await submit()
    await visible('已保存，等待重启')
    assert.equal(await page.locator('#config-password').inputValue(),'')
    assert.equal(await page.locator('#config-token').inputValue(),'')
    await page.locator('details summary').click()
    await fits()
    await page.reload()
    await visible('已保存的配置尚未生效')
    await visible('已配置 · 留空保留')
    assert(await tokenInput.inputValue()==='')
    assert.equal(await page.locator('#config-groups').inputValue(),'1234')
    stage('mobile logs, filters and cancelled shutdown')
    await button('运行日志').click()
    await page.waitForURL(origin+'/logs')
    await visible('运行配置已保存')
    await button('收发消息').click()
    await visible('暂无符合条件的日志')
    await button('全部').click()
    await button('关机').click()
    await visible('docker compose -f deploy/compose.quick.yaml start napsakuraneko')
    await fill('control-password',password)
    await fits()
    await button('取消').click()
    await fits()
    stage('diagnostics, password change and login')
    await button('Doctor 诊断').click()
    await visible('目录所有权与权限体检')
    await page.getByText(version,{exact:true}).waitFor()
    await visible('发送回执')
    await visible('暂时无法获取版本信息')
    await fits()
    const reads=doctorReads
    await page.waitForResponse(r=>r.url().endsWith('/doctor') && r.ok())
    assert(doctorReads>reads)
    await page.reload()
    await visible('目录所有权与权限体检')
    await page.setViewportSize({width:1280,height:850})
    await security()
    const beforeLogin=updateReads
    await button('修改管理员密码').click()
    await fill('cur-pw',password)
    await fill('new-pw',replacement)
    await fill('confirm-new-pw',replacement)
    await submit()
    await login()
    await visible('QQ 已在线并完成身份核验')
    assert.equal(updateReads,beforeLogin+1)
    stage('restart, saved account confirmation, mismatch')
    await button('运行日志').click()
    await button('重启').click()
    assert.equal(await page.locator('#control-password').inputValue(),'')
    await fill('control-password',secret())
    await button('确认重启').click()
    await visible('管理员账号、密码或初始化引导码不正确')
    await fill('control-password',replacement)
    await button('确认重启').click()
    await visible('已接受重启请求')
    await send('restart')
    await login()
    await button('运行配置').click()
    await page.locator('#config-groups').waitFor()
    assert.equal(await page.locator('#config-groups').inputValue(),'1234')
    assert.equal(await page.getByText('已保存的配置尚未生效',{exact:false}).count(),0)
    await fits()
    await button('恢复默认').click()
    await fill('config-password',replacement)
    await button('确认恢复默认').click()
    await visible('已保存，等待重启')
    await visible('未配置 · 暂不连接')
    assert.equal(await page.locator('#config-groups').inputValue(),'')
    await overview()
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
    await visible('OneBot 反向 WS 已连接')
    stage('authenticated message preview, inert HTML and privacy toggle')
    await send('preview')
    await button('运行日志').click()
    await button('收发消息').click()
    await visible('<img src=x> 🌸')
    assert.equal(await page.locator('.entries img').count(),0)
    await fits()
    await button('隐藏正文').click()
    await visible('[正文已隐藏]')
    assert.equal(await page.getByText('<img src=x>',{exact:false}).count(),0)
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
    // This short-lived server only proxies HTTP. An unused dependency scan
    // can still be running when the proxy test closes the server.
    const dev=await createServer({
      server:{port:0,host:'127.0.0.1',open:false},
      optimizeDeps:{noDiscovery:true},
      logLevel:'error',
    })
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
    stage('authenticated shutdown without replay')
    await login()
    await button('运行日志').click()
    await button('关机').click()
    await fill('control-password',replacement)
    await button('确认关机').click()
    await visible('已接受关机请求')
    await visible('docker compose -f deploy/compose.quick.yaml start napsakuraneko')
    await send('shutdown')
    assert.equal(await page.locator('.entries').count(),0)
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
