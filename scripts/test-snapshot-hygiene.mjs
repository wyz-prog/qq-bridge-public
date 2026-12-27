#!/usr/bin/env node
// 唤醒快照卫生回归（2026-11-12）
//
// 两个线上问题都在快照这一层有影子：
//
// ① 「回过的话还会反复回」——群聊刷屏时，maxRecent=5 的回顾窗口里全是群友的话。
//    实测 state/social-v2.json「最近 12 条 / 最近 20 条里，她自己的发言都是 0 条」。
//    她看不到自己上一条说过什么，下一轮就换个措辞重说一遍。
//    → 现在保底最近 2 条我方发言。
//
// ② 「说话没逻辑」——别的机器人把 ⚠️ 故障播报发进群，被当成群友发言收下。
//    入站已经拦了，但**升级前已经躺在缓冲里的**还在，所以快照这一层也要挡。
//
// 这个用例直接跑真实的 buildWakeSnapshotV2（经 audit-bridge-harness 沙箱），
// 不是复写一份逻辑自己测自己。
import assert from 'node:assert/strict';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const KEY = 'group:456';
let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name} — ${e.message}`); }
};

const now = Date.now();
const mk = (seq, sender, text, ago, isSelf = false) => ({
  seq, sender, text, plain: text, tail: text, time: now - ago, isSelf, isOwner: false
});

const h = await bridgeHarness({
  config: {
    socialV2: {
      proactive: { enabled: false },
      sticker: { enabled: false },
      context: { wakeMessageLimit: 20, wakeRecentLimit: 2, wakeMaxChars: 12000 }
    }
  }
});
h.setMode('reserved2');
const st = h.getSocialV2State(KEY);

// ── 造一个真实的脏局面 ──────────────────────────────────────────────────
// 未读：正经消息 + 夹在中间的两条系统播报（模拟升级前已入队的历史数据）
st.unread = [
  mk(1, '甲', '今晚吃啥', 9000),
  mk(2, '一尾', '⚠️ agent 处理出错：402: 余额不足，账户余额为 0', 8000),
  mk(3, '乙', '锅巴', 7000),
  mk(4, '一尾', '⚠️ 额度用尽（Insufficient Balance），已自动切到 hfapi / deepseek-v4.1-flash', 6000),
  mk(5, '甲', '八点准时', 5000)
];
st.lastUnreadSeq = 5;
// 回顾：她说过的那句被四句群友的话埋住
st.recentMessages = [
  mk(101, '乙', '你们聊', 20000),
  mk(102, '丙', '我先撤', 19000),
  mk(103, '我', '尾巴要是玩坏了，明早谁给我拍被子？', 18000, true),
  mk(104, '甲', '晚安', 17000),
  mk(105, '丁', '睡了睡了', 16000),
  mk(106, '一尾', '⚠️ agent 处理出错：Insufficient Balance', 15000)
];

const snap = h.buildWakeSnapshotV2(KEY);
const allText = JSON.stringify(snap);

console.log('唤醒快照卫生');

check('未读里的系统播报被跳过（seq 只剩 1/3/5）', () => {
  assert.deepEqual(Array.from(snap.messages, (m) => m.seq), [1, 3, 5]);
});

check('快照全文不出现报错话术', () => {
  assert.ok(!allText.includes('agent 处理出错'), '「agent 处理出错」还在快照里');
  assert.ok(!allText.includes('余额不足'), '「余额不足」还在快照里');
  assert.ok(!allText.includes('Insufficient Balance'), '「Insufficient Balance」还在快照里');
});

check('群友的正常发言一句没丢', () => {
  const texts = Array.from(snap.messages, (m) => m.text).join('|');
  assert.ok(texts.includes('今晚吃啥'), '丢了「今晚吃啥」');
  assert.ok(texts.includes('锅巴'), '丢了「锅巴」');
  assert.ok(texts.includes('八点准时'), '丢了「八点准时」');
});

check('回顾里保底有她自己最近那句', () => {
  const selfRecent = Array.from(snap.recent, (m) => m.text).filter((t) => String(t).includes('拍被子'));
  assert.equal(selfRecent.length, 1, `回顾里没有她那句（实得 ${JSON.stringify(Array.from(snap.recent, (m) => m.seq))}）`);
});

check('回顾里也没有系统播报', () => {
  const joined = JSON.stringify(snap.recent);
  assert.ok(!joined.includes('agent 处理出错'), '回顾里还有 ⚠️ 播报');
});

check('回顾预算仍被 maxRecent 约束（2 条）', () => {
  assert.ok(snap.recent.length <= 2, `回顾给了 ${snap.recent.length} 条，超过 maxRecent=2`);
});

check('回顾按时间正序（旧→新）', () => {
  const ts = Array.from(snap.recent, (m) => Number(m.time) || 0);
  for (let i = 1; i < ts.length; i += 1) assert.ok(ts[i] >= ts[i - 1], '回顾不是正序');
});

check('水位仍可推进到实际展示的最后一条（不被跳过的播报卡住）', () => {
  assert.equal(snap.readThroughSeq, 5, `readThroughSeq=${snap.readThroughSeq}，应为 5`);
});

// ── 场景二：播报不许挤占快照名额 ────────────────────────────────────────
// 线上实测 00:52:01：积压 45 条里十几条是别的机器人每 20~40 秒刷一次的「⚠️ 余额不足」。
// 如果只"跳过不显示"，它仍然算在 backlog 里，skipCount 会把正常消息一起跳掉 ——
// 30 个名额被报错占掉一半，她看到的人话比不过滤时还少。
const KEY2 = 'group:789';
h.cfg.socialV2.context.group = { wakeMessageLimit: 4, wakeRecentLimit: 0, wakeMaxChars: 20000 };
const st2 = h.getSocialV2State(KEY2);
const noise = (seq, ago) => mk(seq, '一尾', `⚠️ agent 处理出错：402 ${seq}`, ago);
st2.unread = [
  mk(1, '甲', '正常一', 10000),
  noise(2, 9500),
  mk(3, '甲', '正常二', 9000),
  noise(4, 8500),
  mk(5, '乙', '正常三', 8000),
  noise(6, 7500),
  mk(7, '乙', '正常四', 7000),
  noise(8, 6500),
  mk(9, '丙', '正常五', 6000),
  noise(10, 5500)
];
st2.lastUnreadSeq = 10;
const snap2 = h.buildWakeSnapshotV2(KEY2);

check('播报不占 backlog 名额：4 个位置全给正常消息', () => {
  const seqs2 = Array.from(snap2.messages, (m) => m.seq);
  assert.equal(seqs2.length, 4, `只给了 ${seqs2.length} 条`);
  assert.deepEqual(seqs2, [3, 5, 7, 9], `实得 ${JSON.stringify(seqs2)}（应为剔掉播报后的最新 4 条）`);
});

check('剔除后 backlog 只算正常消息，跳过数不会虚高', () => {
  // 5 条正常、窗口 4 → 只该跳过 1 条；若没剔播报会是 10 条积压、跳 6 条。
  assert.equal(snap2.skippedCount, 1, `skippedCount=${snap2.skippedCount}，应为 1`);
});

check('场景二里一条播报都没漏进快照', () => {
  assert.ok(!JSON.stringify(snap2).includes('agent 处理出错'), '播报漏进快照了');
});

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
