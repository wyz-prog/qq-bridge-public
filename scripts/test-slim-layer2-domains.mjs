// 精简批次 A-2b 判据：剩余 5 个签到域编排壳外移（绞杀者模式 Asset Capture）
// 依赖全部显式注入：readJsonSafe/log/logThrottled/execFile + 两个外部 schedule 模块的辅助函数。
// 只外移 run/schedule 编排逻辑；bridge.js 保留同名薄包装，调用点零改动。
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBridgeSource } from './lib/bridge-source.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const src = join(root, 'src');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}

const mod = await import(pathToFileURL(join(src, 'checkin-domains.js')).href);
const bridge = readBridgeSource();
const tmp = mkdtempSync(join(tmpdir(), 'slim-domains-'));

console.log('--- 工厂结构 ---');
ok('F1 导出 createCheckinDomains', () => assert.equal(typeof mod.createCheckinDomains, 'function'));

// 注入替身：execFile 记录调用但不真跑；日志收集；readJsonSafe 按路径返回预设
function makeDeps(overrides = {}) {
  const calls = [];
  const logs = [];
  const throt = [];
  const files = new Map();
  const deps = {
    readJsonSafe: (f, def) => files.has(f) ? files.get(f) : (def ?? {}),
    log: (...a) => logs.push(a.join(' ')),
    logThrottled: (sig, ms, ...a) => throt.push([sig, a.join(' ')]),
    execFile: (bin, args, opts, cb) => { calls.push({ bin, args, opts }); cb(null, '', ''); },
    // teleagent 辅助：默认放行，gate 说 done 时跳过
    decide: ({ done }) => done ? { run: false, reason: '当天已签' } : { run: true, gate: {} },
    stampSaysDone: () => true, utc8DayKey: () => '2026-12-10',
    notaskBeforeWindow: () => false, msUntilNextDailyWindow: () => 1000,
    BOOT_DELAY_MS: 1000, CHECKIN_TICK_MS: 2000,
    // doubao 辅助：默认放行
    doubaoDecide: ({ done }) => done ? { run: false, reason: '封顶' } : { run: true, gate: {} },
    doubaoClassifyFailure: () => ({ kind: 'none', cooldownMs: 0 }),
    doubaoStampSaysDone: () => true, doubaoUtc8DayKey: () => '2026-12-10',
    doubaoIsVisitBlocked: () => false,
    DOUBAO_BOOT_DELAY_MS: 1000, DOUBAO_PATROL_MS: 2000,
    ...overrides,
  };
  return { deps, calls, logs, throt, files };
}

const built = makeDeps();
const ck = mod.createCheckinDomains(built.deps);

console.log('--- 五域接口 ---');
for (const name of ['teleagent', 'workbuddy', 'modelscope', 'dumate', 'doubao']) {
  ok(`D-${name} 提供 run + schedule`, () => {
    assert.equal(typeof ck[name].run, 'function');
    assert.equal(typeof ck[name].schedule, 'function');
  });
}

console.log('--- 行为：跳过路径不跑脚本 ---');
await okAsync('B1 teleagent 当天已签 → 不跑脚本', async () => {
  const b = makeDeps({ decide: () => ({ run: false, reason: '当天已签' }) });
  const c = mod.createCheckinDomains(b.deps);
  await c.teleagent.run('测试');
  assert.equal(b.calls.length, 0, '跳过时不应执行签到脚本');
});
await okAsync('B2 workbuddy 今日全签 → 不跑脚本', async () => {
  const b = makeDeps();
  b.files.set('D:/qq-bridge/state/workbuddy-checkin.json', {
    date: new Date().toLocaleDateString('sv-SE'),
    accounts: [{ key: 'workbuddy:main', ok: true }, { key: 'workbuddy:sub', ok: true }],
  });
  const c = mod.createCheckinDomains(b.deps);
  await c.workbuddy.run('测试');
  assert.equal(b.calls.length, 0, '今日全签时不应执行签到脚本');
});
await okAsync('B3 dumate 今日全签 → 不跑脚本', async () => {
  const b = makeDeps();
  b.files.set('D:/qq-bridge/state/dumate-checkin.json', {
    date: new Date().toLocaleDateString('sv-SE'),
    accounts: [{ label: 'main', ok: true }],
  });
  const c = mod.createCheckinDomains(b.deps);
  await c.dumate.run('测试');
  assert.equal(b.calls.length, 0, '今日全签时不应执行签到脚本');
});
await okAsync('B4 doubao 闸门封顶 → 不跑脚本', async () => {
  const b = makeDeps({ doubaoDecide: () => ({ run: false, reason: '当天失败 3 次封顶' }) });
  const c = mod.createCheckinDomains(b.deps);
  await c.doubao.run('测试');
  assert.equal(b.calls.length, 0, '封顶时不应执行签到脚本');
  assert.ok(b.throt.length > 0, '跳过应留痕');
});
await okAsync('B5 modelscope 放行 → 调用脚本且带 --warm', async () => {
  const b = makeDeps();
  const c = mod.createCheckinDomains(b.deps);
  await c.modelscope.run('测试');
  assert.equal(b.calls.length, 1, '应执行一次巡检脚本');
  assert.ok(b.calls[0].args.includes('--warm'), '应带 --warm 催额度');
});

