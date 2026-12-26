// T7 归位过渡动画判据：数据来源审计 HOMECOMING + 5s 窗口 + 仅控制台内 + 可关闭。
// 纪律：体验层可隐匿、审计层不可隐匿；动画是归位完成的反馈，不是通知。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildView, buildHomecoming, homecomingInWindow, writeView } from '../src/autonomous/autonomous-view-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VIEW = fs.readFileSync(path.join(ROOT, 'src', 'autonomous', 'autonomous-view-lib.js'), 'utf8');
const BRIDGE = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8')
  // 2026-12-14 第50刀：自主只读七端点已搬到 console-routes-autonomous.js。
  // 断言同时读两份，既覆盖搬家后的实现，也不会漏掉 bridge.js 里的装配。
  + '\n' + fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-autonomous.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'console.html'), 'utf8');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 't7-hc-'));
const audit = (d, rows) => fs.writeFileSync(path.join(d, 'audit.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
const EV = (event, ts, seq) => ({ ts, seq, event, module: 'homecoming', detail: event === 'HOMECOMING' ? { reason: '开完窗，关掉，归位' } : {} });

test('T7① 数据层：buildHomecoming 导出且只认 HOMECOMING 事件', () => {
  assert.equal(typeof buildHomecoming, 'function');
  assert.match(VIEW, /buildHomecoming[\s\S]{0,200}HOMECOMING/);
});

test('T7② buildView 输出 homecoming 字段', () => {
  const d = tmp();
  audit(d, [EV('HOMECOMING', '2026-12-05T10:00:00.000Z', 7)]);
  const v = buildView(d);
  assert.ok('homecoming' in v, 'buildView 须输出 homecoming');
  assert.ok(v.homecoming && typeof v.homecoming === 'object');
  fs.rmSync(d, { recursive: true, force: true });
});

test('T7③ 无 HOMECOMING 时留空，不编造姿态/台词', () => {
  const d = tmp();
  audit(d, [EV('EXECUTE', '2026-12-05T10:00:00.000Z', 1)]);
  const hc = buildHomecoming([EV('EXECUTE', '2026-12-05T10:00:00.000Z', 1)]);
  assert.equal(hc.at, null);
  assert.equal(hc.seq, null);
  assert.equal(hc.eventCount, 0);
  fs.rmSync(d, { recursive: true, force: true });
});

test('T7④ 取最近一条 HOMECOMING，带 at/seq/line/windowMs', () => {
  const hc = buildHomecoming([
    EV('HOMECOMING', '2026-12-05T09:00:00.000Z', 3),
    EV('EXECUTE', '2026-12-05T09:30:00.000Z', 4),
    EV('HOMECOMING', '2026-12-05T10:00:00.000Z', 9)
  ]);
  assert.equal(hc.at, '2026-12-05T10:00:00.000Z');
  assert.equal(hc.seq, 9);
  assert.equal(hc.eventCount, 2);
  assert.equal(hc.windowMs, 5000);
  assert.ok(hc.line && typeof hc.line === 'string');
});

test('T7⑤ 台词固定、无本地路径、标「它的说法」措辞来源', () => {
  const hc = buildHomecoming([EV('HOMECOMING', '2026-12-05T10:00:00.000Z', 1)]);
  assert.doesNotMatch(hc.line, /[A-Za-z]:\\|C:|Users/);
  assert.ok(/刚好|这儿|回来/.test(hc.line), '台词须是归位反馈，非通知');
  assert.equal(hc.isClaim, true);
});

test('T7⑥ 坏行与异构行过滤，不抛错', () => {
  const hc = buildHomecoming([{ _bad: true }, null, 'x', {}, EV('HOMECOMING', '2026-12-05T10:00:00.000Z', 2)]);
  assert.equal(hc.eventCount, 1);
  assert.equal(hc.seq, 2);
});

test('T7⑦ 5s 窗口判定：窗口内 true / 超时 false / 无事件 false / 未来时间 false', () => {
  const now = Date.parse('2026-12-05T10:00:03.000Z');
  const hc = buildHomecoming([EV('HOMECOMING', '2026-12-05T10:00:00.000Z', 1)]);
  assert.equal(homecomingInWindow(hc, now), true, '3s 内在窗口');
  assert.equal(homecomingInWindow(hc, now + 3000), false, '6s 外不在窗口');
  assert.equal(homecomingInWindow(buildHomecoming([]), now), false);
  assert.equal(homecomingInWindow(hc, now - 5000), false, '归位在未来不算');
});

test('T7⑧ 边界：恰好 5000ms 仍算窗口内', () => {
  const hc = buildHomecoming([EV('HOMECOMING', '2026-12-05T10:00:00.000Z', 1)]);
  assert.equal(homecomingInWindow(hc, Date.parse('2026-12-05T10:00:05.000Z')), true);
});

test('T7⑨ writeView 只写 view/*，不碰 audit.jsonl', () => {
  const d = tmp();
  const auditFile = path.join(d, 'audit.jsonl');
  fs.writeFileSync(auditFile, 'SENTINEL\n', 'utf8');
  const v = buildView(d);
  const r = writeView(d, v);
  assert.equal(fs.readFileSync(auditFile, 'utf8'), 'SENTINEL\n');
  assert.ok(fs.existsSync(path.join(d, 'view', 'homecoming.json')));
  assert.ok(r.homecoming, 'writeView 返回的路径表须含 homecoming');
  fs.rmSync(d, { recursive: true, force: true });
});

test('T7⑩ 桥接 API 带出 homecoming 与计数', () => {
  assert.match(BRIDGE, /homecoming:\s*view\.homecoming/);
  assert.match(BRIDGE, /counts:\s*\{[^}]*homecoming:\s*view\.homecoming\.eventCount/);
});

test('T7⑪ 前端有归位动画开关与手动预览入口', () => {
  assert.match(HTML, /id="autoHomecomingToggle"[^>]*checked/);
  assert.match(HTML, /id="autoHomecomingPreview"/);
  assert.match(HTML, /id="autoHomecoming"/);
});

test('T7⑫ 前端有 CSS 淡入淡出，时长受 5s 窗口约束', () => {
  assert.match(HTML, /@keyframes\s+auto-homecoming/);
  assert.match(HTML, /autoHomecoming[\s\S]{0,400}(5000|5s)/);
});

test('T7⑬ 不弹窗、不推送、不占前台', () => {
  assert.doesNotMatch(HTML, /autoHomecoming[\s\S]{0,600}\b(alert|window\.open|Notification)\s*\(/);
});

test('T7⑭ 开关持久化且默认开，异常也默认开', () => {
  assert.match(HTML, /qq-console-homecoming/);
  assert.match(HTML, /function\s+homecomingVisible\(\)[\s\S]{0,300}true/);
  assert.match(HTML, /homecomingVisible\(\)\s*\?/);
});

test('T7⑮ 手动预览只在控制台内触发，标「预览」不冒充真实归位', () => {
  assert.match(HTML, /autoHomecomingPreview[\s\S]{0,500}预览/);
  assert.match(HTML, /预览/);
});
