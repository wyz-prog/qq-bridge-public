// 注入体积审计的离线单测（纯函数，零 IO）。
//
// 判据（先写死，测试红 → 再写实现）：
//   1. parseInjectionLines 能从桥接日志里认出每一类注入，并归到正确的 source。
//   2. 同一会话同一轮的「prompt 字数」重复上报（buildWakePromptV2 被调两次）只算一次。
//   3. 「省 N 字」这类节流行不能算进注入量，只能算进 saved。
//   4. roleCardStats 能把角色卡拆成常驻段 / 按需段，并给出每段字数。
//   5. 汇总时每个 source 的 count/sum/max 正确，未知行一律不静默丢弃（进 unknown）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseInjectionLines,
  roleCardStats,
  summarize,
  formatReport,
} from '../src/inject-audit-lib.js';

test('认得出唤醒 prompt / 快照 / 条款 / 人设 / 黑话 / 记忆各类注入', () => {
  const log = [
    '12:00:03 [reserved2] 唤醒 group:<group-id>（bootstrap）prompt 16304 字',
    '12:00:03 [reserved2] 唤醒快照 group:<group-id>：内联未读 30/30 条，回顾 9 条，含快照共 28787 字',
    '12:00:03 [repeat-inject] group:<group-id> 全量条款 11908 字（会话已更换）',
    '12:00:03 [role-inject] group:<group-id> 全量人设 11393 字（首轮）',
    '12:00:03 [分档] group:<group-id> 黑话表：注入 855 字（scope.slang=true）',
    '12:00:03 [reserved2] 已注入 dsh-world 记忆 group:<group-id>：2104 字（全量：窗口 30 条 + 摘要 3 天）',
    '12:00:03 [reserved2] 已注入关系压缩摘要 group:<group-id>：6368 字（源 /x/我们的记忆.md）',
    '12:00:03 [还嘴] group:<group-id> 识别到 嘴硬（词：哼，连击 2，好感 60），注入 88 字',
    '12:00:03 [好恶] group:<group-id> 消息提到她的口味，注入立场提示 120 字',
  ].join('\n');

  const rows = parseInjectionLines(log);
  const bySource = Object.fromEntries(rows.map((r) => [r.source, r]));

  assert.equal(bySource.wakePrompt.chars, 16304);
  assert.equal(bySource.snapshot.chars, 28787);
  assert.equal(bySource.clauses.chars, 11908);
  assert.equal(bySource.roleCard.chars, 11393);
  assert.equal(bySource.slang.chars, 855);
  assert.equal(bySource.worldMemory.chars, 2104);
  assert.equal(bySource.relationSummary.chars, 6368);
  assert.equal(bySource.nudge.chars, 120, 'fromEntries 取最后一条，明细另测');
  assert.equal(summarize(rows).nudge.count, 2, '还嘴与好恶同属 nudge，应合并计数');
  assert.deepEqual(
    rows.filter((r) => r.source === 'nudge').map((r) => r.chars).sort((a, b) => a - b),
    [88, 120],
    'nudge 的两条明细都要在，不能被合并吞掉一条'
  );
  assert.equal(rows.length, 9);
});

test('同一轮 prompt 被上报两次只算一次', () => {
  const log = [
    '12:00:03 [reserved2] 唤醒快照 group:1：内联未读 3/3 条，回顾 2 条，含快照共 28787 字',
    '12:00:03 [reserved2] 唤醒 group:1（bootstrap）prompt 28787 字',
  ].join('\n');
  const rows = parseInjectionLines(log);
  const promptRows = rows.filter((r) => r.source === 'wakePrompt');
  assert.equal(promptRows.length, 1, '字数相同且同会话同分钟 → 去重成一条');
  assert.equal(promptRows[0].chars, 28787);
});

test('prompt 字数不同时不去重（两轮真实不同）', () => {
  const log = [
    '12:00:03 [reserved2] 唤醒 group:1（bootstrap）prompt 16304 字',
    '12:00:03 [reserved2] 唤醒 group:1（timeout）prompt 12000 字',
  ].join('\n');
  const rows = parseInjectionLines(log);
  assert.equal(rows.filter((r) => r.source === 'wakePrompt').length, 2);
});

