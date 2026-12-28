// 时间线主题可见性判据：审计/投影必须携带真实主题，让「他干了啥」在时间线上看得见。
// 背景：行为已轮转（笔记正文有主题），但 audit.detail.reason 是固定文案，
// 投影按 reason 合并 → 12 次不同主题压成 3 条一模一样的旧记录。
// TDD 先红：当前 buildTimeline 不读 theme、mergeTimeline 不按 theme 分组、buildView 不回填。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mod = await import('../src/autonomous/autonomous-view-lib.js').catch(() => ({}));
const { buildTimeline, buildView } = mod;

const REASON = '空闲且过冷却，做一件白名单内的小事';
function row(event, opts = {}) {
  const module = event === 'EXECUTE' ? 'exec' : event === 'DECIDE' ? 'intent' : 'homecoming';
  const detail = {
    reason: opts.reason ?? REASON,
    target: opts.target ?? '/srv/\qq-bridge\\playground\\note-x.md'
  };
  if (opts.theme) detail.theme = opts.theme;
  if (opts.action) detail.action = opts.action;
  if (opts.meta) detail.meta = opts.meta;
  if (opts.error) detail.error = opts.error;
  return {
    seq: opts.seq ?? 1,
    ts: opts.ts ?? '2026-12-06T04:00:00.000Z',
    event, module, actor: 'autonomous-agent', detail
  };
}

// ① 同 reason 不同 theme 的执行 → 分条（不再压成一条看不出差异）
test('T① 同 reason 不同 theme 分条展示，各带真实 theme', () => {
  assert.ok(buildTimeline, 'view-lib 必须导出 buildTimeline');
  const rows = [
    row('EXECUTE', { seq: 2, theme: '锅局记账', ts: '2026-12-06T05:00:00.000Z' }),
    row('EXECUTE', { seq: 1, theme: '鉴宝视频里的青花瓷', ts: '2026-12-06T04:00:00.000Z' })
  ];
  const t = buildTimeline(rows);
  assert.equal(t.length, 2, '两个主题必须分两条');
  assert.equal(t[0].theme, '锅局记账');
  assert.equal(t[1].theme, '鉴宝视频里的青花瓷');
});

// ② 同 reason 同 theme → 仍然合并，occurrences 不丢
test('T② 同 reason 同 theme 合并，occurrences 记真实次数', () => {
  const rows = [
    row('EXECUTE', { seq: 2, theme: '锅局记账' }),
    row('EXECUTE', { seq: 1, theme: '锅局记账' })
  ];
  const t = buildTimeline(rows);
  assert.equal(t.length, 1);
  assert.equal(t[0].occurrences, 2);
});

// ③ 历史审计无 theme → theme 空串，不崩、不编造
test('T③ 无 theme 的历史行兼容：theme 为空串', () => {
  const t = buildTimeline([row('EXECUTE')]);
  assert.equal(t.length, 1);
  assert.equal(t[0].theme, '');
});

// ④ buildView 从经历账回填历史审计行的 theme（审计链 append-only 不动）
test('T④ buildView 从 episodic.jsonl 按 target 回填 theme', () => {
  assert.ok(buildView, 'view-lib 必须导出 buildView');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-theme-'));
  const target = '/srv/\qq-bridge\\playground\\note-1796531336165.md';
  const audit = row('EXECUTE', { target });
  fs.writeFileSync(path.join(d, 'audit.jsonl'), JSON.stringify(audit) + '\n', 'utf8');
  fs.mkdirSync(path.join(d, 'autonomous'), { recursive: true });
  fs.writeFileSync(
    path.join(d, 'autonomous', 'episodic.jsonl'),
    JSON.stringify({ id: 'ep-f274324b', target, theme: '鉴宝视频里的青花瓷', ts: audit.ts }) + '\n',
    'utf8'
  );
  const v = buildView(d);
  assert.equal(v.timeline.length, 1);
  assert.equal(v.timeline[0].theme, '鉴宝视频里的青花瓷', '历史行应按 target 回填真实主题');
});

// ⑤ theme 走脱敏口径，本地路径不泄漏到投影
test('T⑤ theme 脱敏：不带本地路径', () => {
  const t = buildTimeline([row('EXECUTE', { theme: '/srv/\secret\\锅局记账' })]);
  assert.ok(!String(t[0].theme).includes('/srv/\'), 'theme 不得含本地路径');
});

// ⑥ 回填不能覆盖审计里已有的真实 theme（审计优先）
test('T⑥ 审计已有 theme 时，回填不覆盖', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-theme-'));
  const target = '/srv/\qq-bridge\\playground\\note-a.md';
  fs.writeFileSync(path.join(d, 'audit.jsonl'), JSON.stringify(row('EXECUTE', { target, theme: '审计内主题' })) + '\n', 'utf8');
  fs.mkdirSync(path.join(d, 'autonomous'), { recursive: true });
  fs.writeFileSync(path.join(d, 'autonomous', 'episodic.jsonl'),
    JSON.stringify({ id: 'ep-aaaaaaaa', target, theme: '经历账主题' }) + '\n', 'utf8');
  const v = buildView(d);
  assert.equal(v.timeline[0].theme, '审计内主题');
});

// ⑦ 「干了啥」必须透传：EXECUTE 带 action + 审计 meta 里的结构性证据
test('T⑦ EXECUTE 透传 action 与证据（窗口数）', () => {
  const t = buildTimeline([row('EXECUTE', { action: 'list_windows', meta: { windows: 11, at: 1 } })]);
  assert.equal(t[0].action, 'list_windows');
  assert.equal(t[0].evidence, '11 个窗口');
});

// ⑧ 没有可说证据就不说（只有字节数不算「干了啥」），不编造
test('T⑧ 无结构性证据时 evidence 为空串，不编造', () => {
  const t = buildTimeline([row('EXECUTE', { action: 'write_playground', meta: { bytes: 232 } })]);
  assert.equal(t[0].action, 'write_playground');
  assert.equal(t[0].evidence, '');
});

// ⑨ DENY 的原因是系统闸门事实，不能标成「它的说法」；EXEC_FAILED 的错误信息要透传
test('T⑨ DENY 的 reason 是事实不是 claim，执行失败带 error', () => {
  const denied = buildTimeline([row('DENY', { reason: '在场不可执行侵入动作' })]);
  assert.equal(denied[0].reasonIsClaim, false);
  assert.equal(denied[0].reason, '在场不可执行侵入动作');
  const failed = buildTimeline([row('EXEC_FAILED', { error: 'exit 1' })]);
  assert.equal(failed[0].error, 'exit 1');
});
