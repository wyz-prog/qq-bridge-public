// 2026-12-27：发送幂等账本的写入时机。
//
// 现场：bridge-send-messages.js 与 bridge-send-text.js 都在 await 发送**之前**
// 就把这条文本写进 recentSendLedger。发送失败时账本里已经记着「这条发过了」，
// 之后任何重试都会被 isDuplicateSend 拦成「近期已发过同句」，永久发不出去。
// 表现就是「我给她发消息她不回」，而她那边只留一行 log，调用方还当已经说过话了。
//
// 这个测试锁的是**顺序本身**：
//   ① 失败也占位 → 重试被拦（修复前的 bug，作为反例留着）
//   ② 失败不占位 → 重试放行（修复后应当如此）
//   ③ 成功占位后 → 同一句复读仍被拦（防重复没有被削弱）
//
// 纯函数驱动，不碰 QQ 连接、不写磁盘、不发任何真实消息。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDuplicateSend } from '../src/repeat-guard.js'

const NOW = 1_800_000_000_000
// 27 个汉字：走 ≥12 字的长窗口径，且是普通陈述句（不是报幕、不是问句、不是应声），
// 确保命中的只有「账本里有没有这条」，而不是别的闸。
const LONG = '我今天下午去了一趟城西的旧书市，顺手翻到一本九三年印的散文集'

test('反例：失败也占位 → 重试被幂等闸拦下（修复前丢消息的链路）', () => {
  const ledgerOld = [{ text: LONG, ts: NOW, time: NOW }]
  assert.equal(
    isDuplicateSend(ledgerOld, LONG, NOW + 5000, 90000),
    true,
    '反例不成立：失败也占位时本应被拦，说明测试前提错了'
  )
})

test('修复生效：失败不占位 → 重试放行', () => {
  const ledgerNew = []
  assert.equal(
    isDuplicateSend(ledgerNew, LONG, NOW + 5000, 90000),
    false,
    '修复无效：账本为空时重试仍被拦'
  )
})

test('防重复未削弱：成功占位后同一句再发仍被拦', () => {
  const ledgerNew = [{ text: LONG, ts: NOW + 6000, time: NOW + 6000 }]
  assert.equal(
    isDuplicateSend(ledgerNew, LONG, NOW + 12000, 90000),
    true,
    '防重复被削弱：成功占位后同一句再发本应被拦'
  )
})

// ---- 以下是真链路断言：上面三条只证明「isDuplicateSend 对给定输入怎么判」，
// 证明不了发送链路里「账本到底在 await 之前还是之后写」。要防的正是后者被改回去。
// 做法是直接读源文件比对行号 —— 不 mock、不发消息、不连 QQ，纯静态，能进批跑。

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

/** 取 `needle` 在源码里出现的全部行号（1 起，按出现顺序）。 */
function linesOf(text, needle) {
  const out = []
  let at = text.indexOf(needle)
  while (at >= 0) {
    out.push(text.slice(0, at).split('\n').length)
    at = text.indexOf(needle, at + needle.length)
  }
  return out
}

for (const [file, awaitCall] of [
  ['bridge-send-messages.js', 'await onebotSend('],
  ['bridge-send-text.js', 'await sendOnce()']
]) {
  test(`${file}：账本写入必须在所有发送尝试之后`, () => {
    const src = fs.readFileSync(path.join(SRC_DIR, file), 'utf8')
    const sendLines = linesOf(src, awaitCall)
    const ledgerLines = linesOf(src, 'recentSendLedger.set(')
    assert.ok(sendLines.length > 0, `${file} 里找不到 ${awaitCall}，前提变了，先核对`)
    // 发送可以出现多次（bridge-send-text 对连接层错误本就重发一次，L143/L153 是设计如此）；
    // 账本必须只有一处，且晚于最末一次发送。两处账本意味着写了两遍，幂等闸会读到半截状态。
    assert.equal(ledgerLines.length, 1,
      `${file} 里 recentSendLedger.set( 应恰好 1 处，实际 ${ledgerLines.length} 处（L${ledgerLines.join(' / L')}）`)
    const lastSendAt = Math.max(...sendLines)
    const ledgerAt = ledgerLines[0]
    assert.ok(ledgerAt > lastSendAt,
      `${file} 的账本写入(L${ledgerAt}) 不晚于最后一次发送(L${lastSendAt}，全部发送点 L${sendLines.join(' / L')}) —— 这正是「发送失败也占位、之后重试永久被拦」的那个 bug`)
  })
}
