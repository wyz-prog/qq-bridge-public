// 计划层判据：默认不动作、开了就走两步、失败关门留痕、同弧冷却、超时判过期。
// 夹具一律临时目录，绝不碰真实 state；日志读回 jsonl 断言，不看内存返回值。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PLAN_DEFAULTS, resolvePlanConfig, readPlan, writePlan, startPlan,
  advancePlan, recordPlanStep, stepAction
} from '../src/autonomous/autonomous-plan-lib.js';

const BASE = new Date(2026, 11, 8, 12, 0, 0).getTime();
const ARC = { id: 'arc-abc12345', title: '摄影', active: true, lastAt: BASE - 86400000 };
const ON = { autonomous: { plan: { enabled: true } } };

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auto-plan-'));
}

function readLog(root) {
  const file = path.join(root, PLAN_DEFAULTS.logFile);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

test('P① 默认关（enabled 缺省 / 字符串 true）都不动作', () => {
  const root = tmpRoot();
  assert.equal(resolvePlanConfig({}).enabled, false, '缺省即关');
  assert.equal(resolvePlanConfig({ autonomous: { plan: { enabled: 'true' } } }).enabled, false, '只认布尔 true');

  const r = advancePlan({ root, cfg: {}, at: BASE, arcs: [ARC], recall: '一张旧纸条' });
  assert.equal(r.plan, null);
  assert.equal(r.step, null);
  assert.equal(r.started, false);
  assert.equal(r.reason, 'disabled');
  assert.equal(fs.existsSync(path.join(root, PLAN_DEFAULTS.file)), false, '关着时不开计划、不建文件');
  assert.equal(readLog(root).length, 0, '关着时也不写日志');
});

test('P② 开启后开计划 → 给第一步 → ok 推进 → 到末尾 done', () => {
  const root = tmpRoot();
  const first = advancePlan({ root, cfg: ON, at: BASE, arcs: [ARC], recall: '一张旧纸条' });
  assert.equal(first.started, true);
  assert.match(first.plan.id, /^plan-[0-9a-f]{8}$/, 'id 形状 plan-<8hex>');
  assert.equal(first.plan.arcId, ARC.id);
  assert.equal(first.plan.arcTitle, '摄影');
  assert.ok(first.plan.goal.includes('摄影') && first.plan.goal.includes('旧纸条'), '目标由弧标题 + 素材拼出来');
  assert.equal(first.plan.steps.length, 2);
  assert.equal(stepAction(first.step), 'read_file', '第一步是回想（读文件）');
  assert.equal(readLog(root)[0].event, 'plan-start', '开计划留痕');

  // 同一时间再问：不该重开，返回同一个计划的当前步。
  const again = advancePlan({ root, cfg: ON, at: BASE + 60000, arcs: [ARC] });
  assert.equal(again.started, false);
  assert.equal(again.plan.id, first.plan.id);
  assert.equal(stepAction(again.step), 'read_file');

  const s1 = recordPlanStep({ root, cfg: ON, at: BASE + 120000, outcome: 'ok', detail: { reason: '读了 note-1.md' } });
  assert.equal(s1.done, false);
  assert.equal(s1.plan.stepIndex, 1, 'ok → 前进一步');

  const nextStep = advancePlan({ root, cfg: ON, at: BASE + 180000, arcs: [ARC] });
  assert.equal(nextStep.started, false);
  assert.equal(stepAction(nextStep.step), 'write_playground', '第二步是写便签');

  const s2 = recordPlanStep({ root, cfg: ON, at: BASE + 240000, outcome: 'ok' });
  assert.equal(s2.done, true);
  assert.equal(s2.plan.status, 'done', '走完两步 → 关门');
  assert.equal(readPlan({ root, cfg: ON }).status, 'done', '状态真的写回盘了');
});

test('P③ failed 直接关门，原因写进 plan，jsonl 有留痕', () => {
  const root = tmpRoot();
  const first = advancePlan({ root, cfg: ON, at: BASE, arcs: [ARC], recall: '一张旧纸条' });
  const res = recordPlanStep({
    root, cfg: ON, at: BASE + 60000, outcome: 'denied', detail: { reason: '策略层拒绝：在场不派侵入动作' }
  });
  assert.equal(res.done, true);
  assert.equal(res.plan.status, 'failed', '失败不重试，直接关门');
  assert.match(res.plan.reason, /策略层拒绝/, '原因写进 plan');

  const rows = readLog(root);
  const stepRow = rows.find((r) => r.event === 'plan-step');
  assert.ok(stepRow, '必须留痕');
  assert.equal(stepRow.planId, first.plan.id);
  assert.equal(stepRow.stepIndex, 0);
  assert.equal(stepRow.action, 'read_file');
  assert.equal(stepRow.outcome, 'denied');
  assert.match(stepRow.reason, /策略层拒绝/);
  assert.equal(stepAction(rows[0].steps ?? null), null, 'stepAction 对缺字段返回 null');
});

test('P④ 同弧冷却期内不再开新计划', () => {
  const root = tmpRoot();
  const first = advancePlan({ root, cfg: ON, at: BASE, arcs: [ARC], recall: '一张旧纸条' });
  recordPlanStep({ root, cfg: ON, at: BASE + 60000, outcome: 'failed', detail: { reason: '执行失败' } });

  const blocked = advancePlan({ root, cfg: ON, at: BASE + 120000, arcs: [ARC], recall: '另一张纸条' });
  assert.equal(blocked.started, false);
  assert.equal(blocked.reason, 'cooldown');
  assert.equal(blocked.plan.id, first.plan.id);

  // 过了冷却（默认 3h，从失败那次算）→ 允许开新计划。
  const later = advancePlan({
    root, cfg: ON, at: BASE + 60000 + PLAN_DEFAULTS.cooldownMs + 1000, arcs: [ARC], recall: '另一张纸条'
  });
  assert.equal(later.started, true, '冷却结束可以重开');
  assert.equal(readLog(root).filter((r) => r.event === 'plan-start').length, 2);
});

test('P⑤ 卡住超过 expireMs → 判 expired 并留痕，然后按新计划走', () => {
  const root = tmpRoot();
  const first = startPlan({ root, cfg: ON, at: BASE - PLAN_DEFAULTS.expireMs - 3600000, arc: ARC, recall: '旧素材' });
  writePlan({ root, cfg: ON, plan: first });

  const r = advancePlan({ root, cfg: ON, at: BASE, arcs: [ARC], recall: '新素材' });
  const expiredRows = readLog(root).filter((x) => x.event === 'plan-expire');
  assert.equal(expiredRows.length, 1, '过期要留一行');
  assert.equal(expiredRows[0].planId, first.id);
  assert.equal(expiredRows[0].outcome, 'expired');
  assert.equal(r.started, true, '过期后按新计划继续');
  assert.notEqual(r.plan.id, first.id);
});

test('P⑥ 没素材不开计划；配置 clamp；写盘失败不抛', () => {
  assert.equal(startPlan({ cfg: ON, at: BASE, arc: null, recall: null }), null, '无弧无素材 → 不开');

  const c = resolvePlanConfig({ autonomous: { plan: { cooldownMs: -1, maxSteps: 99, expireMs: 1 } } });
  assert.equal(c.cooldownMs, 0);
  assert.equal(c.maxSteps, 6);
  assert.equal(c.expireMs, 600000);

  const root = tmpRoot();
  // root 指向一个文件 → mkdir 必失败，只能返回 ok:false，不能抛。
  const badRoot = path.join(root, 'not-a-dir');
  fs.writeFileSync(badRoot, 'x', 'utf8');
  const w = writePlan({ root: badRoot, cfg: ON, plan: { id: 'plan-00000001', steps: [{ kind: 'note', action: 'write_playground' }] } });
  assert.equal(w.ok, false);
  assert.match(w.reason, /write-failed/);
  assert.equal(readPlan({ root: badRoot, cfg: ON }), null, '坏路径读回 null');
});
