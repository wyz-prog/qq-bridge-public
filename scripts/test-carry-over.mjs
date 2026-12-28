// 轮换带摘要（carry-over）回归测试
//
// 背景（2026-10-30，老大反馈「家、私聊、群聊像三个人」）：
//   群聊会话到龄（默认 2 小时）会 retire 重建，重建后旧对话一点都不带，
//   于是她在群里「刚聊完就忘」，私聊却一直记得 —— 三个场景记性不同。
//   修法是轮换前把最后若干条（当前 60 条，字数上限 18000）抄下来，交给新会话的首条提示词。
//
// 拆分后口径：常量在 islands-core / stage-07b，渲染工厂在 bridge-build-carry-over-line.js，
// 抓取工厂在 bridge-carryover.js；白名单在 shape/serialize 模块，不再回读 bridge.js 切片。

import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { CARRY_OVER_TTL_MS } from '../src/bridge-islands-core.js';
import { createBuildCarryOverLine } from '../src/bridge-build-carry-over-line.js';
import { createCaptureCarryOverBeforeRetire } from '../src/bridge-carryover.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

const TTL = CARRY_OVER_TTL_MS;
const makeLine = createBuildCarryOverLine({ CARRY_OVER_TTL_MS: TTL });

const NOW = new Date(2026, 9, 30, 21, 30, 0).getTime();
const made = (minsAgo, text = '小肥鱼：明早一碗结清\n你：成，谁也别赖账') =>
  makeLine({ at: NOW - minsAgo * 60000, text, count: 2 }, NOW);

console.log('\n[1] 正常情况：刚轮换完要把尾巴带上');
check('30 分钟前轮换 → 有内容并写「30 分钟前」', () => {
  const line = made(30);
  assert.match(line, /【上一次会话的尾巴】/);
  assert.match(line, /30 分钟前/);
  assert.ok(line.includes('明早一碗结清'), '必须带上原文');
});
check('超过 1 小时折算小时（2.5 小时前）', () => {
  assert.match(made(150), /小时前/);
});
check('明确叮嘱「是过去的事」，避免把旧话当新话回', () => {
  const line = made(10);
  assert.match(line, /过去/);
  assert.match(line, /别把旧话当新话回/);
});

console.log('\n[2] 过期与脏数据一律不注入');
check('null / 空对象 / 无 text → 空串', () => {
  assert.strictEqual(makeLine(null, NOW), '');
  assert.strictEqual(makeLine({}, NOW), '');
  assert.strictEqual(makeLine({ at: NOW, text: '' }, NOW), '');
});
check(`超过 TTL（${Math.round(TTL / 3600000)} 小时）→ 空串`, () => {
  assert.strictEqual(made(TTL / 60000 + 1), '');
});
check('at=0（历史脏数据）→ 空串', () => {
  assert.strictEqual(makeLine({ at: 0, text: '旧话' }, NOW), '');
});
check('at 是未来时间戳（时钟漂移）→ 空串', () => {
  assert.strictEqual(makeLine({ at: NOW + 3600000, text: '旧话' }, NOW), '');
});
check('at 不是数字 → 空串（不抛异常）', () => {
  assert.strictEqual(makeLine({ at: 'abc', text: '旧话' }, NOW), '');
});
check('已注入 2 次以上 → 不再重播（防 12h 内每轮重播旧话题）', () => {
  const line = makeLine({ at: NOW - 30 * 60000, text: '旧话', count: 2, injected: 2 }, NOW);
  assert.strictEqual(line, '');
});

