// 阶段 4 判据：投影分离 + 降级自愈（真相→两投影、心跳探针抓静默失败、校准路由定位层级）。
// 目标（交接文档阶段 4）：
//   - 真相→两个投影：控制台时间线（给人）+ 注入句（给模型）；改投影不动真相；
//   - 出错按 CIOAge 校准路由定位层级（事件/重放/投影/注入），不堆 Prompt；
//   - 心跳探针抓"事件写了但场所没读到"的静默失败；
//   - 验收：故意断掉某场所注入，探针报红；恢复自动绿。
// 红线：
//   - 两投影从不同函数产出，改一个不动另一个；
//   - 时间线带 status 标记（inferred 可见但标"推断"），注入句只出事实人话；
//   - inferred 不进注入句（保留阶段三红线）；
//   - 探针断注入报红、恢复绿；校准路由定位到正确层级。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const proj = await import('../src/runtime/runtime-projection.mjs').catch((e) => {
  console.error('[RED] runtime-projection 模块不存在：' + (e?.code || e?.message || e));
  return null;
});

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-proj-'));
  return {
    dir,
    events: path.join(dir, 'runtime-events.jsonl'),
    state: path.join(dir, 'shared-runtime-state.json')
  };
}
function seed(f, withInferred = false) {
  const lines = [
    { type: 'venue-enter', status: 'observed', venue: 'qq', source_ref: 'qq:a', writer: 'bridge.js', dedupeKey: 'a', at: 1000 },
    { type: 'activity', text: '在游乐场写了一张便签', status: 'confirmed', source_ref: 'audit:1', writer: 'scheduler', dedupeKey: 'b', at: 1001 }
  ];
  if (withInferred) lines.push({ type: 'venue-enter', status: 'inferred', venue: 'wechat', source_ref: 'guess:1', writer: 'observer', dedupeKey: 'c', at: 1002 });
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
}

test('P1 模块存在且导出两投影 + 探针 + 校准路由', () => {
  assert.ok(proj, 'runtime-projection 模块必须存在');
  for (const k of ['buildConsoleTimeline', 'buildInjectionLine', 'runProbe', 'calibrate']) {
    assert.equal(typeof proj[k], 'function', `${k} 必须是函数`);
  }
});

test('P2 控制台时间线：给人看，带时间/status/来源，inferred 标注推断', () => {
  if (!proj) assert.fail('模块不存在');
  const { events } = fresh();
  seed(events, true);
  const line = proj.buildConsoleTimeline(events);
  assert.ok(line.includes('QQ'), '时间线显示场所');
  assert.ok(line.includes('便签'), '时间线显示活动');
  assert.ok(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(line), '时间线带可读时间');
  assert.ok(/推断|inferred/.test(line), 'inferred 必须在时间线标注推断');
  assert.ok(line.includes('qq:a') || line.includes('audit:1'), '时间线带 source_ref');
});

test('P3 注入句投影：给模型，只人话，不泄露 status/source_ref/writer/generation', () => {
  if (!proj) assert.fail('模块不存在');
  const { events } = fresh();
  seed(events, true);
  const line = proj.buildInjectionLine(events);
  assert.ok(line.includes('此刻的她') && line.includes('QQ'), '注入句是事实人话');
  assert.ok(!line.includes('inferred'), '注入句不暴露 status');
  assert.ok(!line.includes('source_ref') && !line.includes('writer') && !line.includes('generation'), '注入句不泄露内部字段');
  assert.ok(!line.includes('微信'), 'inferred 的 wechat 不进注入句');
});

test('P4 两投影分离：改时间线不动注入句（投影互不影响）', () => {
  if (!proj) assert.fail('模块不存在');
  const src = fs.readFileSync(path.join(ROOT, 'src', 'runtime/runtime-projection.mjs'), 'utf8');
  assert.ok(/function buildConsoleTimeline/.test(src), '时间线有独立函数');
  assert.ok(/function buildInjectionLine/.test(src), '注入句有独立函数');
  const { events } = fresh();
  seed(events);
  const inj = proj.buildInjectionLine(events);
  // 时间线是给人看的调试投影，注入句是给模型的——改 one 不写 state / 不写 events。
  proj.buildConsoleTimeline(events);
  assert.equal(proj.buildInjectionLine(events), inj, '调时间线后注入句逐字不变');
});

