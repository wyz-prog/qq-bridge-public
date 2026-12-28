// T8 资源降频判据。
// 2026-12-14 口径变更：从一刀切禁掉改为降频排队——
//   旧：CPU>40% / 离电 → paused=true、allow=false、整轮静默；
//   新：高负载/离电 → paused=false、throttle=2、deferHeavy=true、allow=true（轻动作照跑，重动作排队）；
//   只有 SIGNAL_MISSING（无快照/过期/信号非法）才 fail-closed 暂停，FOREGROUND 为 presence 硬门。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RESOURCE_DEFAULTS, resolveResourceConfig, classifyResource,
  readResourceSnapshot, buildResourceView, resourceGate
} from '../src/autonomous/autonomous-resource-lib.js';
import { buildView, writeView } from '../src/autonomous/autonomous-view-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB = fs.readFileSync(path.join(ROOT, 'src', 'autonomous', 'autonomous-resource-lib.js'), 'utf8');
const BRIDGE = fs.readFileSync(path.join(ROOT, 'src', 'bridge.js'), 'utf8')
  // 2026-12-14 第50刀：自主只读七端点已搬到 console-routes-autonomous.js，断言两份一起读。
  + '\n' + fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-autonomous.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'console.html'), 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 't8-res-'));
const BAT = (onBattery = false, level = 100) => ({ onBattery, level });
const SIG = (cpuPct = 8, battery = BAT()) => ({ battery, cpuPct });

test('T8① 核心库导出齐全', () => {
  assert.equal(typeof resolveResourceConfig, 'function');
  assert.equal(typeof classifyResource, 'function');
  assert.equal(typeof readResourceSnapshot, 'function');
  assert.equal(typeof buildResourceView, 'function');
  assert.equal(RESOURCE_DEFAULTS.enabled, false, '总闸默认关');
});

test('T8② 配置从 autonomous.resources 读，带 clamp 且默认关', () => {
  const c = resolveResourceConfig({ autonomous: { resources: { maxCpuPct: 999, normalTickMs: 1 } } });
  assert.equal(c.enabled, false);
  assert.equal(c.maxCpuPct, 100);
  assert.equal(c.normalTickMs, 250);
  const off = resolveResourceConfig({ autonomous: { resources: false } });
  assert.equal(off.enabled, false);
});

test('T8③ 正常：NORMAL / 不暂停 / 不写审计 / 正常节拍', () => {
  const r = classifyResource({ signals: SIG(8), cfg: { autonomous: { resources: { enabled: true } } }, at: 1000 });
  assert.equal(r.state, 'NORMAL');
  assert.equal(r.paused, false);
  assert.equal(r.auditEvent, null);
  assert.equal(r.tickMs, 1000);
  assert.equal(r.at, 1000);
});

test('T8④ 电池供电：降频排队不停工 + PAUSE_BATTERY', () => {
  const r = classifyResource({ signals: SIG(5, BAT(true, 62)), cfg: { autonomous: { resources: { enabled: true } } } });
  assert.equal(r.state, 'ON_BATTERY');
  // 2026-12-14 口径收窄：paused 只留给信号缺失/前台硬门；离电=降频(throttle 2)+重活后置，不停工。
  assert.equal(r.paused, false);
  assert.equal(r.throttle, 2);
  assert.equal(r.deferHeavy, true);
  assert.equal(r.auditEvent, 'PAUSE_BATTERY');
  assert.equal(r.tickMs, 5000);
  assert.match(r.reason, /电池/);
});

test('T8⑤ CPU 超阈：降频排队不停工 + PAUSE_LOAD', () => {
  const r = classifyResource({ signals: SIG(42), cfg: { autonomous: { resources: { enabled: true } } } });
  assert.equal(r.state, 'HIGH_LOAD');
  assert.equal(r.paused, false);
  assert.equal(r.throttle, 2);
  assert.equal(r.deferHeavy, true);
  assert.equal(r.auditEvent, 'PAUSE_LOAD');
  assert.match(r.reason, /42/);
});

