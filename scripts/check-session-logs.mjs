#!/usr/bin/env node
// 会话日志健康检查：宿主对 `developer/message` 有一条硬约束——声明的 turn/step
// 必须是当时「正在开着的那个 step」。违反了整份会话就 resume 不起来，报
// `SessionFormatError: developer/message does not match an open turn and step`。
//
// 2026-12-28 实测踩过：qq-inject-prune 早期版本挂在 agent/pre-step 上，在
// step/start 之前追加退休事件，把 QQ 私聊会话写坏（会话 25fb1c0a…）。
//
// 用法：
//   node scripts/check-session-logs.mjs                     # 只查 qq-bridge 的 agent 目录
//   node scripts/check-session-logs.mjs --dir=<绝对目录>     # 查别的目录
//   node scripts/check-session-logs.mjs --all                # 查 /home/user\.dsh\sessions 全部
//   node scripts/check-session-logs.mjs --fix                # 把违规事件改写成等价的空操作事件
// 退出码：0 = 无违规；1 = 有违规；2 = 用法/读盘错误。
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { zstdDecompressSync, zstdCompressSync } from 'node:zlib'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

export function splitFrames (buf) {
  const offs = []
  for (let i = 0; i + 3 < buf.length; i += 1) if (buf.compare(MAGIC, 0, 4, i, i + 4) === 0) offs.push(i)
  return offs.map((start, i) => buf.subarray(start, i + 1 < offs.length ? offs[i + 1] : buf.length))
}

function frameText (frame) {
  try { return zstdDecompressSync(frame).toString('utf8') } catch { return null }
}

/** 逐事件算出「当时开着的 turn/step」，返回违规的 developer/message 的位置信息。 */
export function findViolations (rows) {
  let turn = null
  let step = null
  let stepOpen = false
  const bad = []
  for (const row of rows) {
    const data = row?.data ?? {}
    if (row.type === 'turn/start') { turn = data.turn; step = null; stepOpen = false }
    else if (row.type === 'step/start') { step = data.step; stepOpen = true }
    else if (row.type === 'step/end') { stepOpen = false }
    else if (row.type === 'turn/end') { turn = null; step = null; stepOpen = false }
    else if (row.type === 'developer/message') {
      const declaredTurn = data.turn
      const declaredStep = data.step
      const ok = stepOpen && declaredTurn === turn && declaredStep === step
      if (!ok) bad.push({ seq: row.seq, declaredTurn, declaredStep, openTurn: turn, openStep: step, stepOpen, kind: data?.message?.source?.kind })
    }
  }
  return bad
}

function pickInertData (rows) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i]?.type === 'model/selection') return rows[i].data
  }
  return null
}

/** 读一份日志，返回 {rows, frames, texts}。 */
export function loadLog (file) {
  const buf = readFileSync(file)
  const frames = splitFrames(buf)
  const texts = frames.map(frameText)
  const rows = []
  for (const text of texts) {
    if (!text) continue
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch { /* 半行/损坏行留给宿主判断 */ }
    }
  }
  return { buf, frames, texts, rows }
}

/** 帧内改写违规事件：换成等价的空操作事件（同一 seq、无 surfaceOp），其余字节原样保留。 */
export function fixLog (file, { rows, frames, texts }) {
  const inert = pickInertData(rows)
  let rewritten = 0
  const out = []
  for (let i = 0; i < frames.length; i += 1) {
    const text = texts[i]
    if (!text) { out.push(frames[i]); continue }
    const lines = text.split('\n')
    let dirty = false
    const next = lines.map((line) => {
      if (!line.trim()) return line
      let row
      try { row = JSON.parse(line) } catch { return line }
      if (row.type !== 'developer/message' || !row.seq) return line
      // 只有「真的不合规」才改；合规的原样保留
      if (!isRowBad(row, rows)) return line
      const replacement = { type: 'model/selection', seq: row.seq, time: row.time, data: inert }
      dirty = true
      rewritten += 1
      return JSON.stringify(replacement)
    })
    out.push(dirty ? zstdCompressSync(Buffer.from(next.join('\n'), 'utf8')) : frames[i])
  }
  if (rewritten > 0 && inert) {
    writeFileSync(`${file}.bak-logcheck-${Date.now()}`, readFileSync(file))
    writeFileSync(file, Buffer.concat(out))
  }
  return rewritten
}

function isRowBad (row, rows) {
  const bad = findViolations(rows)
  return bad.some((item) => item.seq === row.seq)
}

function listSessionDirs (root) {
  const dirs = []
  let entries = []
  try { entries = readdirSync(root, { withFileTypes: true }) } catch { return dirs }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(root, entry.name)
    const candidate = join(path, 'session.v4.jsonl.zstd')
    try { if (statSync(candidate).isFile()) { dirs.push(candidate); continue } } catch { /* 不是会话目录 */ }
    dirs.push(...listSessionDirs(path))
  }
  return dirs
}

function main () {
  const args = process.argv.slice(2)
  const all = args.includes('--all')
  const fix = args.includes('--fix')
  const dirArg = args.find((item) => item.startsWith('--dir='))
  const searchRoot = dirArg
    ? dirArg.slice('--dir='.length)
    : all
      ? join(homedir(), '.dsh', 'sessions')
      : join(process.env.USERPROFILE ?? homedir(), '.dsh', 'sessions', '--D-qq-bridge-state-agents--')
  const files = listSessionDirs(searchRoot)
  if (files.length === 0) { console.error(`没找到会话日志：${searchRoot}`); process.exit(2) }
  let total = 0
  for (const file of files) {
    const loaded = loadLog(file)
    const bad = findViolations(loaded.rows)
    if (bad.length === 0) { console.log(`ok  ${file.split(/[\\/]/).slice(-2)[0]}`); continue }
    total += bad.length
    console.log(`BAD ${file}`)
    for (const item of bad.slice(0, 10)) {
      console.log(`    seq=${item.seq} 声明=${item.declaredTurn}:${item.declaredStep} 实际开着的=${item.openTurn}:${item.openStep} stepOpen=${item.stepOpen} kind=${item.kind ?? '?'}`)
    }
    if (fix) {
      const n = fixLog(file, loaded)
      console.log(`    已改写 ${n} 条为等价的 model/selection（原文件带 .bak-logcheck 备份）`)
    }
  }
  console.log(`\n共 ${files.length} 份日志，违规 ${total} 条${fix && total > 0 ? '（已修）' : ''}`)
  process.exit(total === 0 || fix ? 0 : 1)
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('check-session-logs.mjs')) main()
