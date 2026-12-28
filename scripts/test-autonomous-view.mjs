// T1 体验层只读投影库判据（autonomous-view-lib.js）。
// 铁律：藏的是打扰不是证据——体验层只读审计投影，永不写审计。
// 判据锁：坏文件容错、时间线倒序带 reason、记忆卡来源/证据、无写审计接口、
//         投影前后 verifyAudit 不变、有界上限。TDD：先红（模块不存在），再实现。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  VIEW_DEFAULTS, resolveViewConfig, buildTimeline, buildMemoryWall,
  buildDecisionReasons, buildView, writeView, viewFilePath
} from '../src/autonomous/autonomous-view-lib.js';
import { appendAudit, verifyAudit, readAudit } from '../src/autonomous/autonomous-audit-lib.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-view-'));
const j = (o) => JSON.stringify(o);

test('resolveViewConfig：默认值 + clamp + 上限', () => {
  const d = resolveViewConfig({});
  assert.ok(d.maxTimeline >= 1 && d.maxMemory >= 1);
  const c = resolveViewConfig({ autonomous: { view: { maxTimeline: -1, maxMemory: 999999, enabled: false } } });
  assert.ok(c.maxTimeline >= 1);
  assert.ok(c.maxMemory <= VIEW_DEFAULTS.maxMemory);
  assert.equal(c.enabled, false);
});

test('审计事件 → 时间线：倒序、带 reason、白名单路径截断', () => {
  const sd = path.join(tmp(), 'state');
  appendAudit(sd, { module: 'intent', event: 'DECIDE', detail: { reason: '想画画', tier: 'light', target: 'C:\\secret\\deep\\path\\a.md' } }, { at: 1000 });
  appendAudit(sd, { module: 'exec', event: 'EXECUTE', detail: { reason: '想画画', target: 'C:\\secret\\deep\\path\\a.md' } }, { at: 2000 });
  appendAudit(sd, { module: 'homecoming', event: 'HOMECOMING', detail: { state: 'STANDBY' } }, { at: 3000 });
  const tl = buildTimeline(readAudit(sd), { maxTimeline: 10, maxPathChars: 12 });
  assert.equal(tl.length, 3);
  assert.ok(tl[0].at >= tl[1].at && tl[1].at >= tl[2].at, '倒序');
  assert.equal(tl[0].event, 'HOMECOMING');
  const exec = tl.find((x) => x.event === 'EXECUTE');
  assert.equal(exec.reason, '想画画', '带决策原因');
  assert.ok(exec.target.length <= 12, '路径被截断');
});

test('时间线只挑体验层白名单事件，忽略其它审计噪声', () => {
  const sd = path.join(tmp(), 'state');
  appendAudit(sd, { module: 'x', event: 'FREEZE_BLOCK', detail: {} }, { at: 1000 });
  appendAudit(sd, { module: 'x', event: 'NOISE_EVENT', detail: {} }, { at: 2000 });
  const tl = buildTimeline(readAudit(sd), { maxTimeline: 10 });
  assert.deepEqual(tl.map((x) => x.event), ['FREEZE_BLOCK'], '只保留白名单事件');
});

test('REST 默认不进时间线；审计行仍在（藏打扰不藏证据）', () => {
  const sd = path.join(tmp(), 'state');
  appendAudit(sd, { module: 'intent', event: 'DECIDE', detail: { reason: '想写便签' } }, { at: 1000 });
  appendAudit(sd, { module: 'intent', event: 'REST', detail: { reason: '她选择待着：有点累', will: 'rest', source: 'model' } }, { at: 2000 });
  appendAudit(sd, { module: 'exec', event: 'EXECUTE', detail: { reason: '写便签' } }, { at: 3000 });
  // 默认（showRest 未开）：REST 不刷时间线
  const tl = buildTimeline(readAudit(sd), { maxTimeline: 10 });
  assert.deepEqual(tl.map((x) => x.event).sort(), ['DECIDE', 'EXECUTE'], 'REST 不再显示');
  // 审计链一条不少
  const rows = readAudit(sd);
  assert.equal(rows.filter((r) => r.event === 'REST').length, 1, 'REST 审计行仍在');
  assert.equal(verifyAudit(sd).ok, true, '隐藏不影响审计完整性');
  // 显式开 showRest 仍可看（保留选择权）
  const tl2 = buildTimeline(readAudit(sd), { maxTimeline: 10, showRest: true });
  assert.ok(tl2.some((x) => x.event === 'REST'), '开关打开可显示');
});

