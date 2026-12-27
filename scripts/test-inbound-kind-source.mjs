// 2026-12-27：入站消息必须自带「从哪来、是不是人说的」。
//
// 现场：电脑侧的通知被收进 social.recentMessages 之后，和用户发言长得一模一样，
// 唤醒注入与上下文块都无从分辨，于是出现「她以为是我在跟她说话」「自己回复自己」。
//
// 原来唯一的入站口 appendRecentMessage 只记 sender/qq/text/plain/media/messageId，
// 没有场所（kind）也没有「是不是机器播报」（fromNotice）。三处投影层
// （carryover / memory-domain / social-media-domain）各自去剔播报，
// 但模型直接看的 recentMessages 这一份从源头就没标过。
//
// 这个测试锁两件事：
//   ① kind 原样落到消息上（private / group），缺省是空串而不是 undefined；
//   ② ⚠️ 打头的故障播报被标成 fromNotice=true，普通聊天一律 false。
//
// 只测字段落位，不测谁该丢谁 —— 丢弃口径仍归各投影层，这里不越界。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAppendRecentMessage } from '../src/bridge-append-recent-message.js'

function makeAppender() {
  const social = { recentMessages: new Map() }
  const fn = createAppendRecentMessage({
    truncateText: (s, n) => String(s ?? '').slice(0, n),
    updateAffinityForMessage: () => {},
    recordRelationshipSignals: () => {},
    updateEmotionForMessage: () => {},
    social,
    cfg: {}
  })
  const last = (key) => {
    const arr = social.recentMessages.get(key) || []
    return arr[arr.length - 1]
  }
  return { fn, social, last }
}

test('私聊消息带上 kind=private，且不算机器播报', () => {
  const { fn, last } = makeAppender()
  fn('private:1001', '小明', '晚上吃啥', '晚上吃啥', false, false, [], 'm1', '1001', 'private')
  const m = last('private:1001')
  assert.equal(m.kind, 'private')
  assert.equal(m.fromNotice, false)
  assert.equal(m.text, '晚上吃啥')
})

test('群聊消息带上 kind=group', () => {
  const { fn, last } = makeAppender()
  fn('group:2002', '群友A', '在吗', '在吗', false, false, [], 'm2', '2002', 'group')
  assert.equal(last('group:2002').kind, 'group')
})

test('⚠️ 故障播报被标成 fromNotice=true（这正是被当成「人说话」的那类）', () => {
  const { fn, last } = makeAppender()
  const notice = '⚠️ 额度用尽（Insufficient Balance），已自动切到 hfapi'
  fn('group:2002', '一尾', notice, notice, false, false, [], 'm3', '2002', 'group')
  const m = last('group:2002')
  assert.equal(m.fromNotice, true, '故障播报没被标出来，上层还会把它当人话')
  assert.equal(m.kind, 'group')
})

test('普通带 ⚠️ 但没有机器话术的提醒，不算播报（不能误杀群友）', () => {
  const { fn, last } = makeAppender()
  const warm = '⚠️ 别把锅烧干了'
  fn('group:2002', '群友B', warm, warm, false, false, [], 'm4', '2002', 'group')
  assert.equal(last('group:2002').fromNotice, false)
})

test('不传 kind 时是空串，不是 undefined（老调用点不会炸）', () => {
  const { fn, last } = makeAppender()
  fn('private:3003', '某人', '嗯', '嗯')
  const m = last('private:3003')
  assert.equal(m.kind, '')
  assert.equal(m.fromNotice, false)
})
