#!/usr/bin/env node
// 修 dsh-pet-watch 场景动作缺 surface 参数（2026-11-21）
//
// 现象：watch_loop.py 的 play_anim 只发 /dsh-pet-7340/anim?pet=main + {"name":...}，
//   dsh-pet 0.2.2 起该路由 POST 必须带 surface=web|desktop|both|any，
//   缺了就返回 `bad-request: surface 必填`，宠物场景动作全部静默失败
//   （desktop.log 2026-11-21 23:06 实证）。
//
// 为什么用 any 而不是 desktop：实测本机 main 宠物当前显示模式是 web，
//   surface=desktop 会被拒（pet-not-displayed）；any 两种显示都覆盖，不绑死模式。
//
// 幂等：URL 里已有 surface= 就跳过；锚点不匹配退出 1，不乱改。
// 用法：node scripts/patch-pet-watch-surface.mjs [--dry]
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const FILE = 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-pet-watch/watch_loop.py'
const BACKUP = path.join(os.homedir(), '.dsh', '_backup-pet-watch-20261121')
const MARK = 'surface=any'
const dry = process.argv.includes('--dry')

const anchor = '"/dsh-pet-7340/anim?pet=" + urllib.parse.quote(pet)'
const replacement = '"/dsh-pet-7340/anim?surface=any&pet=" + urllib.parse.quote(pet)'

if (!fs.existsSync(FILE)) {
  console.error('找不到 watch_loop.py：' + FILE + '\n（dsh-pet-watch 未安装？本次跳过）')
  process.exit(1)
}

const raw = fs.readFileSync(FILE, 'utf8')
if (raw.includes(MARK)) {
  console.log('  - watch_loop.py 已带 surface=any，跳过')
  process.exit(0)
}
if (!raw.includes(anchor)) {
  console.error('找不到 play_anim 的 URL 锚点，上游可能改版，需人工看：\n  ' + anchor)
  process.exit(1)
}

const next = raw.replace(anchor, replacement)
if (dry) {
  console.log('  ✓ [预演] 将在 play_anim 的 URL 上补 surface=any（未写入）')
  process.exit(0)
}

fs.mkdirSync(BACKUP, { recursive: true })
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)
const backup = path.join(BACKUP, 'watch_loop.py.bak-' + stamp)
fs.copyFileSync(FILE, backup)
fs.writeFileSync(FILE, next, 'utf8')
console.log('  ✓ play_anim 已补 surface=any')
console.log('  ✓ 备份 ' + backup)
console.log('\n注意：修改的是运行中的 watch_loop.py，下一次 pet-watch 轮询（≤60s）即生效，无需重启 DSH。')