test('「省 N 字」节流行不计入注入量', () => {
  const log = [
    '12:00:05 [repeat-inject] group:1 第 4 轮省略 6 段静止条款，11908 → 3200 字（省 8708）',
    '12:00:05 [role-inject] group:1 第 4 轮沿用上文人设，省 11393 字',
    '12:00:05 [stable-dedup] group:1 第 4 轮沿用上次记忆段，省 4200 字',
  ].join('\n');
  const rows = parseInjectionLines(log);
  assert.equal(rows.length, 0, '节流行不该出现在注入明细里');
  const saved = parseInjectionLines(log, { includeSaved: true });
  assert.equal(saved.length, 3);
  assert.equal(saved.reduce((s, r) => s + r.chars, 0), 11393 + 8708 + 4200);
});

test('未知行不静默丢弃，落到 unknown', () => {
  const log = [
    '12:00:05 [reserved2] 某种没见过的注入 group:1：999 字',
    '12:00:05 [bridge] 无关行',
  ].join('\n');
  const rows = parseInjectionLines(log);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'unknown');
  assert.equal(rows[0].chars, 999);
});

test('角色卡拆常驻段与按需段', () => {
  const card = [
    '# 角色卡：测试',
    '## 一、你是谁',
    '常驻内容一二三四五',
    '## 四、你在干什么〔按需：在干嘛|忙什么〕',
    '按需内容一二三',
    '## 七、红线',
    '常驻内容六七八',
  ].join('\n');
  const stats = roleCardStats(card);
  assert.equal(stats.total, card.length);
  assert.equal(stats.sections.length, 3);
  const od = stats.sections.filter((s) => s.onDemand);
  assert.equal(od.length, 1);
  assert.equal(od[0].heading, '四、你在干什么〔按需：在干嘛|忙什么〕');
  assert.equal(stats.alwaysChars + stats.onDemandChars, stats.bodyChars);
  assert.ok(stats.alwaysChars > stats.onDemandChars);
});

test('快照行是累计口径，不能和 wakePrompt 相加', () => {
  const log = [
    '12:00:03 [reserved2] 唤醒快照 group:1：内联未读 30/30 条，回顾 9 条，含快照共 28787 字',
    '12:00:03 [reserved2] 唤醒 group:1（bootstrap）prompt 17375 字',
    '12:00:03 [repeat-inject] group:1 全量条款 11908 字（会话已更换）',
  ].join('\n');
  const rows = parseInjectionLines(log);
  const sum = summarize(rows);
  assert.equal(sum.snapshot.cumulative, true, '快照行必须标成累计口径');
  assert.equal(sum.snapshot.sum, 0, '累计行不进 sum，否则等于把同一轮算两遍');
  assert.equal(sum.snapshot.max, 28787, '但最大值要留，用来判超预算');
  assert.equal(sum.wakePrompt.sum, 17375);
  assert.equal(sum.clauses.sum, 11908);

  const text = formatReport(sum, { budget: 12000 });
  assert.match(text, /累计口径/);
  assert.match(text, /可相加部分合计 29283 字/, '合计只能算 17375 + 11908，不能把 28787 加进来');
});

test('summarize 给出每类 count/sum/max/mean', () => {
  const rows = [
    { source: 'wakePrompt', chars: 100 },
    { source: 'wakePrompt', chars: 300 },
    { source: 'slang', chars: 50 },
  ];
  const sum = summarize(rows);
  assert.equal(sum.wakePrompt.count, 2);
  assert.equal(sum.wakePrompt.sum, 400);
  assert.equal(sum.wakePrompt.max, 300);
  assert.equal(sum.wakePrompt.mean, 200);
  assert.equal(sum.slang.count, 1);
});

test('formatReport 列出最大注入项并标出超预算', () => {
  const rows = [{ source: 'wakePrompt', chars: 17375 }, { source: 'slang', chars: 855 }];
  const text = formatReport(summarize(rows), { budget: 12000 });
  assert.match(text, /wakePrompt/);
  assert.match(text, /17375/);
  assert.match(text, /超预算|超/);
});
