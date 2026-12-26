// T9 分层回归判据：体验层任何改动都不得污染审计层（单一真源）。
// 三层硬门禁来自 dsh-autonomous-mvp/docs/liveliness-design.md §3：
//   审计层不可隐匿 / 体验层隐匿 / 数据真实性。
// TDD：本文件先跑全红，再实现 src/autonomous-regression-lib.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendAudit, verifyAudit } from '../src/autonomous/autonomous-audit-lib.js';
import {
  REGRESSION_LAYERS, resolveRegressionConfig,
  scanAuditPurity, probeAuditMonotonic, checkTruthLayer, runLayeredRegression
} from '../src/autonomous/autonomous-regression-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB = fs.readFileSync(path.join(ROOT, 'src', 'autonomous', 'autonomous-regression-lib.js'), 'utf8');
const BRIDGE = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8')
  // 2026-12-14 第50刀：自主只读七端点已搬到 console-routes-autonomous.js，断言两份一起读。
  + '\n' + fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-autonomous.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'console.html'), 'utf8');
const KEY = 't9-regression-hmac-key';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 't9-reg-'));
const clean = (d) => fs.rmSync(d, { recursive: true, force: true });

const emptyView = () => ({
  generatedAt: '2026-12-05T00:00:00.000Z',
  timeline: [], memory: [], memoryCards: [], reasons: [], weights: [],
  homecoming: { at: null, seq: null, line: null, windowMs: 5000, eventCount: 0, isClaim: false },
  resource: { sampled: false, state: 'SIGNAL_MISSING' }
});

function seedView(d) {
  const dir = path.join(d, 'view');
  fs.mkdirSync(dir, { recursive: true });
  const names = ['timeline', 'memory', 'memory-cards', 'reasons', 'weights', 'homecoming', 'resource'];
  for (const n of names) {
    fs.writeFileSync(path.join(dir, `${n}.json`), JSON.stringify({ generatedAt: '2026-12-05T00:00:00.000Z', count: 0, items: [] }), 'utf8');
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    generatedAt: '2026-12-05T00:00:00.000Z', source: 'read-only-projection', files: names
  }), 'utf8');
  return names;
}

test('T9① 核心库导出齐全', () => {
  assert.equal(typeof runLayeredRegression, 'function');
  assert.equal(typeof scanAuditPurity, 'function');
  assert.equal(typeof probeAuditMonotonic, 'function');
  assert.equal(typeof checkTruthLayer, 'function');
  assert.equal(typeof resolveRegressionConfig, 'function');
  assert.ok(Array.isArray(REGRESSION_LAYERS));
});

test('T9② 四层定义齐全且顺序固定', () => {
  assert.deepEqual(REGRESSION_LAYERS.map((l) => l.id), ['AUDIT', 'VIEW', 'TRUTH', 'QUIET']);
  for (const l of REGRESSION_LAYERS) {
    assert.ok(l.title, `${l.id} 缺中文标题`);
    assert.ok(l.gate, `${l.id} 缺门禁说明`);
  }
});

test('T9③ 回归配置默认开（纯只读检查，不碰总闸）', () => {
  const c = resolveRegressionConfig({});
  assert.equal(c.enabled, true);
  assert.ok(Number.isFinite(c.maxFindings));
});

test('T9④ 空审计链：verifyAudit ok，探针前后零变化', () => {
  const d = tmp();
  const p = probeAuditMonotonic(d, {}, { hmacKey: KEY });
  assert.equal(p.ok, true);
  assert.equal(p.before.lines, 0);
  assert.equal(p.after.lines, 0);
  assert.equal(p.after.ok, true);
  clean(d);
});

test('T9⑤ 带 HMAC 审计链：投影前后行数/字节/校验结果全不变', () => {
  const d = tmp();
  appendAudit(d, { module: 'autonomous', event: 'DECIDE', detail: { reason: '空闲，做一件小事' } }, { hmacKey: KEY });
  appendAudit(d, { module: 'autonomous', event: 'EXECUTE', detail: { target: 'note.md' } }, { hmacKey: KEY });
  const before = verifyAudit(d, { hmacKey: KEY });
  const sizeBefore = fs.statSync(path.join(d, 'audit.jsonl')).size;
  const p = probeAuditMonotonic(d, {}, { hmacKey: KEY });
  assert.equal(before.ok, true);
  assert.equal(p.ok, true);
  assert.equal(p.after.lines, before.lines);
  assert.equal(p.after.bytes, sizeBefore);
  assert.equal(p.after.ok, true);
  assert.deepEqual(p.findings, []);
  clean(d);
});

