// 离线钉住 qq-inject-prune 的判据：跑真源码，假 session 只实现 surface/eventAt/append 三件。
// 判据现状（2026-12-28）：同一族注入只留最新一份，其余用空 developer 消息替换；
// 真实对话与「外面有动静」一条不许动；族与族互不影响；keep 可配；session 缺 API 时静默跳过。
import assert from 'node:assert/strict'
import { pruneInjections, collectByRule, messageText, resolveRules, handleSessionEvent, DEFAULT_RULES } from '../plugins/qq-agent-presets/qq-inject-prune.mjs'

const SNAP = 'MNEMON RUNTIME MEMORY SNAPSHOT\n用户在意 API 成本…'
const INFO = '<system-reminder> The following information describes your current session. It replaces earlier versions…'
const PTC = '<system-reminder> This session has a fresh persistent PTC environment for `cua_run_code`.'
const TIME = '【我的时间】周一 15:00 上次留的念头：「翻翻群里」'
const NOISE = '外面有动静（任务栏上看到的），程序没有替你打开看： - QQ：1 条通知'

function fakeSession (texts) {
  const events = new Map()
  const nodes = []
  texts.forEach((text, i) => {
    const seq = 100 + i
    nodes.push(seq)
    events.set(seq, { type: 'user/message', data: { message: null, content: [{ type: 'text', text }] } })
  })
  const appended = []
  return {
    surface: { nodes },
    eventAt: (seq) => events.get(seq),
    append (type, data, opts) {
      appended.push({ type, data, opts })
      const at = nodes.indexOf(opts?.surfaceOp?.startSeq)
      if (at >= 0) {
        const newSeq = 900 + appended.length
        nodes[at] = newSeq
        events.set(newSeq, { type, data })
      }
      return [{}]
    },
    appended,
  }
}

let passed = 0
const check = (label, fn) => { fn(); passed += 1; console.log(`  ok ${label}`) }

console.log('[1] 四族各 3 份 → 每族只留最新一份、共退休 8 份')
{
  const s = fakeSession([SNAP + ' A', INFO + ' A', PTC + ' A', TIME + ' A', SNAP + ' B', INFO + ' B', PTC + ' B', TIME + ' B', SNAP + ' C', INFO + ' C', PTC + ' C', TIME + ' C'])
  const r = pruneInjections(s, { turn: 9, step: 1 })
  check('看到 12 份、退休 8 份', () => assert.deepEqual({ seen: r.seen, retired: r.retired }, { seen: 12, retired: 8 }))
  check('每族各退休 2 份', () => assert.deepEqual(r.perRule, { 'mnemon-snapshot': 2, 'session-info': 2, 'ptc-env': 2, 'time-reminder': 2 }))
  check('替换事件是空 developer/message + 单条 replace', () => {
    for (const item of s.appended) {
      assert.equal(item.type, 'developer/message')
      assert.deepEqual(item.opts.surfaceOp, { op: 'replace', startSeq: item.opts.sourceEventSeqs[0], endSeq: item.opts.sourceEventSeqs[0] })
      assert.deepEqual(item.data.message.content, [])
      assert.equal(item.data.message.role, 'developer')
      assert.equal(item.data.turn, 9)
      assert.ok(item.data.message.id)
    }
  })
  check('留下的都是各族最新的那份', () => {
    const b = collectByRule(s)
    for (const rule of DEFAULT_RULES.filter((item) => item.id !== 'now-time')) assert.equal(b.get(rule.id).length, 1, rule.id)
    assert.equal(messageText(s.eventAt(b.get('time-reminder')[0]).data).slice(-1), 'C')
  })
}

console.log('[2] 真实对话与「外面有动静」一动不动')
{
  const s = fakeSession([NOISE + ' 15:00', '伙伴说的话', TIME + ' X', NOISE + ' 15:57', TIME + ' Y'])
  const r = pruneInjections(s)
  check('时间提醒退休 1 份、动静与对话 0 份', () => assert.deepEqual({ seen: r.seen, retired: r.retired }, { seen: 2, retired: 1 }))
  check('两条动静都还在面里', () => {
    const texts = s.surface.nodes.map((seq) => messageText(s.eventAt(seq).data))
    assert.equal(texts.filter((t) => t.startsWith('外面有动静')).length, 2)
    assert.ok(texts.includes('伙伴说的话'))
  })
}

