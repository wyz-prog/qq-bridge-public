#!/usr/bin/env node
// 华为两档 reasoning 复读熔断补丁（幂等）
//
// 为什么有这个脚本：
//   officeace/openpangu-2.1-pro 在家会话里思考退化成「好。发。写。」，单轮 24685 字符、
//   77% 行重复、正文 0 字，只能人手中断（2026-11-21 实据）。参数层关不掉：
//   thinkingLevelMap.off=null、supportsReasoningEffort=false，只能在输出侧掐断。
//   做法是在 dsh-huawei-connect 的 shim.pipeStream 里逐个 SSE 块喂熔断器，
//   但插件一升级 node_modules 就被整包覆盖，所以收成脚本：升级后跑一次即可。
//
// 用法：
//   node scripts/patch-huawei-repeat-breaker.mjs          # 应用（自动备份）
//   node scripts/patch-huawei-repeat-breaker.mjs --dry    # 预演，不写
//
// 幂等：shim.mjs 里已有 DSH_REPEAT_BREAKER 标记就跳过；模块内容相同就跳过；
//       锚点对不上（上游改版）退出码非 0 并提示「需人工看」，绝不乱改。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const LIB = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-huawei-connect', 'lib')
const SHIM = path.join(LIB, 'shim.mjs')
const SRC = path.join(__dirname, 'huawei-repeat-breaker.mjs')
const DST = path.join(LIB, 'repeat-breaker.mjs')
const BACKUP = path.join(
  os.homedir(),
  '.dsh',
  '_backup-cordis-huawei-breaker-' + new Date().toISOString().slice(0, 10).replace(/-/g, ''),
)
const MARK = 'DSH_REPEAT_BREAKER'
const dry = process.argv.includes('--dry')

let failed = 0
const ok = (message) => console.log('  ✓ ' + message)
const skip = (message) => console.log('  - ' + message)
const bad = (message) => {
  failed += 1
  console.log('  ✗ ' + message)
}

if (!fs.existsSync(SHIM)) {
  console.error('找不到 shim：' + SHIM + '\n（dsh-huawei-connect 未安装？本次跳过）')
  process.exit(1)
}
if (!fs.existsSync(SRC)) {
  console.error('找不到模板：' + SRC)
  process.exit(1)
}

const template = fs.readFileSync(SRC, 'utf8')
const raw = fs.readFileSync(SHIM, 'utf8')
const eol = raw.includes('\r\n') ? '\r\n' : '\n'
const withEol = (text) => text.split('\n').join(eol)

// ① 模块文件
let moduleChanged = false
if (fs.existsSync(DST) && fs.readFileSync(DST, 'utf8') === template) {
  skip('repeat-breaker.mjs 已是最新')
} else {
  moduleChanged = true
  ok((dry ? '[预演] 将写入 ' : '写入 ') + DST)
}

// ② shim.mjs 的两处补丁
const anchorImport = "import { SessionGate } from './gate.mjs'"
const anchorLoop = [
  "      const source = platform === 'codearts' ? translateCodeArtsStream(stream) : passthroughSse(stream)",
  '      for await (const chunk of source) {',
  '        if (signal.aborted) break',
  '        response.write(chunk)',
  '      }',
].join(eol)

const nextImport = [
  anchorImport,
  "import { RepeatBreaker, repeatBreakerFallback } from './repeat-breaker.mjs' // " + MARK,
].join(eol)

const nextLoop = [
  "      const source = platform === 'codearts' ? translateCodeArtsStream(stream) : passthroughSse(stream)",
  '      // ' + MARK + ' 2026-11-21：华为两档 reasoning 复读熔断（阈值/原理见 repeat-breaker.mjs）',
  '      const breaker = new RepeatBreaker()',
  '      for await (const chunk of source) {',
  '        if (signal.aborted) break',
  '        if (breaker.push(String(chunk))) {',
  "          logger?.warn?.('[huawei-connect] reasoning repeat loop tripped: ' + JSON.stringify(breaker.snapshot()))",
  '          response.write(repeatBreakerFallback(model))',
  '          break',
  '        }',
  '        response.write(chunk)',
  '      }',
].join(eol)

let next = raw
if (next.includes(MARK)) {
  skip('shim.mjs 已打过熔断补丁')
} else {
  if (!next.includes(anchorImport)) {
    bad('shim.mjs 找不到 import 锚点（' + anchorImport + '），需人工看')
  } else {
    next = next.replace(anchorImport, nextImport)
    ok((dry ? '[预演] 将插入 ' : '插入 ') + 'shim.mjs import')
  }
  if (!next.includes(anchorLoop)) {
    bad('shim.mjs 找不到 pipeStream 循环锚点，需人工看')
  } else {
    next = next.replace(anchorLoop, nextLoop)
    ok((dry ? '[预演] 将替换 ' : '替换 ') + 'shim.mjs pipeStream 循环')
  }
}

if (failed > 0) {
  console.log('\n有锚点对不上，未写入任何文件。上游可能改版，需人工确认后再补。\n')
  process.exit(1)
}

if (dry) {
  console.log('\n（预演，未写入。去掉 --dry 落地）\n')
  process.exit(0)
}

// 备份 + 写入
if (moduleChanged || next !== raw) {
  fs.mkdirSync(BACKUP, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)
  if (next !== raw) {
    fs.copyFileSync(SHIM, path.join(BACKUP, 'shim.mjs.bak-' + stamp))
    fs.writeFileSync(SHIM, next, 'utf8')
    ok('shim.mjs 已写入，备份 ' + path.join(BACKUP, 'shim.mjs.bak-' + stamp))
  }
  if (moduleChanged) {
    if (fs.existsSync(DST)) fs.copyFileSync(DST, path.join(BACKUP, 'repeat-breaker.mjs.bak-' + stamp))
    fs.copyFileSync(SRC, DST)
    ok('repeat-breaker.mjs 已写入')
  }
}

console.log('\n完成。下一步：重启 DSH 生效（node scripts/ops.mjs dsh-restart --agent=... 或等 dsh-guard 下次拉起）。')
console.log('自测：node scripts/huawei-repeat-breaker.mjs --selftest\n')