console.log('--- 接入点：bridge.js 薄包装 ---');
ok('I1 bridge import createCheckinDomains', () => {
  assert.match(bridge, /import \{ createCheckinDomains \} from '\.\/checkin-domains\.js'/);
});
ok('I2 五域调度薄包装保留原名（run 包装 12-16 已清，能力仍在工厂）', () => {
  // 2026-12-16：run*AutoCheckin 这几个 async 薄包装全仓库零调用，已随拆分清掉（bridge 里只剩
  // schedule*）；工厂 checkin-domains 的返回对象仍是 { run, schedule }，手动触发能力没丢。
  for (const fn of ['scheduleTeleagentAutoCheckin',
    'scheduleWorkbuddyAutoCheckin',
    'scheduleModelscopeDailyCheckin',
    'scheduleDumateAutoCheckin',
    'scheduleDoubaoAutoCheckin']) {
    assert.match(bridge, new RegExp(`function ${fn}\\(`), `${fn} 薄包装缺失`);
  }
  const domainsSrc = readFileSync(join(src, 'checkin-domains.js'), 'utf8');
  for (const domain of ['teleagent', 'workbuddy', 'modelscope', 'dumate', 'doubao']) {
    assert.match(domainsSrc, new RegExp(`${domain}: \\{ run: \\w+, schedule: \\w+ \\}`), `${domain} 域不再同时提供 run/schedule`);
  }
});
ok('I3 调度薄包装委托工厂（无残留实现）', () => {
  // 每个薄包装函数体应只有一行 return ...checkinDomains.<域>.schedule
  const pairs = [
    ['scheduleTeleagentAutoCheckin', 'teleagent.schedule'],
    ['scheduleWorkbuddyAutoCheckin', 'workbuddy.schedule'],
    ['scheduleModelscopeDailyCheckin', 'modelscope.schedule'],
    ['scheduleDumateAutoCheckin', 'dumate.schedule'],
    ['scheduleDoubaoAutoCheckin', 'doubao.schedule'],
  ];
  for (const [fn, target] of pairs) {
    const re = new RegExp(`function ${fn}\\([^)]*\\)\\s*\\{[^{}]*checkinDomains\\.${target.replace('.', '\\.')}\\([^{}]*\\)\\s*;?\\s*\\}`);
    assert.match(bridge, re, `${fn} 不是薄包装或委托目标错`);
  }
});
ok('I4 五处调度启动调用点保留', () => {
  for (const fn of ['scheduleTeleagentAutoCheckin', 'scheduleModelscopeDailyCheckin',
    'scheduleDumateAutoCheckin', 'scheduleWorkbuddyAutoCheckin', 'scheduleDoubaoAutoCheckin']) {
    // 【2026-12-19】启动调用点已随 wiring 搬进 src/bridge-stage-02b.js，且写成 `scope.<fn>()`。
    assert.match(bridge, new RegExp(`try \\{ (?:scope\\.)?${fn}\\(\\)`), `${fn} 调度调用点丢失`);
  }
});
ok('I5 工厂装配块存在', () => {
  assert.match(bridge, /createCheckinDomains\(\{/);
});
ok('I6 工厂实现内容保真（逐字节指纹）', () => {
  // 外移是实现逐字节搬迁；任何对工厂文案/逻辑的改动都必须显式更新此指纹。
  // 2026-12-24 d183f58e 只把 skipSpawn 的日志文案改成带 tag（行为未变），显式跟指纹。
  const text = readFileSync(join(src, 'checkin-domains.js'), 'utf8');
  assert.equal(createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex'),
    'b8a81bbad8db580760dc210bd1fd6bab96bb6801a1785fa0960237e54bc5cee6');
});

rmSync(tmp, { recursive: true, force: true });
console.log(`\nRESULT ${pass}/${pass + fail} PASS`);
if (fail) process.exit(1);