console.log('\n[3] 抓取侧：容量与口径必须有界');
const stage07b = read('src/bridge-stage-07b.js');
const msgsMatch = /const CARRY_OVER_MAX_MSGS = (\d+);/.exec(stage07b);
const charsMatch = /const CARRY_OVER_MAX_CHARS = (\d+);/.exec(stage07b);
const perMsgMatch = /const CARRY_OVER_MAX_CHARS_PER_MSG = (\d+);/.exec(stage07b);
check('只抄最后 N 条且不超过成本上限 60', () => {
  assert.ok(msgsMatch, '找不到 CARRY_OVER_MAX_MSGS');
  const n = Number(msgsMatch[1]);
  assert.ok(n > 0 && n <= 60, `抄 ${n} 条超过成本上限 60`);
});
// 2026-12-26：成本上限 6000 → 18000。原闸锁的是"换本子不可贵于一次压缩"，
// 但现场 188064 token 换本子只带 6000 字 ≈ 4K token，等于丢 98%，且她没有任何
// 工具能回读退役会话（qq_history 查的是 QQ 消息，不是她自己的推理链）。
// 18000 = 60 条 × 单条 300 字，是这只口袋的天然上限；这个数就是硬顶，
// 别再往上调——真要不丢记忆得靠折叠/回读，不是无限加尾巴。
const CARRY_OVER_COST_LIMIT = 18000;
check(`总字数上限且不超过成本上限 ${CARRY_OVER_COST_LIMIT}`, () => {
  assert.ok(charsMatch, '找不到 CARRY_OVER_MAX_CHARS');
  const c = Number(charsMatch[1]);
  assert.ok(c > 0 && c <= CARRY_OVER_COST_LIMIT, `字数上限 ${c} 超过成本上限 ${CARRY_OVER_COST_LIMIT}（要带更多该走折叠，不是加尾巴）`);
});
check('单条截断字数有界（条数 × 单条 ≤ 总字数上限）', () => {
  assert.ok(perMsgMatch, '找不到 CARRY_OVER_MAX_CHARS_PER_MSG');
  assert.ok(charsMatch, '找不到 CARRY_OVER_MAX_CHARS');
  const per = Number(perMsgMatch[1]);
  const c = Number(charsMatch[1]);
  assert.ok(per > 0 && per <= c, `单条 ${per} 字超过总字数上限 ${c}`);
  const n = Number(msgsMatch[1]);
  assert.ok(n * per <= c, `条数 ${n} × 单条 ${per} 超过总字数上限 ${c}`);
});
check('群聊和私聊都抄，家不抄（场所判据走 venueOf）', () => {
  const capSrc = read('src/bridge-carryover.js');
  assert.match(capSrc, /venueOf\(scope\)/, '场所判据收口到 venueOf');
  assert.match(capSrc, /venue\.isGroup/, '群聊判据');
  assert.match(capSrc, /venue\.isPrivate/, '私聊判据');
});
check('尾巴最多播 2 次，不会 12 小时内每轮重播旧话题', () => {
  const lineSrc = read('src/bridge-build-carry-over-line.js');
  assert.match(lineSrc, /injected >= 2/, '没有播报次数上限');
});
check('轮换入口真的调用了抓取（不会被绕过）', () => {
  const retireSrc = read('src/bridge-session-retire.js');
  assert.match(retireSrc, /captureCarryOverBeforeRetire\(key\)/, 'retireSession 里没调抓取');
});
check('提示词真的拼上了 carryOverLine', () => {
  const wakeSrc = read('src/bridge-wake-prompt.js');
  assert.match(wakeSrc, /const carryOverLine = buildCarryOverLine\(st\?\.carryOver\)/, 'base 里没有 carryOverLine');
});
check('抄之前先存档（saveSocialV2State）', () => {
  const capSrc = read('src/bridge-carryover.js');
  assert.match(capSrc, /saveSocialV2State\(\)/);
  assert.match(capSrc, /st\.carryOver = \{/);
});

console.log('\n[4] 守门（2026-11-12 补）：防「重启后变空」静默回退');
check('加载白名单含 carryOver（防重启后尾巴变空）', () => {
  const shape = read('src/bridge-socialv2-state-shape.js');
  assert.match(shape, /carryOver:\s*\(val\.carryOver && typeof val\.carryOver === 'object'/, '加载侧未含 carryOver');
});
check('保存白名单含 carryOver（防落盘后整字段被丢）', () => {
  const ser = read('src/bridge-socialv2-state-serialize.js');
  assert.match(ser, /carryOver:\s*st\.carryOver && typeof st\.carryOver === 'object'/, '保存侧未含 carryOver');
});
check('全代码不得 delete st.carryOver（防换本子时尾巴被清）', () => {
  const all = ['bridge-carryover.js', 'bridge-build-carry-over-line.js', 'bridge-session-retire.js',
    'bridge-socialv2-state-shape.js', 'bridge-socialv2-state-serialize.js'].map((f) => read(`src/${f}`)).join('\n');
  assert.ok(!/delete\s+st\.carryOver/.test(all), '源码存在 delete st.carryOver');
});

// 工厂装配冒烟：抓取工厂能被构造出来（依赖桩齐），防止 deps 缺项时静默空跑。
// 2026-12-26（收口 5cd4ba8）：deps 以前是手写一份跟源码对不上也没人知道——源码里加一个
// `const X = deps.X` 而测试没给，X 就是 undefined，冒烟照样过（静默空跑正是这条要防的事）。
// 现在把它抽成常量，再加一条「源码实际取的每个 deps 键都得在这份里」的断言。
const CAP_DEPS = {
  isMineMessage: () => false, isSystemNotice: () => false, normalizeForRepeat: (t) => t,
  relativeAgeText: () => '', log: () => {}, getSocialV2State: () => ({ recentMessages: [] }),
  saveSocialV2State: () => {}, CARRY_OVER_MAX_MSGS: 30, CARRY_OVER_MAX_CHARS: 6000,
  CARRY_OVER_MAX_CHARS_PER_MSG: 300,
};
check('抓取工厂可装配（依赖齐全）', () => {
  const cap = createCaptureCarryOverBeforeRetire(CAP_DEPS);
  assert.equal(typeof cap, 'function');
});
check('家(无前缀)不抄；群聊/私聊分桶标对 scope', () => {
  const makeCap = (state) => createCaptureCarryOverBeforeRetire({ ...CAP_DEPS, getSocialV2State: () => state });
  const mkState = () => ({ recentMessages: [{ byHuman: false, plain: '尾巴一句', time: 1 }] });
  let st = mkState();
  makeCap(st)('home:workbench');
  assert.ok(!st.carryOver, '家不抄尾巴');
  st = mkState();
  makeCap(st)('group:<group-id>');
  assert.equal(st.carryOver.scope, 'group', '群聊标 group');
  st = mkState();
  makeCap(st)('private:<qq-id>');
  assert.equal(st.carryOver.scope, 'private', '私聊标 private');
});
check('测试给的 deps 覆盖 bridge-carryover.js 实际取用的每个键（源码加参数漏给就红）', () => {
  const src = read('src/bridge-carryover.js');
  const used = [...new Set([...src.matchAll(/\bdeps\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))];
  // 用 Object.hasOwn 而不是 `k in`：`in` 会穿原型链，源码里若取 deps.toString 这种键会被误判成"已给"。
  const missing = used.filter((k) => !Object.hasOwn(CAP_DEPS, k));
  assert.deepEqual(missing, [], `bridge-carryover.js 取了但测试没给：${missing.join(',')}`);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
