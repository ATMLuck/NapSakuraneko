'use strict'
// Local image only. With --pair, also test a fresh stock AstrBot. Disposable volumes, no uplink,
// no published ports, no real login. Log checks only with QR disabled and a pre-seeded test administrator.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const image = process.argv.includes('--candidate') ? 'napsakuraneko:candidate' : 'napsakuraneko:quick'
const pair = process.argv.includes('--pair')
const name = 'ns-quick-check-' + randomBytes(8).toString('hex')
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), name + '-'))
const env = { ...process.env, COMPOSE_PROFILES:'', NS_CLIENT_IMAGE:image, NS_ASTRBOT_IMAGE:'', COMPOSE_DISABLE_ENV_FILE:'1' }
function run(bin, args, input) {
  const p = spawnSync(bin, args, {cwd, env, input, timeout:180000, windowsHide:true})
  if (p.status !== 0) {
    if (p.stderr) console.error(p.stderr.toString().slice(-550))
    throw Error(bin + ' ' + args[0] + ' failed')
  }
  return p.stdout
}
const compose = (...args) => run('docker', ['compose','-p',name,'-f','compose.yaml','-f','offline.yaml',...args])
const check = async () => {
  for(let n=0; n<20; n++) {
    const s=JSON.parse(compose('exec','-T','napsakuraneko','napsakuraneko','status','--json'))
    assert(s.wsState==='waiting_token' && s.wsFailures===0 && s.wsGeneration===0)
    assert(s.live && s.webuiEnabled && !s.online && !s.ready && !s.access.validation &&
      !s.access.privateCount && !s.access.groupCount && !s.access.allowAllGroups && !s.access.allowAllPrivate)
    if (s.bridge) break
    assert(n<19,'QQ IPC did not connect')
    await delay(1000)
  }
  compose('exec','-T','napsakuraneko','bash','-ec',`
test ! -e /run/secrets/onebot_token
exec 3<>/dev/tcp/127.0.0.1/6960
printf 'GET /healthz HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3
grep -q '"live":true' <&3
`)
}
async function checkPair() {
  const plan = JSON.parse(compose('--profile','pair','config','--format','json'))
  assert.deepEqual(Object.keys(plan.services).sort(),['astrbot','napsakuraneko'])
  const bot = plan.services.astrbot
  assert(!bot.command && !bot.entrypoint && !bot.environment && !bot.ports?.length)
  assert(bot.volumes.length===1 && bot.volumes[0].target==='/AstrBot/data')
  assert(!plan.volumes.astrbot_data.external && plan.volumes.astrbot_data.name.startsWith(name+'_'))
  console.log('Checking optional unmodified AstrBot')
  compose('--profile','pair','up','-d','--no-build','--pull','never','--wait','--wait-timeout','110')
  compose('exec','-T','astrbot','python','-c',`
import pathlib, json
cfg=json.loads(pathlib.Path('/AstrBot/data/cmd_config.json').read_text(encoding='utf-8-sig'))
assert cfg["platform"]==[]
assert not pathlib.Path('/run/ns-pair').exists()
`)
  await check()
}
// Recreate only the disposable client. Disable QR output and pre-seed a
// synthetic setup code inside tmpfs so the lifecycle test can inspect markers.
async function checkControls() {
  console.log('Checking restart, clean shutdown and operator recovery')
  const botId = pair ? compose('--profile','pair','ps','-q','astrbot').toString().trim() : ''
  fs.writeFileSync(path.join(cwd,'controls.yaml'), `services:
  napsakuraneko:
    restart: on-failure
    logging: !override {driver: json-file, options: {max-size: "1m", max-file: "1"}}
    tmpfs:
      - /run/secrets:uid=11001,gid=11001,mode=0700,size=1m
      - /etc/napsakuraneko:uid=11001,gid=11001,mode=0700,size=1m
    entrypoint:
      - bash
      - -ec
      - |
        umask 077
        cat /proc/sys/kernel/random/uuid > /run/secrets/webui_setup_code
        sed 's/"logQrCode": true/"logQrCode": false/' /usr/share/napsakuraneko/default.json >/etc/napsakuraneko/config.json
        grep -q '"logQrCode": false' /etc/napsakuraneko/config.json
        exec /usr/local/bin/start-probe
`)
  const test=(...args)=>compose('-f','controls.yaml',...args)
  const plan=JSON.parse(test('config','--format','json'))
  assert(plan.networks.default.internal && !plan.services.napsakuraneko.ports?.length)
  assert(plan.services.napsakuraneko.restart==='on-failure' && plan.services.napsakuraneko.logging.driver==='json-file')
  test('up','-d','--no-build','--pull','never','--wait','--wait-timeout','90','napsakuraneko')
  await check()
  const id=test('ps','-q','napsakuraneko').toString().trim()
  assert(/^[a-f0-9]{64}$/.test(id))
  const exec=(cmd,input)=>run('docker',['exec','-i',id,'bash','-ec',cmd],input).toString()
  const password=randomBytes(20).toString('hex')
  const identity={username:'test_admin',password}
  let cookie='', csrf=''
  function http(route,body) {
    const content=body?JSON.stringify(body):''
    const packet=[(body?'POST':'GET')+' /api/v1/'+route+' HTTP/1.1','Host: localhost','Connection: close',
      'Content-Type: application/json','Content-Length: '+Buffer.byteLength(content),
      'Cookie: '+cookie,'X-NS-CSRF: '+csrf,'',content].join('\r\n')
    const raw=exec('{ exec 3<>/dev/tcp/127.0.0.1/6960; } 2>/dev/null; cat >&3; cat <&3',packet)
    const [headers,json]=raw.split('\r\n\r\n')
    assert(/^HTTP\/1\.1 20[02] /.test(headers),'HTTP check failed: '+route)
    const data=JSON.parse(json)
    if (data.authenticated) {
      cookie=headers.match(/Set-Cookie: (ns_session=[a-f0-9]+)/i)[1]
      csrf=data.csrfToken
    }
    return data
  }
  const setupCode=exec('cat /run/secrets/webui_setup_code').trim()
  assert(http('auth/setup',{...identity,setupCode}).authenticated)
  const logs=http('logs')
  assert(logs.controlEnabled && logs.entries.some(e=>e.message==='客户端桥接已连接'))
  assert(http('service/restart',{password}).accepted)
  let restored=false
  for(let i=0;i<30;i++) {
    await delay(700)
    try {
      const status=http('auth/state')
      if(status.initialized && !status.authenticated) { restored=true; break }
    } catch { /* service still restarting */ }
  }
  assert(restored,'Session survived restart or client unavailable')
  await check()
  assert(http('auth/login',identity).authenticated)
  assert(http('service/shutdown',{password}).accepted)
  let state
  for(let i=0;i<25;i++) {
    await delay(600)
    state=run('docker',['inspect','--format','{{.State.Status}} {{.State.ExitCode}} {{.RestartCount}}',id]).toString().trim()
    if(state==='exited 0 0') break
  }
  assert(state==='exited 0 0','Container did not stay stopped')
  const output=run('docker',['logs',id]).toString()
  assert(![setupCode,password,cookie,csrf,'QR-BEGIN','setup code:'].some(s=>output.includes(s)))
  assert(output.includes('已接受管理员重启请求') && output.includes('已接受管理员关机请求'))
  assert.equal(output.split('核心服务已启动').length,3)
  if (pair) assert(botId && botId===compose('--profile','pair','ps','-q','astrbot').toString().trim())
  test('start','napsakuraneko')
  test('up','-d','--no-build','--pull','never','--wait','--wait-timeout','90','napsakuraneko')
  await check()
  assert(http('auth/login',identity).authenticated)
}
async function main() {
  let launched=false
  try {
    const bundle=run('docker',['run','--pull','never','--rm','--network','none','--cap-drop','ALL',image,'bundle'])
    run('tar',['-xf','-','compose.yaml','seccomp-qq.json','NOTICE.txt','Apache-2.0'],bundle)
    for (const [file,source] of [['compose.yaml','compose.quick.yaml'],['seccomp-qq.json','seccomp-qq.json']]) {
      assert(fs.readFileSync(path.join(cwd,file)).equals(fs.readFileSync(path.join(__dirname,source))), 'Rebuild the image first')
    }
    const defaults=JSON.parse(run('docker',['compose','-f','compose.yaml','config','--format','json']))
    assert.deepEqual(Object.keys(defaults.services),['napsakuraneko'])
    assert.equal(defaults.services.napsakuraneko.container_name,'napsakuraneko')
    assert.equal(defaults.services.napsakuraneko.pull_policy,'never')
    // A separate Compose project alone cannot isolate an explicit container name.
    fs.writeFileSync(path.join(cwd,'offline.yaml'), `networks:
  default:
    internal: true
services:
  astrbot: &offline
    restart: "no"
    logging: !override {driver: none}
    ports: !override []
  napsakuraneko:
    <<: *offline
    container_name: ${name}-napsakuraneko
`)
    const plan=JSON.parse(compose('config','--format','json'))
    assert.equal(plan.services.napsakuraneko.container_name,name+'-napsakuraneko')
    assert(plan.networks.default.internal && Object.keys(plan.services).length===1 && plan.services.napsakuraneko && !plan.services.napsakuraneko.depends_on)
    assert(Object.values(plan.volumes).every(v=>!v.external && v.name.startsWith(name+'_')))
    assert(plan.services.napsakuraneko.volumes.length===2 && !plan.volumes.onebot_secret)
    for(const service of Object.values(plan.services)) {
      assert(!service.build && !service.ports?.length && service.logging.driver==='none')
      assert(service.volumes.every(v => v.type==='volume'))
    }
    const up=()=>compose('up','-d','--no-build','--pull','never','--wait','--wait-timeout','110')
    launched=true
    console.log('Testing cold start in offline project', name)
    up()
    await check()
    console.log('Checking persistence after recreate')
    const marker='/var/lib/napsakuraneko/.standalone-check'
    compose('exec','-T','napsakuraneko','touch',marker)
    compose('down','--timeout','12')
    up()
    await check()
    compose('exec','-T','napsakuraneko','test','-f',marker)
    if (pair) await checkPair()
    await checkControls()
    console.log('Standalone deployment passed')
  } finally {
    if (launched) compose('--profile','pair','down','--volumes','--timeout','12')
    for(const file of ['compose.yaml','seccomp-qq.json','NOTICE.txt','Apache-2.0','offline.yaml','controls.yaml'])
      fs.rmSync(path.join(cwd,file),{force:true})
    fs.rmdirSync(cwd)
  }
}
main().catch(e=>{ console.error(e.message); process.exitCode=1 })