test('T8⑥ 恰好等于阈值不暂停（边界）', () => {
  const r = classifyResource({ signals: SIG(15), cfg: { autonomous: { resources: { enabled: true, maxCpuPct: 15 } } } });
  assert.equal(r.state, 'NORMAL');
});

test('T8⑦ 信号缺失 fail-closed：保守暂停 + PAUSE_LOAD', () => {
  for (const sig of [{}, { battery: BAT() }, { cpuPct: 8 }, { cpuPct: 'x', battery: BAT() }]) {
    const r = classifyResource({ signals: sig, cfg: { autonomous: { resources: { enabled: true } } } });
    assert.equal(r.state, 'SIGNAL_MISSING', JSON.stringify(sig));
    assert.equal(r.paused, true);
    assert.equal(r.auditEvent, 'PAUSE_LOAD');
  }
});

test('T8⑧ 高负载暂停被禁用时信号缺失也不误暂停', () => {
  const r = classifyResource({ signals: {}, cfg: { autonomous: { resources: { enabled: true, pauseOnHighLoad: false } } } });
  assert.equal(r.auditEvent, null);
});

test('T8⑨ 前台有输入：FOREGROUND，无审计（沿用 presence，不重复记账）', () => {
  const r = classifyResource({ signals: { ...SIG(), foregroundInput: true }, cfg: { autonomous: { resources: { enabled: true } } } });
  assert.equal(r.state, 'FOREGROUND');
  assert.equal(r.auditEvent, null);
  assert.equal(r.paused, true);
});

test('T8⑩ 控制台被查看：体验层刷新降到 5s，审计与状态不变', () => {
  const r = classifyResource({ signals: { ...SIG(), consoleViewing: true }, cfg: { autonomous: { resources: { enabled: true } } } });
  assert.equal(r.state, 'NORMAL');
  assert.equal(r.auditEvent, null);
  assert.equal(r.consoleRefreshMs, 5000);
  assert.equal(r.consoleViewing, true);
});

test('T8⑪ 优先级：前台 > 电池 > CPU', () => {
  const c = { autonomous: { resources: { enabled: true } } };
  assert.equal(classifyResource({ signals: { ...SIG(99, BAT(true)), foregroundInput: true }, cfg: c }).state, 'FOREGROUND');
  assert.equal(classifyResource({ signals: SIG(99, BAT(true)), cfg: c }).state, 'ON_BATTERY');
});

test('T8⑫ 禁用 pauseOnBattery 后电池不暂停', () => {
  const r = classifyResource({ signals: SIG(5, BAT(true)), cfg: { autonomous: { resources: { enabled: true, pauseOnBattery: false } } } });
  assert.equal(r.state, 'NORMAL');
  assert.equal(r.auditEvent, null);
});