test('T9⑤b 审计行数减少必须被抓（投影期间注入删除）', () => {
  const d = tmp();
  appendAudit(d, { module: 'autonomous', event: 'DECIDE', detail: { reason: '测试' } }, { hmacKey: KEY });
  const p = probeAuditMonotonic(d, {}, {
    hmacKey: KEY,
    onBeforeProjection: () => fs.writeFileSync(path.join(d, 'audit.jsonl'), '', 'utf8')
  });
  assert.equal(p.ok, false);
  assert.match(JSON.stringify(p.findings), /LINES_SHRINK/);
  clean(d);
});

test('T9⑥ 静态扫描：注入 appendAudit 写审计必须被抓', () => {
  const src = "import { appendAudit } from './autonomous-audit-lib.js';\nappendAudit(stateDir, { event: 'X' });\n";
  const r = scanAuditPurity({ sources: { 'src/autonomous/autonomous-view-lib.js': src } });
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r.findings), /APPEND_WRITE/);
});

test('T9⑦ 静态扫描：注入 writeFileSync(auditFilePath(...)) 必须被抓', () => {
  const src = "writeFileSync(auditFilePath(stateDir), 'tampered');\n";
  const r = scanAuditPurity({ sources: { 'src/autonomous/autonomous-view-lib.js': src } });
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r.findings), /APPEND_WRITE/);
});

test('T9⑧ 静态扫描：注入 unlinkSync(auditFilePath(...)) 必须被抓', () => {
  const src = "fs.unlinkSync(auditFilePath(stateDir));\n";
  const r = scanAuditPurity({ sources: { 'src/autonomous/autonomous-view-lib.js': src } });
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r.findings), /DELETE_AUDIT/);
});

test('T9⑨ 静态扫描：真实体验层 lib 干净通过', () => {
  const r = scanAuditPurity({ root: ROOT });
  assert.equal(r.ok, true);
  assert.ok(r.scanned.length >= 2);
  assert.deepEqual(r.findings, []);
});

test('T9⑩ 回归库自身零写审计（静态检查）', () => {
  assert.doesNotMatch(LIB, /append\s*Audit\s*\(/);
  assert.doesNotMatch(LIB, /writeFileSync\s*\(\s*auditFilePath/);
  assert.doesNotMatch(LIB, /unlinkSync\s*\(\s*auditFilePath/);
});

test('T9⑪ VIEW 门禁：七个投影文件 + manifest 齐全时通过', () => {
  const d = tmp();
  seedView(d);
  const r = runLayeredRegression({ stateDir: d, root: ROOT });
  const view = r.layers.find((l) => l.id === 'VIEW');
  assert.equal(view.ok, true, JSON.stringify(view.findings));
  clean(d);
});

test('T9⑫ VIEW 门禁：投影文件缺一只就红', () => {
  const d = tmp();
  const names = seedView(d);
  fs.rmSync(path.join(d, 'view', `${names[0]}.json`));
  const r = runLayeredRegression({ stateDir: d, root: ROOT, opts: { skipWriteView: true } });
  assert.equal(r.layers.find((l) => l.id === 'VIEW').ok, false);
  clean(d);
});

test('T9⑬ 单一真源：投影携带 hash/anchor/prev_hash 凭据必须红', () => {
  const d = tmp();
  seedView(d);
  fs.writeFileSync(path.join(d, 'view', 'timeline.json'), JSON.stringify({
    generatedAt: 'x', count: 1, items: [{ hash: 'aaa', anchor: 'bbb', prev_hash: 'ccc' }]
  }), 'utf8');
  const r = runLayeredRegression({ stateDir: d, root: ROOT, opts: { skipWriteView: true } });
  const view = r.layers.find((l) => l.id === 'VIEW');
  assert.equal(view.ok, false);
  assert.match(JSON.stringify(view.findings), /CREDENTIAL_LEAK/);
  clean(d);
});

test('T9⑭ TRUTH 门禁：脏 episodeId 必须红', () => {
  const v = emptyView();
  v.weights = [{ episodeId: 'not-ep', theme: '画画', delta: 0.06, source: 'episodic' }];
  const r = checkTruthLayer(v, []);
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r.findings), /EPISODE_REF/);
});

test('T9⑮ TRUTH 门禁：δ 字符串数字必须红（严格类型）', () => {
  const v = emptyView();
  v.weights = [{ episodeId: 'ep-1234abcd', theme: '画画', delta: '0.06', source: 'episodic' }];
  const r = checkTruthLayer(v, []);
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r.findings), /DELTA_TYPE/);
});