test('P5 探针：注入句与实际重放真相一致 → 绿', () => {
  if (!proj) assert.fail('模块不存在');
  const { events, state } = fresh();
  seed(events);
  const r = proj.runProbe(events, state, 'qq');
  assert.equal(r.ok, true, '场所读到的事实与真相一致 → 探针绿');
  assert.equal(r.level, 'ok');
});

test('P6 探针：故意断掉某场所注入 → 报红且定位到注入层', () => {
  if (!proj) assert.fail('模块不存在');
  const { events, state } = fresh();
  seed(events);
  // venue 期望 qq，模拟场所读到 home（断注入）——探针必须报红且定位注入层。
  const r = proj.runProbe(events, state, 'home');
  assert.equal(r.ok, false, '场所读到旧值 → 探针红');
  assert.equal(r.level, 'injection', '校准路由定位到注入层');
  assert.ok(r.detail.includes('qq') && r.detail.includes('home'), '报告含期望/实际');
});

test('P7 校准路由：事件层坏（无事件）与重放层坏（坏 JSON）定位不同层级', () => {
  if (!proj) assert.fail('模块不存在');
  const { events, state } = fresh();
  // 无事件文件 → 事件层
  const r1 = proj.calibrate({ eventsFile: events, stateFile: state, venue: 'home' });
  assert.equal(r1.level, 'event', '事件缺失定位到事件层');
  // 坏 JSON 行 → 重放层（有文件但读不出有效事件）
  fs.writeFileSync(events, '{bad json\n', 'utf8');
  const r2 = proj.calibrate({ eventsFile: events, stateFile: state, venue: 'home' });
  assert.equal(r2.level, 'replay', '坏事件行定位到重放层');
});

test('P8 探针恢复绿：修正场所值后探针自动转绿', () => {
  if (!proj) assert.fail('模块不存在');
  const { events, state } = fresh();
  seed(events);
  assert.equal(proj.runProbe(events, state, 'home').ok, false, '先红');
  assert.equal(proj.runProbe(events, state, 'qq').ok, true, '恢复后自动绿');
});

test('P10 冷启动基线：state.generation 含旁路前历史（>重放代次）且 venue 一致 → 不报 replay', () => {
  if (!proj) assert.fail('模块不存在');
  const { events, state } = fresh();
  seed(events);
  // 模拟现网：事件 2 条（重放 g2），state 缓存 g226（阶段3旁路前历史），venue 都是 qq。
  fs.writeFileSync(state, JSON.stringify({ identity: '小吉', venue: 'qq', generation: 226, fields: {} }), 'utf8');
  const r = proj.calibrate({ eventsFile: events, stateFile: state, venue: 'qq' });
  assert.notEqual(r.level, 'replay', '历史基线不得误报 replay 故障');
  assert.equal(r.level, 'ok', 'venue 一致且缓存带历史 → 健康');
  // 2026-12-24：runtime-probe.mjs 用 `venueArg ?? route.truth ?? 'qq'` 取待比对场所，
  // ok 分支早先不给 truth 字段，于是永远回落 'qq'，她人在游乐场就误报「期望 playground，场所读到 qq」。
  assert.equal(r.truth, 'qq', 'ok 分支必须把真相 venue 带出来，否则探针回落成 qq 假红');
  assert.equal(typeof r.generation, 'number', 'generation 也要带出，便于对照缓存代次');
});

test('P9 投影只读：构建投影不修改事件日志/state 文件', () => {
  if (!proj) assert.fail('模块不存在');
  const { events, state } = fresh();
  seed(events);
  fs.writeFileSync(state, JSON.stringify({ identity: '小吉', venue: 'qq', generation: 2 }), 'utf8');
  const evBefore = fs.readFileSync(events, 'utf8');
  const stBefore = fs.readFileSync(state, 'utf8');
  proj.buildConsoleTimeline(events);
  proj.buildInjectionLine(events);
  proj.runProbe(events, state, 'qq');
  assert.equal(fs.readFileSync(events, 'utf8'), evBefore, '事件日志未被投影改写');
  assert.equal(fs.readFileSync(state, 'utf8'), stBefore, 'state 未被投影改写');
});
