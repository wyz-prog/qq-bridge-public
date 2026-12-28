// 离线钉住 check-session-logs 的判据：只跑导出函数，不碰真实会话日志、不写盘。
// 判据现状（2026-12-28 审查 aac24eb5 五条中低发现后补）：
//   · turn/step 逐事件重放能认出「step 没开就补消息」这类违规，并给出行下标；
//   · 被 import 时不执行 main（否则会扫盘 + process.exit 把调用方进程带走）；
//   · 序列化进/出行的下标与 rows 一一对应（按行位置判定，不按 seq）。
import assert from 'node:assert/strict'
import { findViolations, splitFrames } from './check-session-logs.mjs'
import { normalizeText } from '../plugins/qq-agent-presets/qq-inject-prune.mjs'

let passed = 0
const check = (label, fn) => { fn(); passed += 1; console.log(`  ok ${label}`) }

const dev = (seq, turn, step) => ({ type: 'developer/message', seq, data: { turn, step, message: { source: { kind: 'x' } } } })

console.log('[1] step 没开就补消息 → 判违规，并给出 rows 下标')
{
  const rows = [
    { type: 'turn/start', data: { turn: 4 } },
    dev(2, 4, 1),
    { type: 'step/start', data: { turn: 4, step: 1 } },
    dev(4, 4, 1),
    { type: 'step/end', data: { turn: 4, step: 1 } },
    { type: 'turn/end', data: { turn: 4 } },
  ]
  const bad = findViolations(rows)
  check('只认前一条，且 index=1', () => {
    assert.equal(bad.length, 1)
    assert.equal(bad[0].index, 1)
    assert.equal(bad[0].seq, 2)
    assert.equal(bad[0].stepOpen, false)
  })
}

console.log('[2] 合规的 step 内补消息一条都不报')
{
  const rows = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    dev(3, 1, 1),
    dev(4, 1, 1),
    { type: 'step/end', data: { turn: 1, step: 1 } },
  ]
  check('0 条', () => assert.equal(findViolations(rows).length, 0))
}

console.log('[3] turn/step 对不上也算违规（不只 stepOpen 一种）')
{
  const rows = [
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'step/start', data: { turn: 2, step: 1 } },
    dev(3, 2, 2),
    { type: 'step/end', data: { turn: 2, step: 1 } },
  ]
  check('1 条、原因是被声明的 step 与开着的 step 不一致', () => {
    const bad = findViolations(rows)
    assert.equal(bad.length, 1)
    assert.equal(bad[0].openStep, 1)
    assert.equal(bad[0].declaredStep, 2)
  })
}

console.log('[4] 帧切分与空白折叠（剪枝前缀比较用）')
{
  check('空 buffer 没有帧', () => assert.equal(splitFrames(Buffer.alloc(0)).length, 0))
  check('换行被拍平成单空格', () => assert.equal(normalizeText('<a>\n  b'), '<a> b'))
}

console.log(`\n全部通过：${passed} 项`)