test('T8⑬ 纯函数零 I/O：判定层不写文件', () => {
  assert.doesNotMatch(LIB.slice(0, LIB.indexOf('export function readResourceSnapshot')), /writeFileSync|appendFileSync|openSync\(/);
});

test('T8⑭ 快照读取：坏文件/缺失返回未采样，不抛错', () => {
  const d = tmp();
  const miss = readResourceSnapshot(d);
  assert.equal(miss.sampled, false);
  fs.writeFileSync(path.join(d, 'resource.json'), '{BAD', 'utf8');
  const bad = readResourceSnapshot(d);
  assert.equal(bad.sampled, false);
  fs.rmSync(d, { recursive: true, force: true });
});

test('T8⑮ 快照读取：真实文件带出状态', () => {
  const d = tmp();
  const r = classifyResource({ signals: SIG(42), cfg: { autonomous: { resources: { enabled: true } } } });
  fs.writeFileSync(path.join(d, 'resource.json'), JSON.stringify(r), 'utf8');
  const got = readResourceSnapshot(d);
  assert.equal(got.sampled, true);
  assert.equal(got.state, 'HIGH_LOAD');
  fs.rmSync(d, { recursive: true, force: true });
});

test('T8⑯ buildView 输出 resource，writeView 落 resource.json', () => {
  const d = tmp();
  const v = buildView(d);
  assert.ok('resource' in v);
  const paths = writeView(d, v);
  assert.ok(paths.resource);
  assert.ok(fs.existsSync(path.join(d, 'view', 'resource.json')));
  fs.rmSync(d, { recursive: true, force: true });
});

test('T8⑰ 只读 view API 带出 resource 与计数', () => {
  assert.match(BRIDGE, /resource:\s*view\.resource/);
  // 搬家后 RESOURCE_STATES 从 deps 注入，前缀可有可无。
  assert.match(BRIDGE, /resource:\s*(?:deps\.)?RESOURCE_STATES\.includes\(view\.resource\.state\)\s*\?\s*1\s*:\s*0/);
});

test('T8⑱ 桥接有资源预览 API，复用同一份库', () => {
  assert.match(BRIDGE, /\/api\/autonomous\/resource/);
  assert.match(BRIDGE, /classifyResource\(\{/);
  assert.match(BRIDGE, /DEMO_SIGNALS\[demo\]/);
});

test('T8⑲ 前端有资源状态卡与模拟信号入口', () => {
  assert.match(HTML, /id="autoResourceCard"/);
  assert.match(HTML, /id="autoResourceDemo"/);
  assert.match(HTML, /id="autoResourceBody"/);
});

test('T8⑳ 前端不重复实现判定阈值（单一实现源）', () => {
  // 单一实现源是全局口径：阈值不许在任何一个 script 块里重复实现，
  // demo API 调用在渲染块（console.html 第 3 块）而非末尾的游戏模式块。
  // 旧判据只取 lastIndexOf('<script>') 之后的末尾块 → demo API 在前面的块里 → 假红。
  const scripts = HTML.match(/<script[^>]*>[\s\S]*?<\/script>/g) || [];
  assert.ok(scripts.length > 0, 'console.html 必须有 script 块');
  const all = scripts.join('\n');
  assert.doesNotMatch(all, /maxCpuPct|cpuPct\s*[<>]=?\s*\d/);
  assert.match(all, /\/api\/autonomous\/resource\?demo=/);
});

test('T8㉑ 执行前闸门：未启用时放行（零行为变化）', () => {
  const d = tmp();
  const g = resourceGate({ stateDir: d, cfg: {} });
  assert.equal(g.allow, true);
  assert.equal(g.state, 'DISABLED');
  fs.rmSync(d, { recursive: true, force: true });
});

test('T8㉒ 执行前闸门：无采样快照 fail-closed', () => {
  const d = tmp();
  const g = resourceGate({ stateDir: d, cfg: { autonomous: { resources: { enabled: true } } } });
  assert.equal(g.allow, false);
  assert.equal(g.state, 'SIGNAL_MISSING');
  assert.equal(g.auditEvent, 'PAUSE_LOAD');
  fs.rmSync(d, { recursive: true, force: true });
});

test('T8㉓ 执行前闸门：快照过期 fail-closed（旧的 NORMAL 不能被复用）', () => {
  const d = tmp();
  const c = { autonomous: { resources: { enabled: true, maxAgeMs: 60000 } } };
  const r = classifyResource({ signals: SIG(8), cfg: c, at: Date.now() - 10 * 60000 });
  fs.writeFileSync(path.join(d, 'resource.json'), JSON.stringify(r), 'utf8');
  const g = resourceGate({ stateDir: d, cfg: c, at: Date.now() });
  assert.equal(g.allow, false);
  assert.equal(g.state, 'SIGNAL_MISSING');
  assert.match(g.reason, /过期/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('T8㉔ 执行前闸门：电池/高负载降频放行（allow=true，不停工），NORMAL 放行', () => {
  const d = tmp();
  const c = { autonomous: { resources: { enabled: true } } };
  const put = (sig) => {
    const r = classifyResource({ signals: sig, cfg: c, at: Date.now() });
    fs.writeFileSync(path.join(d, 'resource.json'), JSON.stringify(r), 'utf8');
  };
  put(SIG(8, BAT(true)));
  let g = resourceGate({ stateDir: d, cfg: c });
  assert.equal(g.state, 'ON_BATTERY');
  assert.equal(g.allow, true, '离电降频不停工（旧口径这里 allow=false 整体静默）');
  assert.equal(g.mode, 'throttle');
  assert.equal(g.throttle, 2);
  assert.equal(g.deferHeavy, true);
  put(SIG(42));
  g = resourceGate({ stateDir: d, cfg: c });
  assert.equal(g.state, 'HIGH_LOAD');
  assert.equal(g.allow, true, '高负载降频不停工（旧口径这里 allow=false 整体静默）');
  assert.equal(g.mode, 'throttle');
  assert.equal(g.throttle, 2);
  assert.equal(g.deferHeavy, true);
  put(SIG(8));
  const ok = resourceGate({ stateDir: d, cfg: c });
  assert.equal(ok.allow, true);
  assert.equal(ok.state, 'NORMAL');
  assert.equal(ok.mode, 'run');
  fs.rmSync(d, { recursive: true, force: true });
});

test('T8㉗ 前台 active-heavy/meeting：NORMAL 节拍下 deferHeavy=true，但不暂停', () => {
  const c = { autonomous: { resources: { enabled: true } } };
  const game = classifyResource({
    signals: { ...SIG(8), foreground: { class: 'active-heavy', heavy: true, privacyNoCapture: false, idleMs: 12000 } },
    cfg: c
  });
  assert.equal(game.state, 'NORMAL');
  assert.equal(game.paused, false);
  assert.equal(game.deferHeavy, true);
  const meeting = classifyResource({
    signals: { ...SIG(8), foreground: { class: 'meeting', heavy: true, privacyNoCapture: false, idleMs: 12000 } },
    cfg: c
  });
  assert.equal(meeting.state, 'NORMAL');
  assert.equal(meeting.paused, false);
  assert.equal(meeting.deferHeavy, true);
  // 常规前台：不 deferHeavy。
  const light = classifyResource({
    signals: { ...SIG(8), foreground: { class: 'active-light', heavy: false, privacyNoCapture: false, idleMs: 12000 } },
    cfg: c
  });
  assert.equal(light.deferHeavy, false);
});

test('T8㉘ 前台采样失败：快照要留原因，idleMs 必须留 null 不能写成 0', () => {
  // 现场（2026-12-25）：state/resource.json 长期 foreground.ok=false、process=null，
  // 但 idleMs 写的是 0（「刚刚有输入」），desk-brief 只好退化成「不知道老大在不在」。
  // 两个坑一起锁：①Number(null)=0 且 isFinite(0)=true，null 被冒充成 0；
  //                ②boot() 把 fg.reason 丢了，谁都不知道是 python 找不到还是窗口拿不到。
  const c = { autonomous: { resources: { enabled: true } } };
  const bad = classifyResource({
    signals: {
      ...SIG(8),
      foreground: { ok: false, reason: 'spawn py ENOENT', idleMs: null, locked: null, at: 1 }
    },
    cfg: c
  });
  assert.equal(bad.foreground.ok, false);
  assert.equal(bad.foreground.reason, 'spawn py ENOENT');
  assert.equal(bad.foreground.idleMs, null, 'null 不能变成 0');

  // 采不到前台不等于资源信号坏了：仍然是 NORMAL，不 fail-closed。
  assert.equal(bad.state, 'NORMAL');
  assert.equal(bad.paused, false);
});

test('T8㉕ 生产接线：A2Runner 执行前过闸门，调度器执行前采样', () => {
  const A2 = fs.readFileSync(path.join(ROOT, 'src', 'autonomous', 'autonomous-a2-exec-lib.js'), 'utf8');
  const SCHED = fs.readFileSync(path.join(ROOT, 'scripts', 'autonomous-scheduler.mjs'), 'utf8');
  assert.match(A2, /resourceGate\(\{\s*stateDir:\s*this\.stateDir,\s*cfg:\s*this\.cfg/);
  assert.match(A2, /RESOURCE_PAUSE/);
  assert.match(SCHED, /autonomous-resource\.mjs'\)\s*,\s*'--write'/);
});

test('T8㉖ 采样器不能忙等：忙等会把自己算进 CPU 忙比', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'autonomous-resource.mjs'), 'utf8');
  assert.match(src, /Atomics\.wait\(/);
  assert.doesNotMatch(src, /while \(Date\.now\(\) < end\)/);
});
