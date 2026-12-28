#!/usr/bin/env node
/**
 * 从 CDP 浏览器抓取当前登录的 dumate(百度搭子)账号登录态，落库到 dumate-provider 的 state.json。
 *
 * 用法：
 *   node scripts/capture-dumate-account.mjs            # 抓当前登录号 → 落库为下一个空位(a3/a4…)，dry-run 只打印
 *   node scripts/capture-dumate-account.mjs --apply    # 真正写入两份 state.json
 *
 * 设计要点：
 *  - cookie 只取插件需要的四件套（BDUSS / STOKEN / bce-user-info / bce-sessionid），与 a1/a2 格式一致。
 *  - 每个账号绑独立设备 ID（localStorage 的 dumate_analytics_device_id / DUMATE_ID），防"同设备多号"风控。
 *  - 校验 BDUSS 与现有号不同（防止误把已登录的旧号重复入库）。
 *  - 两份 state 都写（~/.dsh 与 DSH_HOME/dumate-provider），每份先备份 .bak-capture-<ts>。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

const APPLY = process.argv.includes('--apply')
const PY = '/home/user/.workbuddy/binaries/python/envs/default/Scripts/python.exe'
const CDP_PY = '/home/user/.workbuddy/skills/browser-cdp/scripts/cdp.py'
const WANT = ['BDUSS', 'STOKEN', 'bce-user-info', 'bce-sessionid']

// 1. 通过 CDP 抓 cookie + 设备 ID（注意 cdp.py 的 send() 返回的是 result 本体）
const pyScript = `
import sys, json
sys.path.insert(0, r"/home/user/.workbuddy/skills/browser-cdp/scripts")
from cdp import list_targets, Tab
t = Tab(list_targets()[0])
t.send("Network.enable", {})
cs = t.send("Network.getAllCookies", {}).get('cookies', [])
sel = {}
for c in cs:
    n = c.get('name')
    if n in ${JSON.stringify(WANT)} and n not in sel and 'baidu' in c.get('domain', ''):
        sel[n] = c.get('value')
dev = t.eval("localStorage.getItem('dumate_analytics_device_id')")
dum = t.eval("localStorage.getItem('DUMATE_ID')")
cookie = '; '.join(f"{k}={sel[k]}" for k in ${JSON.stringify(WANT)} if k in sel)
print(json.dumps({'cookie': cookie, 'keys': list(sel.keys()), 'deviceId': dev, 'dumateId': dum}))
`
const raw = execFileSync(PY, ['-c', pyScript], { encoding: 'utf8' }).trim()
const cap = JSON.parse(raw)

if (!cap.keys.includes('BDUSS')) {
  console.error('未抓到 BDUSS —— 浏览器可能未登录，先扫码登录再跑本脚本')
  process.exit(1)
}

const cookie = cap.cookie
const files = [
  path.join(os.homedir(), '.dsh', 'dumate-provider', 'state.json'),
  'D:/agent-data/.dsh/dumate-provider/state.json',
]
// 两个路径可能是同一物理文件（~/.dsh 与 D:/agent-data/.dsh 目录 junction），
// fs.realpathSync 归一化后去重，避免同一次运行对同一文件写入两次（产生重复账号）。
const uniqFiles = [...new Set(files.filter((f) => fs.existsSync(f)).map((f) => fs.realpathSync(f)))]
if (uniqFiles.length !== files.filter((f) => fs.existsSync(f)).length) {
  console.log('注：两个 state 路径指向同一物理文件，已去重为单次写入')
}

// 2. 用第一份 state 判断新账号 id + BDUSS 是否重复
const base = JSON.parse(fs.readFileSync(files[0], 'utf8'))
const bdu = (s) => (s.match(/BDUSS=([^;]+)/) || [])[1] || ''
const dup = base.accounts.find((a) => bdu(a.cookie) === bdu(cookie))
if (dup) {
  console.error(`BDUSS 与现有账号 ${dup.id}(${dup.name}) 相同 —— 这是同一个号，别重复入库`)
  process.exit(1)
}
const used = new Set(base.accounts.map((a) => a.id))
let idx = base.accounts.length + 1
while (used.has(`a${idx}`)) idx += 1
const newId = `a${idx}`

console.log('抓取结果:')
console.log('  keys:', cap.keys.join(', '))
console.log('  cookie 长度:', cookie.length)
console.log('  BDUSS 前缀:', bdu(cookie).slice(0, 16))
console.log('  deviceId:', cap.deviceId)
console.log('  dumateId:', cap.dumateId)
console.log('  新账号 id:', newId)
console.log('  现有账号:', base.accounts.map((a) => a.id).join(', '))
if (!APPLY) {
  console.log('\n[dry-run] 加 --apply 真正写入')
  process.exit(0)
}

// 3. 写入 state（先备份；路径去重后同一文件只写一次）
const now = Date.now()
for (const f of uniqFiles) {
  if (!fs.existsSync(f)) { console.log('跳过（文件不存在）:', f); continue }
  fs.copyFileSync(f, f + '.bak-capture-' + now)
  const j = JSON.parse(fs.readFileSync(f, 'utf8'))
  const account = {
    id: newId,
    name: `百度搭子·账号${idx}`,
    cookie,
    enabled: true,
    priority: base.accounts.length,
    createdAt: now,
    lastError: '',
    lastOkAt: 0,
    tokenExpiresAt: 0,
    deviceId: cap.deviceId,
    dumateId: cap.dumateId,
    checkin: { date: '', ok: false, points: 0, at: 0 },
    balance: { remaining: 0, used: 0, granted: 0, at: 0, isSubscribed: false, packages: [], external: [], nextExpiryAt: 0 },
  }
  j.accounts.push(account)
  j.updatedAt = now
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n')
  console.log('写入', f, '→', j.accounts.map((a) => a.id).join(', '))
}
console.log('\n完成。记得重启 DSH 让插件重新 load state（改 state 不重启 = 没改）。')
