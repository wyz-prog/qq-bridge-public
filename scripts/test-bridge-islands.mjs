// bridge-islands-* / bridge-log 的直测：导出齐全 + 搬出的函数与 bridge.js 原文逐字一致。
import assert from 'node:assert';
import fs from 'node:fs';

// 拆分工作区的备份（不在入库边界内）：只用来做「逐字一致」的比对标尺。
// 2026-12-19：这个路径写死了本机拆分工作区，CI 干净检出上文件不存在 —— readFileSync 直接 ENOENT 把整个测试判红。
// 没有标尺时跳过第 4 节（逐字比对），其余导出/行为断言照跑，并打印跳过原因。
const SPLIT = process.env.BRIDGE_SPLIT_DIR || 'D:/qq-bridge-split';
const BAK = `${SPLIT}/src/bridge.js.bak-peel2`;
const HAS_BAK = fs.existsSync(BAK);

const core = await import('../src/bridge-islands-core.js');
const peel1 = await import('../src/bridge-islands-peel-1.js');
const peel2 = await import('../src/bridge-islands-peel-2.js');
const logmod = await import('../src/bridge-log.js');

let pass = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); pass += 1; };

// 1. 导出规模
ok(Object.keys(core).length >= 45, `core 导出应 ≥45，实际 ${Object.keys(core).length}`);
// 2026-12-19：peel-1 新增供应商健康度那对（markTierBlocked / noteTierFailure），39 → 40。
ok(Object.keys(peel1).length === 40, `peel-1 应 40 个导出，实际 ${Object.keys(peel1).length}`);
for (const name of ['markTierBlocked', 'noteTierFailure', 'isTierCoolingDown', 'tierHealthScore']) {
  ok(typeof peel1[name] === 'function', `peel-1.${name} 应为函数（供应商健康度）`);
}
ok(Object.keys(peel2).length >= 20, `peel-2 应 ≥20 个导出，实际 ${Object.keys(peel2).length}`);
ok(Object.keys(logmod).length === 8, `bridge-log 应 8 个导出，实际 ${Object.keys(logmod).length}`);

// 2. 类型正确
for (const name of ['log', 'logThrottled', 'readJsonSafe', 'atomicWriteJson', 'dshHomeDir', 'readRoleState']) {
  ok(typeof core[name] === 'function', `core.${name} 应为函数`);
}
ok(core.STATE_DIR.endsWith('state'), 'core.STATE_DIR 应指向 state 目录');
ok(core.ROOT.length > 0, 'core.ROOT 应为非空路径');

// 3. 日志链行为：logThrottled 窗口内第二次应返回 false
ok(logmod.log('bridge-islands 自测') === undefined, 'log 应正常返回');
const first = logmod.logThrottled('selftest', 10_000, 'repeat');
const second = logmod.logThrottled('selftest', 10_000, 'repeat');
ok(first === true, '首次 logThrottled 应返回 true');
ok(second === false, '窗口内第二次应返回 false（合并）');

// 4. 逐字一致：搬出的函数体与 bak 原文相同
let compared = 0;
if (!HAS_BAK) {
  // 标尺不在（CI 干净检出 / 别的机器）：比不了原文，但不是产品坏了。
  console.log(`  · 跳过逐字比对：没有拆分工作区标尺（${BAK}），其余断言照跑`);
} else {
const bak = fs.readFileSync(BAK, 'utf8');
function sliceFromBak(name) {
  const re = new RegExp(`^[ \\t]*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`, 'm');
  const m = bak.match(re);
  if (!m) return null;
  const start = m.index;
  const i = bak.indexOf('{', start);
  let depth = 0;
  for (let j = i; j < bak.length; j += 1) {
    if (bak[j] === '{') depth += 1;
    else if (bak[j] === '}') { depth -= 1; if (depth === 0) return bak.slice(start, j + 1).replace(/^\s*(?:export\s+)?/, ''); }
  }
  return null;
}

const norm = (s) => s.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n/g, '\n').trim();

const peel1Text = norm(fs.readFileSync(`${SPLIT}/src/bridge-islands-peel-1.js`, 'utf8'));
const peel2Text = norm(fs.readFileSync(`${SPLIT}/src/bridge-islands-peel-2.js`, 'utf8'));
const coreText = norm(fs.readFileSync(`${SPLIT}/src/bridge-islands-core.js`, 'utf8'));

const missing = [];
for (const [name] of [...Object.entries(peel1), ...Object.entries(peel2)]) {
  const original = sliceFromBak(name);
  if (!original) continue;
  const body = norm(original);
  // 原文函数体必须完整出现在新模块里（允许被 export 前缀包裹）
  const hit = peel1Text.includes(body) || peel2Text.includes(body);
  if (!hit) missing.push(name); else compared += 1;
}
ok(missing.length === 0, `这些函数体与原文不一致或被改写: ${missing.join(',')}`);
ok(compared >= 40, `逐字比对应覆盖 ≥40 个函数，实际 ${compared}`);

// core 里的工具/常量同样来自 bridge.js 原文
for (const name of ['readJsonSafe', 'atomicWriteJson', 'dshHomeDir', 'readRoleState', 'redactKnownTokensOnly', 'readFeedbackEntries']) {
  const original = sliceFromBak(name);
  if (!original) continue;
  ok(coreText.includes(norm(original)), `core.${name} 与 bridge.js 原文不一致`);
  compared += 1;
}
}

console.log(`\n✓ bridge-islands 自测通过：${pass} 条断言，逐字比对 ${compared} 个函数`);