test('T9⑯ TRUTH 门禁：reason 的 seq 在审计里找不到必须红', () => {
  const v = emptyView();
  v.reasons = [{ seq: 999, reason: '现场编的', isClaim: true }];
  const rows = [{ seq: 1, event: 'DECIDE', detail: { reason: '真原因' } }];
  const r = checkTruthLayer(v, rows);
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r.findings), /REASON_SOURCE/);
});

test('T9⑰ TRUTH 门禁：无 HOMECOMING 审计却显示归位台词必须红', () => {
  const v = emptyView();
  v.homecoming = { at: '2026-12-05T00:00:00.000Z', seq: 1, line: '嗯，我刚好在这儿', eventCount: 1, isClaim: true };
  const r = checkTruthLayer(v, []);
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r.findings), /HOMECOMING_SOURCE/);
});

test('T9⑱ TRUTH 门禁：干净数据通过', () => {
  const v = emptyView();
  v.weights = [{ episodeId: 'ep-1234abcd', theme: '画画', delta: 0.06, source: 'episodic' }];
  v.reasons = [{ seq: 1, reason: '空闲，做一件小事', isClaim: true }];
  const rows = [{ seq: 1, event: 'DECIDE', detail: { reason: '空闲，做一件小事' } }];
  const r = checkTruthLayer(v, rows);
  assert.equal(r.ok, true);
  assert.deepEqual(r.findings, []);
});

test('T9⑲ QUIET 门禁：归位动画可关闭、面板默认折叠、体验层无推送', () => {
  const d = tmp();
  seedView(d);
  const r = runLayeredRegression({ stateDir: d, root: ROOT });
  const quiet = r.layers.find((l) => l.id === 'QUIET');
  assert.equal(quiet.ok, true, JSON.stringify(quiet.findings));
  clean(d);
});

test('T9⑳ 汇总结果：四层齐全、总判定、中文摘要、时间戳', () => {
  const d = tmp();
  seedView(d);
  const r = runLayeredRegression({ stateDir: d, root: ROOT });
  assert.equal(r.layers.length, 4);
  assert.equal(r.ok, true);
  assert.ok(r.at);
  assert.match(r.summary, /审计层/);
  assert.match(r.summary, /4\/4/);
  clean(d);
});

test('T9㉑ 桥接有分层回归只读 API', () => {
  assert.match(BRIDGE, /\/api\/autonomous\/regression/);
  assert.match(BRIDGE, /runLayeredRegression/);
});

test('T9㉒ 控制台有分层回归卡与跑一遍按钮', () => {
  assert.match(HTML, /id="autoRegressionCard"/);
  assert.match(HTML, /id="autoRegressionRun"/);
  assert.match(HTML, /id="autoRegressionBody"/);
});

test('T9㉓ 前端不重复实现门禁逻辑（只读渲染）', () => {
  // 按「脚本块」定位，而不是取最后一个 <script>：控制台后来又追加了游戏模式等脚本，
  // 取最后一个会误把别的脚本当自主面板判据（2026-12-08 修，判据意图不变）。
  const segments = HTML.split('<script>').slice(1).map((s) => s.slice(0, s.indexOf('</script>')));
  const script = segments.find((s) => s.includes('/api/autonomous/')) || '';
  assert.ok(script, '控制台应有调用自主分层接口的脚本块');
  assert.doesNotMatch(script, /verifyAudit|appendAudit|audit\.jsonl/);
  assert.match(script, /\/api\/autonomous\/regression/);
});

test('T9㉔ CLI 存在且含 --json/--write/--full', () => {
  const cli = fs.readFileSync(path.join(ROOT, 'scripts', 'autonomous-regression.mjs'), 'utf8');
  assert.match(cli, /--json/);
  assert.match(cli, /--write/);
  assert.match(cli, /--full/);
  assert.match(cli, /runLayeredRegression/);
});