console.log('[3] keep 可配：session-info 留 2 份')
{
  const rules = resolveRules({ rules: [{ id: 'session-info', keep: 2 }] })
  const s = fakeSession([INFO + ' A', INFO + ' B', INFO + ' C'])
  const r = pruneInjections(s, { rules })
  check('只退休 1 份', () => assert.equal(r.retired, 1))
  check('剩最新两份 B、C', () => {
    const texts = s.surface.nodes.map((seq) => messageText(s.eventAt(seq).data)).filter((t) => t.startsWith(INFO))
    assert.deepEqual(texts.map((t) => t.slice(-1)), ['B', 'C'])
  })
}

console.log('[4] 宿主没给 surface/append → 静默跳过，不抛')
{
  check('空 session', () => assert.deepEqual(pruneInjections(undefined), { seen: 0, retired: 0, perRule: {} }))
  check('只有 append 没有 surface', () => assert.deepEqual(pruneInjections({ append () {} }), { seen: 0, retired: 0, perRule: {} }))
}

console.log('[5] developer/message 形状的 data（{turn, step, message}）也能认出来')
{
  const s = fakeSession([])
  const seq = 200
  s.surface.nodes.push(seq)
  s.eventAt = () => ({ type: 'developer/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: INFO }] } } })
  check('正常归到 session-info 族', () => assert.equal(collectByRule(s).get('session-info').length, 1))
}

console.log('[6] 只在 step/start 上动面，且 turn/step 用的是 step/start 自己声明的')
{
  const s = fakeSession([INFO + ' A', INFO + ' B'])
  const results = []
  check('step/start 之外的会话事件一律不碰', () => {
    handleSessionEvent(s, { type: 'turn/start', data: { turn: 7 } }, { onResult: (r) => results.push(r) })
    handleSessionEvent(s, { type: 'user/message', data: { id: 'x' } }, { onResult: (r) => results.push(r) })
    assert.equal(s.appended.length, 0)
  })
  check('step/start 先返回、不同步写日志（microtask 之后才动）', () => {
    const ret = handleSessionEvent(s, { type: 'step/start', data: { turn: 7, step: 3 } }, { onResult: (r) => results.push(r) })
    assert.deepEqual(ret, { turn: 7, step: 3 })
    assert.equal(s.appended.length, 0)
  })
  await new Promise((resolve) => setImmediate(resolve))
  check('microtask 里退休 1 份、turn/step 透传 7:3', () => {
    assert.equal(s.appended.length, 1)
    assert.equal(s.appended[0].data.turn, 7)
    assert.equal(s.appended[0].data.step, 3)
    assert.equal(results.length, 1)
    assert.equal(results[0].result.retired, 1)
  })
}

console.log('[7] 真实注入里的换行/空格差异也要认（regression：硬比前缀曾一条没剪）')
{
  const BROKEN = '<system-reminder>\nThe following information describes your current session. It replaces earlier versions…'
  const PTCNL = '<system-reminder>\nThis session has a fresh persistent PTC environment for `cua_run_code`.'
  const NOW = '现在是 2026-12-28T09:58:00+08:00（Asia/Shanghai）。今天是星期一。这是当前时间，不是记忆里的旧事：'
  const s = fakeSession([BROKEN + ' A', PTCNL + ' A', NOW + ' A', BROKEN + ' B', PTCNL + ' B', NOW + ' B'])
  const r = pruneInjections(s, { turn: 3, step: 1 })
  check('三族各退休 1 份', () => assert.deepEqual(r.perRule, { 'session-info': 1, 'ptc-env': 1, 'now-time': 1 }))
  check('留下的都是最新那份', () => {
    const b = collectByRule(s)
    for (const id of ['session-info', 'ptc-env', 'now-time']) assert.equal(b.get(id).length, 1, id)
  })
  check('用户真说的话即使以「现在是」开头也不动', () => {
    const s2 = fakeSession(['现在是晚上九点，你困不困？'])
    assert.equal(pruneInjections(s2).retired, 0)
  })
}

console.log(`\n全部通过：${passed} 项`)