test('记忆墙：洞察/种子/persona 三类来源 + 证据 + 有界', () => {
  const root = tmp();
  const state = path.join(root, 'state');
  fs.mkdirSync(path.join(state, 'sleep'), { recursive: true });
  fs.mkdirSync(path.join(state, 'offline-rollup'), { recursive: true });
  fs.writeFileSync(path.join(state, 'sleep', 'learned-context.json'), j({
    insights: [{ id: 't-1', text: '认错不脸红', evidence: '早教过自己', kind: 'habit', at: '2026-12-05T05:00:00Z', history: [{ reason: 'replace' }] }]
  }));
  fs.writeFileSync(path.join(state, 'offline-rollup', 'seeds.json'), j({
    seeds: [{ text: '被惦记的30分钟', source: 'insight', at: '2026-12-05T06:00:00Z' }]
  }));
  fs.writeFileSync(path.join(state, 'persona.json'), j({
    items: [{ text: '验锅分工', createdAt: 1796007552486, touchedAt: 1796007552486 }]
  }));
  const wall = buildMemoryWall(state, { maxMemory: 10 });
  const sources = new Set(wall.map((x) => x.source));
  assert.ok(sources.has('insight') && sources.has('seed') && sources.has('persona'), `来源=${[...sources]}`);
  const ins = wall.find((x) => x.source === 'insight');
  assert.equal(ins.evidence, '早教过自己');
  assert.ok(Array.isArray(ins.history) && ins.history.length === 1, '展开留痕');
  const bounded = buildMemoryWall(state, { maxMemory: 1 });
  assert.equal(bounded.length, 1, '有界上限');
});

test('决策原因：只来自审计 DECIDE 记录，不现场编造', () => {
  const sd = path.join(tmp(), 'state');
  appendAudit(sd, { module: 'intent', event: 'DECIDE', detail: { reason: '原话理由', tier: 'light' } }, { at: 1000 });
  appendAudit(sd, { module: 'exec', event: 'EXECUTE', detail: { reason: '执行自己编的' } }, { at: 2000 });
  const reasons = buildDecisionReasons(readAudit(sd));
  assert.equal(reasons.length, 1, '只有 DECIDE 一条');
  assert.equal(reasons[0].reason, '原话理由', '取审计原值，不取 EXECUTE 里的');
});

test('坏文件容错：JSON 损坏 / 文件缺失不抛错、返回空', () => {
  const root = tmp();
  const state = path.join(root, 'state');
  fs.mkdirSync(path.join(state, 'sleep'), { recursive: true });
  fs.writeFileSync(path.join(state, 'sleep', 'learned-context.json'), '{bad json');
  const wall = buildMemoryWall(state, { maxMemory: 10 });
  assert.ok(Array.isArray(wall));
  const tl = buildTimeline([{ _bad: true, _raw: 'x' }], { maxTimeline: 10 });
  assert.ok(Array.isArray(tl), '坏审计行不抛错');
});

test('投影后 verifyAudit 不变、审计文件字节不变（体验层不写审计）', () => {
  const state = path.join(tmp(), 'state');
  appendAudit(state, { module: 'intent', event: 'DECIDE', detail: { reason: 'x' } }, { at: 1000 });
  const before = verifyAudit(state, { hmacKey: null });
  const auditBytes = fs.readFileSync(path.join(state, 'audit.jsonl'), 'utf8');
  const v = buildView(state, {});
  writeView(state, v, {});
  const after = verifyAudit(state, { hmacKey: null });
  assert.deepEqual(after, before, '校验结果不变');
  assert.equal(fs.readFileSync(path.join(state, 'audit.jsonl'), 'utf8'), auditBytes, '审计字节不变');
  assert.ok(v.timeline && v.memory && v.reasons, '视图三块齐全');
});

test('写投影到 view/ 独立文件，不动 audit.jsonl', () => {
  const state = path.join(tmp(), 'state');
  appendAudit(state, { module: 'intent', event: 'DECIDE', detail: { reason: 'x' } }, { at: 1000 });
  const v = buildView(state, {});
  const paths = writeView(state, v, {});
  assert.ok(paths.timeline && paths.memory && paths.reasons, '返回三份投影路径');
  for (const p of Object.values(paths)) {
    assert.ok(p.includes('view') && !p.includes('audit.jsonl'), `投影路径独立: ${p}`);
    assert.ok(fs.existsSync(p), `文件存在: ${p}`);
  }
});

test('viewFilePath 路径含 view 子目录', () => {
  const p = viewFilePath('/tmp/state', 'timeline');
  assert.match(p, /view/);
  assert.match(p, /timeline\.json$/);
});
